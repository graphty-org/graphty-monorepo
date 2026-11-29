/**
 * @file The layout manager over a real data manager, styles and a NullEngine scene, with no
 * renderer: the refusals a build gives (an unknown layout, options a built-in engine's schema
 * rejects, an engine that fails while it is set up), the consumer's pause, a scope whose set is
 * removed, a scope built over an empty graph, and the read-only facts the manager reports.
 */
// Registers the element's engines, which is what `setLayout` looks them up in.
import "../../src/layout/index";

import { NullEngine, Scene } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";

import type { AuthoredLayoutDescriptor, Scope } from "../../src/catalog/types";
import { GraphtyError, isGraphtyError } from "../../src/errors";
import type { GraphErrorEvent } from "../../src/events";
import { LayoutEngine } from "../../src/layout/LayoutEngine";
import { NGraphEngine } from "../../src/layout/NGraphLayoutEngine";
import { DataManager } from "../../src/managers/DataManager";
import { EventManager } from "../../src/managers/EventManager";
import { DefaultGraphContext } from "../../src/managers/GraphContext";
import { LayoutManager, layoutManagerInternals } from "../../src/managers/LayoutManager";
import { StatsManager } from "../../src/managers/StatsManager";
import { MeshCache } from "../../src/meshes/MeshCache";
import { Styles } from "../../src/Styles";

/** What the next {@link FailingEngine} throws from `init()`. */
const failure: { next: unknown } = { next: new Error("the engine could not start") };

/** A third party's force layout whose set-up throws whatever {@link failure} holds. */
class FailingEngine extends NGraphEngine {
    static override type = "test-coverage-failing-init";
    static override descriptor: AuthoredLayoutDescriptor = {
        id: "test-coverage-failing-init",
        plainName: "Failing force",
        technicalName: "force layout whose set-up throws",
        description: "The force layout, with an init() that throws.",
        family: "force",
        kind: "live",
        maxDimensions: 3,
        sizeRating: "any",
        structuralInputs: [],
        engine: "test-coverage-failing-init",
        options: [],
    };

    override async init(): Promise<void> {
        await Promise.resolve();
        throw failure.next;
    }
}

LayoutEngine.register(FailingEngine);

interface Harness {
    readonly layouts: LayoutManager;
    readonly data: DataManager;
    readonly errors: GraphErrorEvent[];
    /** What `detached` answers for every scope. */
    detached: boolean;
}

/**
 * Settle a promise to what it rejected with, or undefined when it resolved.
 * @param promise - The promise.
 * @returns The rejection.
 */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(
        () => undefined,
        (error: unknown) => error,
    );
}

/**
 * Add a ring of nodes, which a force layout takes many steps to settle.
 * @param data - The data manager.
 * @param size - How many nodes.
 */
function ring(data: DataManager, size: number): void {
    const ids = Array.from({ length: size }, (_, index) => `n${String(index)}`);
    data.addNodes(ids.map((id) => ({ id })));
    data.addEdges(ids.map((id, index) => ({ src: id, dst: ids[(index + 1) % size] })));
}

/**
 * Settle a promise that must reject with a `GraphtyError`.
 * @param promise - The promise.
 * @returns The error.
 */
async function refusal(promise: Promise<unknown>): Promise<GraphtyError> {
    const error = await rejection(promise);
    assert.isTrue(isGraphtyError(error), String(error));
    return error as GraphtyError;
}

describe("the layout manager over a graph with no renderer", () => {
    const disposers: (() => void)[] = [];

    afterEach(() => {
        for (const dispose of disposers.splice(0)) {
            dispose();
        }
        failure.next = new Error("the engine could not start");
    });

    /**
     * A layout manager wired to a real data manager and a graph context over a NullEngine scene,
     * with a scope source that resolves `{ nodes }` scopes.
     * @returns The harness.
     */
    function harness(): Harness {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const styles = Styles.default();
        const eventManager = new EventManager();
        const data = new DataManager(eventManager, styles);
        const layouts = new LayoutManager(eventManager, data, styles);
        const context = new DefaultGraphContext(
            () => styles,
            data,
            layouts,
            new MeshCache(),
            scene,
            new StatsManager(eventManager),
            {},
        );
        data.setGraphContext(context);
        layouts.setGraphContext(context);
        const errors: GraphErrorEvent[] = [];
        eventManager.onGraphEvent.add((event) => {
            if (event.type === "error") {
                errors.push(event);
            }
        });
        const h: Harness = { layouts, data, errors, detached: false };
        layouts.setScopeSource({
            canonical: (input) => input as Scope,
            members: (scope) => (typeof scope === "object" && "nodes" in scope ? scope.nodes : []),
            detached: () => h.detached,
        });
        disposers.push(() => {
            layouts.dispose();
            scene.dispose();
            engine.dispose();
        });
        return h;
    }

    describe("with no engine", () => {
        it("reports an empty, settled layout", async () => {
            const { layouts } = harness();
            await layouts.init();

            assert.isFalse(layouts.hasLayoutEngine());
            assert.isUndefined(layouts.layoutType);
            assert.deepStrictEqual([...layouts.nodes], []);
            assert.deepStrictEqual([...layouts.edges], []);
            assert.isFalse(layouts.isPaused);
            assert.isFalse(layouts.building);
            assert.isFalse(layouts.drawingHeld);
            assert.deepStrictEqual(layouts.getStats(), {
                layoutType: undefined,
                isRunning: false,
                isSettled: true,
                isPaused: false,
                nodeCount: 0,
                edgeCount: 0,
            });
            assert.isUndefined(layouts.groupBox("a"));
        });

        it("steps nothing", () => {
            const { layouts } = harness();
            layouts.stepBatch();

            assert.strictEqual(layouts.steppedPublishes, 0);
        });
    });

    describe("with an engine built", () => {
        it("counts the nodes and edges it lays out and reads their positions", async () => {
            const { layouts, data } = harness();
            data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
            data.addEdges([
                { src: "a", dst: "b" },
                { src: "b", dst: "c" },
            ]);
            await layoutManagerInternals.setLayout(layouts, "circular", {});

            assert.isTrue(layouts.hasLayoutEngine());
            const stats = layouts.getStats();
            assert.strictEqual(stats.layoutType, "circular");
            assert.strictEqual(stats.nodeCount, 3);
            assert.strictEqual(stats.edgeCount, 2);
            assert.lengthOf([...layouts.nodes], 3);
            assert.lengthOf([...layouts.edges], 2);

            const node = data.nodes.get("a");
            assert.isDefined(node);
            const position = layouts.getNodePosition(node);
            assert.isDefined(position);
            assert.lengthOf(position, 3);
            assert.isTrue(
                position.every((value) => Number.isFinite(value)),
                "every coordinate is a number",
            );
        });

        it("names the built layout through the internals' styles", () => {
            const { layouts } = harness();
            const styles = Styles.default();
            layouts.updateStyles(styles);

            assert.strictEqual(layoutManagerInternals.styles(layouts), styles);
        });

        it("publishes the engine's answer each time a running layout is stepped", async () => {
            const { layouts, data } = harness();
            ring(data, 20);
            await layoutManagerInternals.setLayout(layouts, "ngraph", { seed: 7 });
            const before = layouts.steppedPublishes;

            layouts.stepBatch();
            layouts.stepBatch();

            assert.strictEqual(layouts.steppedPublishes, before + 2);
        });

        it("steps unseen under reduced motion, holding the drawing until it is published", async () => {
            const { layouts, data } = harness();
            ring(data, 20);
            await layoutManagerInternals.setLayout(layouts, "ngraph", { seed: 7 });
            layouts.reducedMotion = true;
            const before = layouts.steppedPublishes;

            layouts.stepBatch();

            assert.strictEqual(layouts.steppedPublishes, before, "nothing published");
            assert.isTrue(layouts.drawingHeld, "the drawing waits for the layout");

            layouts.reducedMotion = false;
            layouts.stepBatch();

            assert.strictEqual(layouts.steppedPublishes, before + 1);
            assert.isFalse(layouts.drawingHeld);
        });
    });

    describe("the consumer's pause", () => {
        it("holds against the element's own restarts until it is resumed", async () => {
            const { layouts, data } = harness();
            data.addNodes([{ id: "a" }, { id: "b" }]);
            await layoutManagerInternals.setLayout(layouts, "ngraph", {});
            const motions: string[] = [];
            layouts.onMotion = (motion) => motions.push(motion);

            layouts.setPaused(true);
            layouts.running = true;

            assert.isFalse(layouts.running, "a restart does not undo the pause");
            assert.isTrue(layouts.isPaused, "ngraph never settles, so a pause leaves it unfinished");
            assert.strictEqual(layouts.motion, "paused");
            assert.isTrue(layouts.getStats().isPaused);

            layouts.setPaused(false);

            assert.isTrue(layouts.running);
            assert.isFalse(layouts.isPaused);
            assert.deepStrictEqual(motions, ["paused", "running"]);
        });

        it("lands a static layout's held re-run when it is resumed", async () => {
            const { layouts, data } = harness();
            data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
            await layoutManagerInternals.setLayout(layouts, "circular", {});

            layouts.setPaused(true);
            layouts.setPaused(false);

            assert.isTrue(layouts.running);
            assert.strictEqual(layouts.getStats().nodeCount, 3);
        });
    });

    describe("refusals", () => {
        it("refuses a layout nothing answers to with E_UNKNOWN_LAYOUT and the names it could take", async () => {
            const { layouts } = harness();
            const error = await refusal(layoutManagerInternals.setLayout(layouts, "no-such-layout", {}));

            assert.strictEqual(error.code, "E_UNKNOWN_LAYOUT");
            const details = error.details as { layout: string; available: string[] };
            assert.strictEqual(details.layout, "no-such-layout");
            assert.include(details.available, "circular");
            assert.include(details.available, "ngraph");
            assert.isFalse(layouts.hasLayoutEngine());
        });

        it("refuses a built-in engine's missing required option with E_OPTION_RANGE naming it", async () => {
            const { layouts } = harness();
            const error = await refusal(layoutManagerInternals.setLayout(layouts, "bfs", {}));

            assert.strictEqual(error.code, "E_OPTION_RANGE");
            assert.deepStrictEqual(error.details, { kind: "layout", id: "bfs", option: "start" });
        });

        it("refuses a built-in engine's out-of-range option with E_OPTION_RANGE and the value", async () => {
            const { layouts } = harness();
            const error = await refusal(layoutManagerInternals.setLayout(layouts, "bfs", { start: true }));

            assert.strictEqual(error.code, "E_OPTION_RANGE");
            assert.deepStrictEqual(error.details, { kind: "layout", id: "bfs", option: "start", value: true });
        });

        it("wraps an engine's uncoded set-up failure as E_INTERNAL and keeps the engine that was running", async () => {
            const { layouts, data, errors } = harness();
            data.addNodes([{ id: "a" }, { id: "b" }]);
            await layoutManagerInternals.setLayout(layouts, "circular", {});

            const error = await refusal(layoutManagerInternals.setLayout(layouts, FailingEngine.type, {}));

            assert.strictEqual(error.code, "E_INTERNAL");
            assert.deepStrictEqual(error.details, { layout: FailingEngine.type, phase: "initialised" });
            assert.strictEqual(layouts.layoutType, "circular", "the layout that was running is still running");
            assert.lengthOf(errors, 1, "one error event");
            assert.strictEqual(errors[0]?.error, error, "the event carries the error the caller got");
            assert.deepStrictEqual(errors[0]?.details, { layoutType: FailingEngine.type, phase: "initialised" });
        });

        it("hands back an engine's coded set-up failure untouched", async () => {
            const { layouts, errors } = harness();
            const coded = new GraphtyError({
                code: "E_TOO_LARGE",
                message: "too many nodes",
                source: "layout",
                details: { limit: 1 },
            });
            failure.next = coded;

            const error = await rejection(layoutManagerInternals.setLayout(layouts, FailingEngine.type, {}));

            assert.strictEqual(error, coded);
            assert.isFalse(layouts.hasLayoutEngine());
            assert.strictEqual(errors[0]?.error, coded);
        });

        it("wraps a thrown non-error as E_INTERNAL naming what was thrown", async () => {
            const { layouts } = harness();
            failure.next = "a string";

            const error = await refusal(layoutManagerInternals.setLayout(layouts, FailingEngine.type, {}));

            assert.strictEqual(error.code, "E_INTERNAL");
            assert.include(error.message, "a string");
        });
    });

    describe("a scope", () => {
        it("lets go of every held node when the scope's set is removed", async () => {
            const h = harness();
            h.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
            await layoutManagerInternals.setLayout(h.layouts, "ngraph", {}, { nodes: ["a"] });
            assert.isDefined(h.layouts.scopeUser(), "the layout holds nodes for its scope");

            h.layouts.releaseDetachedScope();
            assert.isDefined(h.layouts.scopeUser(), "a scope still attached is kept");

            h.detached = true;
            h.layouts.setPaused(false);
            h.layouts.running = false;
            h.layouts.releaseDetachedScope();

            assert.isUndefined(h.layouts.scopeUser(), "nothing is held any more");
            assert.isTrue(h.layouts.running, "the layout runs over the whole graph");
        });

        it("takes the members a scope built over an empty graph owes once nodes arrive", async () => {
            const h = harness();
            await layoutManagerInternals.setLayout(h.layouts, "ngraph", {}, { nodes: ["a"] });

            layoutManagerInternals.takeOwedMembers(h.layouts);
            h.data.addNodes([{ id: "a" }, { id: "b" }]);
            layoutManagerInternals.takeOwedMembers(h.layouts);

            const user = h.layouts.scopeUser();
            assert.isDefined(user);
            assert.deepStrictEqual(user.scope, { nodes: ["a"] });
            assert.deepStrictEqual(user.user, { kind: "layout", id: "ngraph", label: "Layout (ngraph)" });
        });

        it("holds nothing when the owed scope's set was removed before nodes arrived", async () => {
            const h = harness();
            await layoutManagerInternals.setLayout(h.layouts, "ngraph", {}, { nodes: ["a"] });

            h.detached = true;
            h.data.addNodes([{ id: "a" }, { id: "b" }]);
            layoutManagerInternals.takeOwedMembers(h.layouts);

            assert.isUndefined(h.layouts.scopeUser(), "a carried scope that cannot resolve holds nothing");
            assert.deepStrictEqual(h.layouts.scope, { nodes: ["a"] }, "the scope is still carried");
        });
    });
});
