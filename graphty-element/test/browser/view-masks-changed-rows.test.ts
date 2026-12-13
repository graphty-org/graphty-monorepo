/**
 * A move of the drawn masks reaching the renderer by its changed rows, on a real element: an undo
 * of a filter step loads the masks it kept, which names the rows that differ, so the renderer
 * writes and places those rows and walks nothing. What would walk every edge (a support point
 * involved, a `showContext` switch, a filter evaluated again) still does.
 *
 * Writes are counted on the real `Node` and `Edge`. A time window's step moves none of these masks
 * (the last case): what lies outside the window is hidden or ghosted by style, and
 * test/browser/time-changed-rows.test.ts draws those steps by their rows. Turning on ranged uploads
 * with a window in force is in test/browser/batch-partial-upload.test.ts.
 */
import "../../src/graphty-element";

import { afterEach, assert, describe, it, type MockInstance, vi } from "vitest";

import type { Graphty } from "../../index.js";
import type { RuleTree } from "../../session";
import { Edge } from "../../src/Edge";
import { Node } from "../../src/Node";

const NODES = 2_000;
const EDGES = 10_000;
/** The filter step the undo goes back to, and the one it takes back: nodes 500 to 519 come back. */
const KEPT_FROM = 500;
const NARROWED_FROM = 520;
/** An edge drawn through a support point. */
const BOWED = { "edge.curvature": true, "edge.supportModel": "barnesHut", "edge.supportUnit": 0.32 };

/**
 * Edge `at`'s ends, as the data below draws them.
 * @param at - The edge's row and its `t`.
 * @returns Its source and target rows.
 */
function endsOf(at: number): [number, number] {
    return [at % NODES, (at * 7 + 1 + Math.floor(at / NODES)) % NODES];
}

/**
 * The first edge whose ends satisfy a test.
 * @param test - Takes the two ends.
 * @returns Its `t`.
 */
function firstEdge(test: (src: number, dst: number) => boolean): number {
    const at = Array.from({ length: EDGES }, (_, row) => row).find((row) => test(...endsOf(row)));
    assert.isDefined(at);
    return at;
}

/** An edge the undo brings back: one end among the returning nodes, the other kept by both steps. */
const REVEALED = firstEdge((src, dst) => src >= KEPT_FROM && src < NARROWED_FROM && dst >= NARROWED_FROM);
/** An edge neither step hides. */
const KEPT = firstEdge((src, dst) => src >= NARROWED_FROM && dst >= NARROWED_FROM);

let mounted: Graphty | null = null;

afterEach(() => {
    vi.restoreAllMocks();
    mounted?.remove();
    mounted = null;
});

/**
 * Wait for what the masks say to reach the picture.
 * @param element - The element.
 */
async function drawn(element: Graphty): Promise<void> {
    await element.waitForSettled();
    await element.waitForStableFrame();
}

/**
 * The graph, drawn by objects, with an edge style applied first when given.
 * @param bowedEdge - The `t` of an edge drawn through a support point, if any.
 * @returns The element.
 */
async function loaded(bowedEdge?: number): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = "objects";
    element.workingGraph = false;
    element.viewMode = "2d";
    element.style.width = "400px";
    element.style.height = "300px";
    element.style.display = "block";
    document.body.appendChild(element);
    mounted = element;
    await element.updateComplete;
    await vi.waitFor(() => {
        assert.isTrue(element.graph.initialized, "the element initialised its graph");
    });
    await element.graph.setLayout("random");
    element.dataSource = "json";
    element.dataSourceConfig = {
        data: JSON.stringify({
            nodes: Array.from({ length: NODES }, (_, at) => ({ id: `n${String(at)}` })),
            edges: Array.from({ length: EDGES }, (_, at) => {
                const [src, dst] = endsOf(at);
                return { src: `n${String(src)}`, dst: `n${String(dst)}`, t: at };
            }),
        }),
    };
    await drawn(element);
    if (bowedEdge !== undefined) {
        await element.session.styles.add({
            name: "Bowed",
            target: "edge",
            selector: { match: "expression", where: `data.t == \`${String(bowedEdge)}\`` },
            set: BOWED,
        });
        await drawn(element);
    }

    return element;
}

/**
 * A filter keeping the nodes from a row on: a filter of its own kind, so two of them are two undo
 * steps rather than one dragged slider.
 * @param from - The first row kept.
 * @returns The filter.
 */
function keptFrom(from: number): RuleTree {
    return { kind: "member", of: { nodes: Array.from({ length: NODES - from }, (_, at) => `n${String(from + at)}`) } };
}

/**
 * The graph with two filter steps done, the second narrower than the first, and both drawn.
 * @param bowedEdge - As {@link loaded}.
 * @returns The element.
 */
async function narrowed(bowedEdge?: number): Promise<Graphty> {
    const element = await loaded(bowedEdge);
    await element.session.visibility.set(keptFrom(KEPT_FROM));
    await drawn(element);
    await element.session.visibility.set(keptFrom(NARROWED_FROM));
    await drawn(element);
    return element;
}

/** What the renderer was asked to do. */
interface Work {
    readonly nodeWrites: MockInstance;
    readonly edgeWrites: MockInstance;
    readonly edgeUpdates: MockInstance;
}

/**
 * Count every write the mask pass can make from now on.
 * @returns The spies.
 */
function counting(): Work {
    return {
        nodeWrites: vi.spyOn(Node.prototype, "setRenderState"),
        edgeWrites: vi.spyOn(Edge.prototype, "setRenderVisible"),
        edgeUpdates: vi.spyOn(Edge.prototype, "update"),
    };
}

/**
 * Whether each node and edge is visible now, by id.
 * @param element - The element.
 * @returns The visible ids.
 */
function visibleIds(element: Graphty): Set<string> {
    const dm = element.graph.getDataManager();
    const ids = [...dm.nodes.keys(), ...dm.edges.keys()].map(String);
    return new Set(ids.filter((id) => element.session.visibility.isVisible(id)));
}

/**
 * Assert every node and edge is drawn as the session's visibility says.
 * @param element - The element.
 * @param when - What just happened, for the message.
 */
function assertDrawnAsVisible(element: Graphty, when: string): void {
    const { visibility } = element.session;
    const dm = element.graph.getDataManager();
    for (const node of dm.nodes.values()) {
        const want = visibility.isVisible(node.id) ? "visible" : "hidden";
        assert.strictEqual(node.getRenderState(), want, `${when}: node ${String(node.id)}`);
    }

    for (const edge of dm.edges.values()) {
        assert.strictEqual(edge.isRenderVisible(), visibility.isVisible(edge.id), `${when}: edge ${edge.id}`);
    }
}

/**
 * The edge with a `t`.
 * @param element - The element.
 * @param t - Its `t`, which is its row.
 * @returns The edge.
 */
function edgeAt(element: Graphty, t: number): Edge {
    const edge = element.graph.getDataManager().edgesByIndex[t];
    assert.isDefined(edge);
    return edge;
}

describe("changed rows of the drawn masks reach the renderer", () => {
    it("writes and places only the rows an undo changed, with no walk", async () => {
        const element = await narrowed();
        const before = visibleIds(element);
        const walk = vi.spyOn(element.graph.getUpdateManager(), "forceEdgeWalk");
        const work = counting();

        await element.session.undo();
        await drawn(element);

        const after = visibleIds(element);
        const dm = element.graph.getDataManager();
        const entered = [...after].filter((id) => !before.has(id));
        const enteredNodes = entered.filter((id) => dm.nodes.has(id)).length;
        const enteredEdges = entered.length - enteredNodes;
        assert.strictEqual(enteredNodes, NARROWED_FROM - KEPT_FROM, "the narrowing's nodes came back");
        assert.isAbove(enteredEdges, 0, "and edges with them");
        assert.isTrue(
            [...before].every((id) => after.has(id)),
            "nothing left",
        );

        assert.strictEqual(work.nodeWrites.mock.calls.length, enteredNodes, "a write per node that moved");
        assert.strictEqual(work.edgeWrites.mock.calls.length, enteredEdges, "a write per edge that moved");
        assert.strictEqual(work.edgeUpdates.mock.calls.length, enteredEdges, "each revealed edge placed once");
        assert.strictEqual(walk.mock.calls.length, 0, "no walk of every edge");
        assertDrawnAsVisible(element, "after the undo");
    });

    it("writes the rows in row order", async () => {
        const element = await narrowed();
        const work = counting();
        await element.session.undo();
        await drawn(element);

        const rows = (work.nodeWrites.mock.contexts as Node[]).map((node) => node.index);
        assert.isAbove(rows.length, 1);
        for (let at = 1; at < rows.length; at++) {
            assert.isAtLeast(rows[at], rows[at - 1], `write ${String(at)}`);
        }
    });

    it("walks every row for a filter evaluated again, then follows the rows of its undo", async () => {
        const element = await loaded();
        await element.session.visibility.set(keptFrom(KEPT_FROM));
        await drawn(element);

        const filter = counting();
        await element.session.visibility.set(keptFrom(NARROWED_FROM));
        await drawn(element);
        assert.strictEqual(filter.edgeWrites.mock.calls.length, EDGES, "a filter rewrites its mask wholesale");
        assertDrawnAsVisible(element, "after the filter");
        vi.restoreAllMocks();

        const undo = counting();
        await element.session.undo();
        await drawn(element);
        assert.isBelow(undo.edgeWrites.mock.calls.length, EDGES / 10, "the undo follows the rows");
        assertDrawnAsVisible(element, "after the undo");
    });

    it("shows a selection made in the same pass as the rows", async () => {
        const element = await narrowed();
        const before = visibleIds(element);
        const work = counting();
        const kept = edgeAt(element, KEPT);

        const undo = element.session.undo();
        await element.session.selection.apply({ nodes: ["n5", `n${String(NARROWED_FROM)}`], edges: [kept.id] });
        await undo;
        await drawn(element);

        const changed = [...visibleIds(element)].filter((id) => !before.has(id));
        const dm = element.graph.getDataManager();
        const enteredNodes = changed.filter((id) => dm.nodes.has(id)).length;
        assert.strictEqual(work.nodeWrites.mock.calls.length, enteredNodes);
        assert.strictEqual(work.edgeWrites.mock.calls.length, changed.length - enteredNodes);
        assert.isTrue(dm.nodes.get(`n${String(NARROWED_FROM)}`)?.isSelected());
        assert.isTrue(kept.isSelected());
        assertDrawnAsVisible(element, "after the undo and the selection");
    });

    it("walks every edge for a revealed edge with a support point", async () => {
        const element = await narrowed(REVEALED);
        assert.isFalse(edgeAt(element, REVEALED).isRenderVisible(), "the narrowing hid it");
        const walk = vi.spyOn(element.graph.getUpdateManager(), "forceEdgeWalk");
        const work = counting();

        await element.session.undo();
        await drawn(element);

        assert.isTrue(edgeAt(element, REVEALED).isRenderVisible());
        assert.isAtLeast(walk.mock.calls.length, 1, "only a walk tells the support points of a revealed edge");
        assert.isBelow(work.edgeWrites.mock.calls.length, EDGES / 10, "the writes still follow the rows");
        assert.isAtLeast(work.edgeUpdates.mock.calls.length, EDGES, "every edge placed by the walk");
        assertDrawnAsVisible(element, "after a bowed reveal");
    });

    it("walks every edge for a hidden edge the support points still hold", async () => {
        const element = await narrowed(REVEALED);
        await element.session.undo();
        await drawn(element);
        assert.isTrue(edgeAt(element, REVEALED).isRenderVisible());
        const walk = vi.spyOn(element.graph.getUpdateManager(), "forceEdgeWalk");
        const work = counting();

        await element.session.redo();
        await drawn(element);

        assert.isFalse(edgeAt(element, REVEALED).isRenderVisible());
        assert.isAtLeast(walk.mock.calls.length, 1);
        assert.isBelow(work.edgeWrites.mock.calls.length, EDGES / 10, "the writes still follow the rows");
        assert.isAtLeast(work.edgeUpdates.mock.calls.length, EDGES, "every edge placed by the walk");
    });

    it("does not walk when the edge with a support point is not among the rows", async () => {
        const element = await narrowed(KEPT);
        const walk = vi.spyOn(element.graph.getUpdateManager(), "forceEdgeWalk");
        const work = counting();

        await element.session.undo();
        await drawn(element);

        assert.strictEqual(walk.mock.calls.length, 0);
        assert.strictEqual(work.edgeUpdates.mock.calls.length, work.edgeWrites.mock.calls.length);
    });

    it("walks every node for a showContext switch in the same pass", async () => {
        const element = await narrowed();
        const work = counting();
        const undo = element.session.undo();
        element.session.visibility.showContext = true;
        await undo;
        await drawn(element);

        assert.strictEqual(work.nodeWrites.mock.calls.length, NODES, "a full walk");
        const dm = element.graph.getDataManager();
        for (const node of dm.nodes.values()) {
            const want = element.session.visibility.isVisible(node.id) ? "visible" : "context";
            assert.strictEqual(node.getRenderState(), want, `node ${String(node.id)}`);
        }
    });

    it("shows and hides nothing by mask for a time window's steps, which hide by style", async () => {
        const element = await loaded();
        const { time } = element.session;
        await time.setField({ edges: { start: "t" } });
        await time.window({ from: 0, to: 2_000, step: 100 });
        await time.seek(10, { commit: false });
        await drawn(element);

        const work = counting();
        const step = await time.seek(300, { commit: false });
        await drawn(element);

        assert.isAbove(step.entered.edges + step.left.edges, 0, "the step moved edges in and out");
        assert.strictEqual(work.nodeWrites.mock.calls.length, 0, "no node shown or hidden by a mask");
        assert.strictEqual(work.edgeWrites.mock.calls.length, 0, "no edge shown or hidden by a mask");
    });
});
