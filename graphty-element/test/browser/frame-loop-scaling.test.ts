/**
 * @file Counted-work scaling of the frame loop and the repaints: the update pass (`Graph.update`,
 * `UpdateManager.update`, `stepFrames`, `renderFrames`), the draw (`Graph.render`), the view
 * masks, the style sync, the arrangement redraw, the label animations, `styles.highlight()` and `styles.mark()`,
 * run on a graph of n and of 4n nodes. The elements each call visits (Map, Set and Array iterator
 * steps and array scans, see `visitsDuring`) may grow no faster than the graph. Counted, never
 * timed (issue #1643).
 *
 * A method that only records something for the next frame -- a flag, a binding, a configuration
 * -- is counted together with the one update pass that acts on it, because that pass is where its
 * cost lands. Every case also checks that the work happened: the pass ran, the frame was drawn,
 * the masks or the paint reached every element. A count of work that never happened cannot pass.
 *
 * The render loop is stopped and every frame is driven by hand, as `bulk-teardown.test.ts` does,
 * and strict state is off, as it is for a consumer (see `data-path-scaling.test.ts`).
 */
import "../../src/graphty-element";

import { afterAll, assert, beforeAll, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { Edge } from "../../src/Edge";
import { operationQueueOf } from "../../src/Graph";
import { dataManagerInternals, laneStoreOf } from "../../src/managers/DataManager";
import { layoutManagerInternals } from "../../src/managers/LayoutManager";
import { minimumWorkPerFrame, setMinimumWorkPerFrame } from "../../src/managers/minimumWork";
import { NodeBatches } from "../../src/meshes/NodeBatch";
import { RichTextLabel } from "../../src/meshes/RichTextLabel";
import { Node } from "../../src/Node";
import { RowTable } from "../../src/render/RowTable";
import { dispatcherOf } from "../../src/session/GraphSession";
import { assertScalesLinearly, type Growth, visitsDuring } from "../helpers/cost";

/** The two graph sizes: big enough that a quadratic path is 16x, small enough to stay cheap. */
const SIZES = [100, 400] as const;

type Graph = Graphty["graph"];

/**
 * Mount a graphty-element with `size` nodes on a path, its render loop stopped, a static layout,
 * every frame the load owes already drawn and the list of what is drawn frozen, so a counted
 * frame starts from a graph at rest.
 * @param size - The node count.
 * @returns The element.
 */
async function mount(size: number): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.width = "400px";
    element.style.height = "300px";
    element.style.display = "block";
    document.body.appendChild(element);
    await element.updateComplete;
    await vi.waitFor(() => {
        assert.isTrue(element.graph.initialized, "the element initialised its graph");
    });
    const { graph } = element;
    graph.engine.stopRenderLoop();
    await graph.setLayout("random");
    const ids = Array.from({ length: size }, (_, at) => `n${String(at)}`);
    await graph.addNodes(ids.map((id) => ({ id })));
    await graph.addEdges(ids.slice(1).map((id, at) => ({ source: ids[at], target: id })));
    await settled(graph);
    const manager = graph.getUpdateManager();
    manager.renderFrames(3);
    // At rest includes the frozen list of what is drawn. The first quiet frame asks Babylon to
    // freeze it, and the freeze walks every mesh (`Scene.isReady`, `_evaluateActiveMeshes`) at
    // once when the scene is ready, or on Babylon's next 100 ms poll when a shader is still
    // compiling. Which of the two happened decided whether that one-time walk of the whole graph
    // landed inside a counted frame, at one size and not the other (issue #10570).
    while (!graph.scene._activeMeshesFrozen) {
        manager.renderFrames(1);
        await new Promise((resolve) => requestAnimationFrame(resolve));
    }

    return element;
}

/**
 * Wait until every queued operation has run and every style edit has been derived. With the
 * render loop stopped, what was derived reaches the meshes only on the next update pass.
 * @param graph - The graph.
 */
async function settled(graph: Graph): Promise<void> {
    await graph.waitForSettled();
    await operationQueueOf(graph).waitForCompletion();
    await dispatcherOf(graph.getSession()).lane.settled();
}

/** How many times a prototype method was called while a counter was installed. */
interface CallCount {
    /** Every call. */
    calls: number;
    /** Every call that returned `true`, for a setter that says whether it changed anything. */
    changed: number;
}

/** A live count, and the function that takes its counters off. */
interface Counter {
    /** The count so far. */
    count: CallCount;
    /** Take the counters off. */
    restore: () => void;
}

/**
 * Wrap a method on every instance of a class until the returned function is called.
 * @param proto - The class prototype.
 * @param name - The method.
 * @param around - Runs in its place, with the instance, the arguments and the original call.
 * @returns The function that puts the method back.
 */
function wrap(
    proto: object,
    name: string,
    around: (self: unknown, args: unknown[], run: () => unknown) => unknown,
): () => void {
    const target = proto as Record<string, (...args: unknown[]) => unknown>;
    const original = target[name];
    target[name] = function (this: unknown, ...args: unknown[]) {
        return around(this, args, () => original.apply(this, args));
    };
    return () => {
        target[name] = original;
    };
}

/**
 * Count the calls to a method on every instance of a class, until `restore` is called.
 * @param proto - The class prototype.
 * @param name - The method.
 * @returns The live count and the function that takes the counter off.
 */
function countCalls(proto: object, name: string): Counter {
    const count: CallCount = { calls: 0, changed: 0 };
    const restore = wrap(proto, name, (_self, _args, run) => {
        const result = run();
        count.calls++;
        count.changed += result === true ? 1 : 0;
        return result;
    });
    return { count, restore };
}

/**
 * Count the nodes repainted: through their `Node`, or, on the `"batched"` path, as a row a batch
 * draws with no `Node` (`NodeBatches.paintRow`, false for a row that needs a `Node` and is then
 * painted through it). Most rows of a graph loaded on `"batched"` have no `Node`.
 * @returns The live count and the function that takes the counters off.
 */
function countPaints(): Counter {
    const nodes = countCalls(Node.prototype, "applySessionPaint");
    const rows = countCalls(NodeBatches.prototype, "paintRow");
    return {
        count: {
            get calls() {
                return nodes.count.calls + rows.count.changed;
            },
            changed: 0,
        },
        restore: () => {
            nodes.restore();
            rows.restore();
        },
    };
}

/**
 * Count the nodes placed: a `Node` by each update, or, on the `"batched"` path, a row drawn with no
 * `Node` each time the row table copies it from the layout (`RowTable.repackRow`, which leaves a
 * row a `Node` holds in its own place alone).
 * @param graph - The graph, whose batches hold the rows drawn with no `Node`.
 * @returns The live count and the function that takes the counters off.
 */
function countPlacements(graph: Graph): Counter {
    const nodes = countCalls(Node.prototype, "update");
    const count: CallCount = { calls: 0, changed: 0 };
    const restoreRows = wrap(RowTable.prototype, "repackRow", (_self, args, run) => {
        const [row] = args as [number];
        count.calls += graph.getNodeBatches()?.columnRowOf(row) === undefined ? 0 : 1;
        return run();
    });
    return {
        count: {
            get calls() {
                return nodes.count.calls + count.calls;
            },
            changed: 0,
        },
        restore: () => {
            nodes.restore();
            restoreRows();
        },
    };
}

/**
 * Count the view mask writes: to a `Node`'s state, or, on the `"batched"` path, to the hidden flag of
 * a row drawn with no `Node` (`RowTable.hide`; the hide a `Node` writes its own row through is part
 * of its state's write, and is not counted again). `changed` counts the writes that showed or hid one.
 * @returns The live count and the function that takes the counters off.
 */
function countMaskWrites(): Counter {
    const count: CallCount = { calls: 0, changed: 0 };
    let inNode = false;
    const restoreNodes = wrap(Node.prototype, "setRenderState", (_self, _args, run) => {
        inNode = true;
        try {
            const result = run();
            count.calls++;
            count.changed += result === true ? 1 : 0;
            return result;
        } finally {
            inNode = false;
        }
    });
    const restoreRows = wrap(RowTable.prototype, "hide", (self, args, run) => {
        if (inNode) {
            return run();
        }

        const [row, hidden] = args as [number, boolean];
        const was = (self as RowTable).isHidden(row);
        const result = run();
        count.calls++;
        count.changed += was === hidden ? 0 : 1;
        return result;
    });
    return {
        count,
        restore: () => {
            restoreNodes();
            restoreRows();
        },
    };
}

/**
 * Count the frames the scene draws across `call`.
 * @param graph - The graph.
 * @param call - The call.
 * @returns How many frames were drawn.
 */
async function drawsDuring(graph: Graph, call: () => unknown): Promise<number> {
    let draws = 0;
    const watcher = graph.scene.onAfterRenderObservable.add(() => {
        draws++;
    });
    try {
        await call();
    } finally {
        graph.scene.onAfterRenderObservable.remove(watcher);
    }
    return draws;
}

/**
 * A call, and a check that it drew `frames` frames and ran `passes` update passes.
 * @param graph - The graph.
 * @param frames - The frames it should draw.
 * @param passes - The update passes it should run.
 * @param call - The call.
 * @param check - Anything more to assert afterwards.
 * @returns The call to count, and the check run after it.
 */
function drawing(
    graph: Graph,
    frames: number,
    passes: number,
    call: () => unknown,
    check: () => void = () => undefined,
): { call: () => Promise<void>; check: () => void } {
    const manager = graph.getUpdateManager();
    const before = manager.getRenderFrameCount();
    let drawn = -1;
    return {
        call: async () => {
            drawn = await drawsDuring(graph, call);
        },
        check: () => {
            assert.strictEqual(drawn, frames, "the frames drawn");
            assert.strictEqual(manager.getRenderFrameCount(), before + passes, "the update passes run");
            check();
        },
    };
}

/** One call under test. */
interface Case {
    /** Every public method (`Owner.method`, as the cost-coverage registry spells it) the call covers. */
    readonly methods: readonly string[];
    /** `linear` (the default) when the call reaches every element, `constant` when it reaches none. */
    readonly growth?: Growth;
    /**
     * Build the state the call needs and return the call, and the check that it did its work.
     * @param element - A mounted element at rest.
     * @param size - Its node count.
     * @returns The call to count, and the check run after it.
     */
    prepare(element: Graphty, size: number): Promise<{ call: () => unknown; check: () => void }>;
}

/**
 * Count across `call`, and hand the count to `check`.
 * @param install - Puts the counter on.
 * @param call - The call to count across.
 * @param check - Asserts on the count once the call is over.
 * @returns The call to count, and the check run after it.
 */
function counting(
    install: () => Counter,
    call: () => unknown,
    check: (count: CallCount) => void,
): { call: () => Promise<void>; check: () => void } {
    let count: CallCount = { calls: 0, changed: 0 };
    return {
        call: async () => {
            const counter = install();
            try {
                await call();
            } finally {
                counter.restore();
            }
            ({ count } = counter);
        },
        check: () => {
            check(count);
        },
    };
}

/**
 * Hide the two ends of the path (the only nodes of degree 1), so the masks have moved.
 * @param graph - The graph.
 */
async function hideEnds(graph: Graph): Promise<void> {
    await graph.getSession().visibility.set({ kind: "degree", min: 2 });
    await settled(graph);
}

const CASES: readonly Case[] = [
    {
        // A frame on a graph at rest walks no edge, and no node either: whether one moved is read
        // off the counts of the writes that move one (`drawnPositionWrites`, issue #10582).
        methods: ["Graph.update", "UpdateManager.update"],
        growth: "constant",
        prepare: (element) =>
            Promise.resolve(
                counting(
                    () => countCalls(Edge.prototype, "update"),
                    () => element.graph.update(),
                    (count) => {
                        assert.strictEqual(count.calls, 0, "a frame at rest walks no edge");
                        assert.isAbove(element.graph.getUpdateManager().getRenderFrameCount(), 3, "the pass ran");
                    },
                ),
            ),
    },
    {
        methods: ["UpdateManager.stepFrames"],
        prepare: (element) => {
            const manager = element.graph.getUpdateManager();
            return Promise.resolve(
                drawing(element.graph, 0, 3, () => {
                    manager.stepFrames(3);
                }),
            );
        },
    },
    {
        methods: ["UpdateManager.renderFrames"],
        prepare: (element) => {
            const manager = element.graph.getUpdateManager();
            return Promise.resolve(
                drawing(element.graph, 3, 3, () => {
                    manager.renderFrames(3);
                }),
            );
        },
    },
    {
        // A draw of a graph at rest reuses the frozen list of what is drawn, so it costs the same
        // at any size (see `settleActiveMeshFreeze`).
        methods: ["Graph.render"],
        growth: "constant",
        prepare: (element) =>
            Promise.resolve(
                drawing(element.graph, 1, 0, () => {
                    element.graph.render();
                }),
            ),
    },
    {
        // Thawing only flips a flag; its cost lands on the draw after it, which walks every mesh
        // again instead of reusing the frozen list, so the pair may grow with the graph.
        methods: ["UpdateManager.thawActiveMeshes"],
        prepare: async (element) => {
            const scene = element.graph.getScene();
            // Quiet frames freeze the list of what is drawn.
            while (!scene._activeMeshesFrozen) {
                element.graph.getUpdateManager().renderFrames(1);
                await new Promise((resolve) => requestAnimationFrame(resolve));
            }

            return drawing(
                element.graph,
                1,
                0,
                () => {
                    element.graph.getUpdateManager().thawActiveMeshes();
                    element.graph.render();
                },
                () => {
                    assert.isFalse(scene._activeMeshesFrozen, "the list was thawed");
                },
            );
        },
    },
    {
        methods: ["UpdateManager.forceEdgeWalk"],
        prepare: async (element, size) => {
            const manager = element.graph.getUpdateManager();
            // a tail keeps every edge an object edge, which the walk places, on either render path: a head or a plain
            // line is pulled from the row table on "batched", and the walk leaves a pulled line alone
            await element.session.styles.add({
                name: "tailed",
                target: "edge",
                selector: { match: "everything" },
                set: { "edge.arrowTail": "normal" },
            } as never);
            await settled(element.graph);
            manager.renderFrames(3);
            return Promise.resolve(
                counting(
                    () => countCalls(Edge.prototype, "update"),
                    () => {
                        manager.forceEdgeWalk();
                        manager.update();
                    },
                    (count) => {
                        assert.strictEqual(count.calls, size - 1, "the next pass visited every edge");
                    },
                ),
            );
        },
    },
    {
        methods: ["UpdateManager.redrawArrangement"],
        prepare: (element, size) => {
            const manager = element.graph.getUpdateManager();
            // A restore writes the arrangement, then the redraw moves every node to it.
            const { positions } = laneStoreOf(element.graph.getDataManager());
            const at = { x: 0, y: 0, z: 0 };
            for (let row = 0; row < size; row++) {
                positions.read(row, at);
                positions.write(row, at.x + 1, at.y, at.z);
            }
            return Promise.resolve(
                counting(
                    () => countPlacements(element.graph),
                    () => {
                        manager.redrawArrangement(true);
                    },
                    (count) => {
                        assert.strictEqual(count.calls, size, "every node was placed");
                    },
                ),
            );
        },
    },
    {
        methods: ["UpdateManager.invalidateViewMasks"],
        prepare: (element, size) => {
            const manager = element.graph.getUpdateManager();
            return Promise.resolve(
                counting(
                    countMaskWrites,
                    () => {
                        manager.invalidateViewMasks();
                        manager.update();
                    },
                    (count) => {
                        assert.strictEqual(count.calls, size, "the next pass wrote the masks to every node");
                    },
                ),
            );
        },
    },
    {
        methods: ["UpdateManager.bindViewMasks"],
        prepare: async (element, size) => {
            await hideEnds(element.graph);
            const manager = element.graph.getUpdateManager();
            manager.update();
            const first = element.graph.getNode("n0");
            assert.strictEqual(first?.getRenderState(), "hidden", "the filter hid the end of the path");
            return counting(
                countMaskWrites,
                () => {
                    // Unbound, the whole graph is drawn: the next pass shows the hidden ends again.
                    manager.bindViewMasks(null);
                    manager.update();
                },
                (count) => {
                    assert.strictEqual(count.calls, size, "the next pass wrote every node");
                    assert.strictEqual(count.changed, 2, "and showed the two hidden ends");
                },
            );
        },
    },
    {
        methods: ["UpdateManager.syncViewMasks"],
        prepare: async (element, size) => {
            await hideEnds(element.graph);
            const manager = element.graph.getUpdateManager();
            return counting(
                countMaskWrites,
                () => {
                    manager.syncViewMasks();
                },
                (count) => {
                    assert.strictEqual(count.calls, size, "every node was given the mask's answer");
                    assert.strictEqual(count.changed, 2, "and the two ends were hidden");
                },
            );
        },
    },
    {
        methods: ["UpdateManager.syncStyles"],
        prepare: async (element, size) => {
            const { graph } = element;
            await graph
                .getSession()
                .styles.add({ name: "Red", selector: { match: "everything" }, set: { "node.color": "#ff0000" } });
            await settled(graph);
            const painter = graph.getStylePainter();
            assert.isTrue(painter.hasPending, "the repaint is waiting for the next pass");
            const manager = graph.getUpdateManager();
            return counting(
                countPaints,
                () => {
                    manager.syncStyles();
                },
                (count) => {
                    assert.strictEqual(count.calls, size, "every node was repainted");
                    assert.isFalse(painter.hasPending, "and nothing is left to paint");
                },
            );
        },
    },
    {
        methods: ["UpdateManager.drawArrivedPaint"],
        prepare: async (element, size) => {
            const { graph } = element;
            await graph
                .getSession()
                .styles.add({ name: "Red", selector: { match: "everything" }, set: { "node.color": "#ff0000" } });
            await settled(graph);
            const painter = graph.getStylePainter();
            assert.isTrue(painter.hasPending, "the repaint is waiting for the next pass");
            const manager = graph.getUpdateManager();
            return counting(
                countPaints,
                () => {
                    manager.drawArrivedPaint();
                },
                (count) => {
                    assert.strictEqual(count.calls, size, "every node was repainted");
                    assert.isFalse(painter.hasPending, "and nothing is left to paint");
                },
            );
        },
    },
    {
        methods: ["StylesApi.highlight"],
        prepare: async (element, size) => {
            const { graph } = element;
            const route = graph.run(
                "shortest-path",
                { source: "n0", target: `n${String(size - 1)}` },
                { style: false },
            );
            await route;
            await settled(graph);
            graph.getUpdateManager().update();
            let kinds: string[] = [];
            const painting = counting(
                countPaints,
                async () => {
                    const layers = await graph.getSession().styles.highlight({ run: route.id });
                    kinds = layers.map((layer) => `${layer.target} ${layer.kind}`);
                    await settled(graph);
                    graph.getUpdateManager().update();
                },
                (count) => {
                    assert.deepStrictEqual(kinds, ["node highlight", "edge highlight"], "both halves highlighted");
                    assert.strictEqual(count.calls, size, "every node on the route was painted");
                },
            );
            return painting;
        },
    },
    {
        methods: ["StylesApi.mark"],
        prepare: async (element, size) => {
            const { graph } = element;
            const route = graph.run(
                "shortest-path",
                { source: "n0", target: `n${String(size - 1)}` },
                { style: false },
            );
            await route;
            await settled(graph);
            graph.getUpdateManager().update();
            let kinds: string[] = [];
            return counting(
                countPaints,
                async () => {
                    const layers = await graph
                        .getSession()
                        .styles.mark({ run: route.id, set: { "node.color": "#D55E00", "edge.color": "#D55E00" } });
                    kinds = layers.map((layer) => `${layer.target} ${layer.kind}`);
                    await settled(graph);
                    graph.getUpdateManager().update();
                },
                (count) => {
                    assert.deepStrictEqual(kinds, ["node encoding", "edge encoding"], "both halves marked");
                    assert.strictEqual(count.calls, size, "every node on the route was painted");
                },
            );
        },
    },
    {
        methods: ["DataManager.startLabelAnimations"],
        prepare: async (element, size) => {
            const { graph } = element;
            await graph
                .getSession()
                .styles.add({ name: "Labels", selector: { match: "everything" }, set: { "node.label": "x" } });
            await settled(graph);
            graph.getUpdateManager().renderFrames(1);
            return counting(
                () => countCalls(RichTextLabel.prototype, "startAnimation"),
                () => {
                    graph.getDataManager().startLabelAnimations();
                },
                (count) => {
                    assert.strictEqual(count.calls, size, "every node's label was started");
                },
            );
        },
    },
    {
        methods: ["UpdateManager.meshesAdded"],
        prepare: async (element) => {
            const manager = element.graph.getUpdateManager();
            // The layout settles, and the shaders compile in the background, a few frames on.
            await vi.waitFor(() => {
                element.graph.update();
                element.graph.render();
                assert.isTrue(manager.frameIsStable, manager.whyFrameIsNotStable());
            });
            let stableAfterCall = true;
            return drawing(
                element.graph,
                1,
                1,
                () => {
                    manager.meshesAdded();
                    stableAfterCall = manager.frameIsStable;
                    manager.renderFrames(1);
                },
                () => {
                    assert.isFalse(stableAfterCall, "new meshes made the finished picture unfinished");
                },
            );
        },
    },
    {
        methods: ["UpdateManager.rebindScene"],
        prepare: (element) => {
            const { graph } = element;
            const manager = graph.getUpdateManager();
            const { observers } = graph.scene.onAfterRenderObservable;
            let added = 0;
            return Promise.resolve(
                drawing(
                    graph,
                    1,
                    1,
                    () => {
                        const watchers = observers.length;
                        manager.rebindScene(graph.camera);
                        added = observers.length - watchers;
                        manager.renderFrames(1);
                    },
                    () => {
                        assert.strictEqual(added, 1, "the manager watches the scene's draws");
                    },
                ),
            );
        },
    },
    {
        methods: ["UpdateManager.updateConfig"],
        prepare: (element) => {
            const manager = element.graph.getUpdateManager();
            return Promise.resolve(
                drawing(element.graph, 1, 1, () => {
                    manager.updateConfig({ layoutStepMultiplier: 2 });
                    manager.renderFrames(1);
                }),
            );
        },
    },
    {
        methods: ["DataManager.updateStyles"],
        prepare: (element) => {
            const { graph } = element;
            const data = graph.getDataManager();
            return Promise.resolve(
                drawing(
                    graph,
                    1,
                    1,
                    () => {
                        data.updateStyles(graph.styles);
                        graph.getUpdateManager().renderFrames(1);
                    },
                    () => {
                        assert.strictEqual(dataManagerInternals.styles(data), graph.styles);
                    },
                ),
            );
        },
    },
    {
        methods: ["LayoutManager.updateStyles"],
        prepare: (element) => {
            const { graph } = element;
            const layout = graph.getLayoutManager();
            return Promise.resolve(
                drawing(
                    graph,
                    1,
                    1,
                    () => {
                        layout.updateStyles(graph.styles);
                        graph.getUpdateManager().renderFrames(1);
                    },
                    () => {
                        assert.strictEqual(layoutManagerInternals.styles(layout), graph.styles);
                    },
                ),
            );
        },
    },
    {
        // Lit renders nothing: the element's container is placed in the shadow root when it
        // connects (e63ee191b9) and the element's update skips Lit's template render, so an update
        // never moves it -- and the frame after the update draws the graph in that container.
        // render() still returns the container, as released.
        methods: ["Graphty.render", "Graphty.update"],
        prepare: (element) => {
            let rendered: unknown;
            let before: ChildNode[] = [];
            return Promise.resolve(
                drawing(
                    element.graph,
                    1,
                    1,
                    async () => {
                        rendered = element.render();
                        before = [...element.renderRoot.childNodes];
                        element.requestUpdate();
                        await element.updateComplete;
                        element.graph.getUpdateManager().renderFrames(1);
                    },
                    () => {
                        assert.instanceOf(rendered, Element, "render returns the graph container");
                        assert.isTrue(rendered.contains(element.graph.canvas));
                        const after = [...element.renderRoot.childNodes];
                        assert.isTrue(
                            after.length === before.length && after.every((node, i) => node === before[i]),
                            "an update adds, removes and moves nothing in the shadow root",
                        );
                        assert.isTrue(
                            element.renderRoot.contains(element.graph.canvas),
                            "the drawing stays in the shadow root",
                        );
                    },
                ),
            );
        },
    },
];

describe("the frame loop and the repaints do work in proportion to the graph", () => {
    const scope = globalThis as { __GRAPHTY_STRICT_STATE__?: boolean };
    let strict: boolean | undefined;

    beforeAll(() => {
        strict = scope.__GRAPHTY_STRICT_STATE__;
        scope.__GRAPHTY_STRICT_STATE__ = false;
    });

    afterAll(() => {
        scope.__GRAPHTY_STRICT_STATE__ = strict;
    });

    for (const { methods, growth = "linear", prepare } of CASES) {
        const reach = growth === "linear" ? "no more than linear in the graph" : "about the same at any size";
        it(`${methods.join(", ")}: ${reach}`, async () => {
            await assertScalesLinearly(
                async (size) => {
                    const element = await mount(size);
                    try {
                        const { call, check } = await prepare(element, size);
                        const visits = await visitsDuring(call);
                        check();
                        return visits;
                    } finally {
                        element.remove();
                    }
                },
                { sizes: SIZES, growth, counter: `elements visited by ${methods.join(", ")}` },
            );
        });
    }
});

// A finished run's layer repaints every node, and applying 3,214 nodes' paint in one frame took
// 450 ms at a 6x CPU throttle. A frame now paints in batches and stops starting batches once its
// time is up. Given no time at all, each frame paints exactly one batch. The repaint here changes
// the look (a size), not only the color: on the "batched" path a color-only repaint is one color
// write a row and finishes on one frame (batched-recolor-one-frame.test.ts, issue #11236).
describe("a repaint of every node", () => {
    it("is drawn across several frames, one batch a frame when the frame has no time to spare", async () => {
        const size = 400;
        const element = await mount(size);
        try {
            const { graph } = element;
            await graph.getSession().styles.add({
                name: "Red and larger",
                selector: { match: "everything" },
                set: { "node.color": "#ff0000", "node.size": 2 },
            });
            await settled(graph);
            const painter = graph.getStylePainter();
            assert.isTrue(painter.hasPending, "the repaint is waiting for the next frame");
            const manager = graph.getUpdateManager();

            const perFrame: number[] = [];
            while (painter.hasPending && perFrame.length < size) {
                const counter = countPaints();
                try {
                    manager.syncStyles(0);
                } finally {
                    counter.restore();
                }
                perFrame.push(counter.count.calls);
            }

            assert.deepStrictEqual(perFrame, [128, 128, 128, 16], "every node once, one batch of 128 a frame");
            assert.isFalse(painter.hasPending, "and nothing is left to paint");
        } finally {
            element.remove();
        }
    });

    // The walk that ends a repaint is owed by whichever kind of element the repaint painted, so a
    // repaint of one kind has to bring it alone. A node repaint owes it only when it moved where an
    // edge stops (a new size); a new color moves no edge end and walks no edge (issue #10018).
    for (const [kind, spec, nodeWalks] of [
        ["resized nodes", { target: "node", set: { "node.size": 2 } }, 1],
        ["recolored nodes", { target: "node", set: { "node.color": "#123456" } }, 0],
        ["edges", { target: "edge", set: { "edge.color": "#123456" } }, 1],
    ] as const) {
        it(`visits every edge at most once, on the last frame, after a repaint of only ${kind}`, async () => {
            const size = 400;
            const minimumWork = minimumWorkPerFrame();
            const element = await mount(size);
            try {
                const { graph } = element;
                const painter = graph.getStylePainter();
                const manager = graph.getUpdateManager();
                // The load painted both kinds, and what is left of it would be part of this repaint.
                manager.syncStyles(Number.POSITIVE_INFINITY);
                assert.isFalse(painter.hasPending, "the load is drawn");
                setMinimumWorkPerFrame(true);
                await graph.getSession().styles.add({ name: "One kind", selector: { match: "everything" }, ...spec });
                await settled(graph);
                const walk = vi.spyOn(manager, "forceEdgeWalk");

                let frames = 0;
                while (painter.hasPending && frames < size) {
                    assert.strictEqual(walk.mock.calls.length, 0, "no walk before the repaint is drawn");
                    manager.syncStyles(0);
                    frames++;
                }

                assert.isAbove(frames, 1, "the repaint was spread over frames");
                // Under "batched" an edge drawn as a row line has no `Edge` to walk: its paint is written to its slot.
                const walks =
                    kind === "edges" ? Number(dataManagerInternals.edgesBuilt(graph.getDataManager()) > 0) : nodeWalks;
                assert.strictEqual(walk.mock.calls.length, walks);
            } finally {
                vi.restoreAllMocks();
                setMinimumWorkPerFrame(minimumWork);
                element.remove();
            }
        });
    }

    // A load paints every element, over as many frames as the graph needs, and draws nothing until
    // the last one. Visiting every edge on each of those frames cost a 100,000-node, 1,000,000-edge
    // load about a thousand walks of a million edges: 190-436 s, where the paint itself took 30 s.
    it("visits each edge a fixed number of times, however many frames it is spread over", async () => {
        const size = 400;
        const edges = size - 1;
        const minimumWork = minimumWorkPerFrame();
        setMinimumWorkPerFrame(true);
        const element = await mount(size);
        const visits = countCalls(Edge.prototype, "update");
        try {
            const { graph } = element;
            const { styles } = graph.getSession();
            await styles.add({ name: "Boxes", selector: { match: "everything" }, set: { "node.shape": "box" } });
            await styles.add({
                name: "No arrows",
                target: "edge",
                selector: { match: "everything" },
                set: { "edge.arrowHead": "none" },
            });
            await settled(graph);
            const painter = graph.getStylePainter();
            const manager = graph.getUpdateManager();
            visits.count.calls = 0;

            let frames = 0;
            while (painter.hasPending && frames < size) {
                manager.update(16);
                frames++;
            }
            manager.update(16);

            assert.isFalse(painter.hasPending, "the whole repaint was applied");
            assert.isAtLeast(frames, 100, "and spread over a frame for each small batch of nodes");
            // a straight pulled line is drawn from its rows and never placed (`Edge.followsRows`, "batched")
            const placed = [...graph.getDataManager().edges.values()].filter((edge) => !edge.followsRows).length;
            assert.isAtLeast(visits.count.calls, placed, "every placed edge was visited");
            assert.isAtMost(visits.count.calls, 8 * edges, "a fixed number of visits per edge, not one a frame");
        } finally {
            visits.restore();
            setMinimumWorkPerFrame(minimumWork);
            element.remove();
        }
    });
});
