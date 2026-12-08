import { fromEdgeArrays } from "@graphty/graph-format";
import { kamadaKawai } from "@graphty/layout";
import { afterEach, assert, beforeEach, describe, expect, it } from "vitest";

import { LAYOUT_DESCRIPTORS } from "../../src/catalog/layouts";
import { GraphtyError, isGraphtyError } from "../../src/errors";
import { Graph } from "../../src/Graph";
import { LayoutEngine, layoutEngineInternals } from "../../src/layout/LayoutEngine";
import { DataManager, EventManager, LayoutManager } from "../../src/managers";
import { layoutManagerInternals } from "../../src/managers/LayoutManager";
import { dispatcherOf } from "../../src/session/GraphSession";
import { cleanupTestGraph, createTestGraph } from "../helpers/testSetup";

describe("LayoutManager", () => {
    let graph: Graph;
    let layoutManager: LayoutManager;

    /**
     * Where the layout engine has a node, on either render path: looked up by id, since under
     * renderPath "batched" the engine is handed rows and its `nodes` list is empty.
     * @param id - The node.
     * @returns Its position, or undefined.
     */
    const positionOf = (id: string): [number, number, number] | undefined => {
        const node = graph.getDataManager().getNode(id);
        assert.isDefined(node, `node ${id} is stored`);
        return layoutManager.getNodePosition(node);
    };

    beforeEach(async () => {
        graph = await createTestGraph();
        layoutManager = graph.getLayoutManager();
    });

    afterEach(() => {
        cleanupTestGraph(graph);
    });

    describe("initialization", () => {
        it("should initialize without errors", async () => {
            await layoutManager.init();
            assert.isNotNull(layoutManager);
        });

        it("should dispose without errors", () => {
            layoutManager.dispose();
            assert.isNotNull(layoutManager);
        });

        it("should dispose layout engine on dispose", async () => {
            await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});
            layoutManager.dispose();

            // LayoutEngine doesn't have a dispose method in the abstract interface
            // This test just ensures dispose() doesn't throw
            assert.isNotNull(layoutManager);
        });
    });

    describe("layout management", () => {
        it("should set layout engine", async () => {
            await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});

            assert.isNotNull(layoutManager.layoutEngine);
            assert.equal(layoutManager.layoutEngine?.type, "ngraph");
            assert.isTrue(layoutManager.running);
        });

        it("should run pre-steps when setting layout", async () => {
            // Add some nodes first so we have something to layout
            const dataManager = graph.getDataManager();
            dataManager.addNodes([
                { id: "node1", label: "Node 1" },
                { id: "node2", label: "Node 2" },
            ] as Record<string, unknown>[]);

            await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});

            // Verify layout was initialized
            assert.isNotNull(layoutManager.layoutEngine);
            assert.isTrue(layoutManager.running);
        });

        it("should run configured number of pre-steps when setting layout", async () => {
            // Configure pre-steps in styles
            graph.setLayoutBehavior({ layout: { preSteps: 10 } });

            // Add some nodes
            const dataManager = graph.getDataManager();
            dataManager.addNodes([
                { id: "node1", label: "Node 1" },
                { id: "node2", label: "Node 2" },
                { id: "node3", label: "Node 3" },
            ] as Record<string, unknown>[]);
            dataManager.addEdges([
                { id: "edge1", src: "node1", dst: "node2" },
                { id: "edge2", src: "node2", dst: "node3" },
            ] as Record<string, unknown>[]);

            // Track the number of steps called during layout initialization
            let stepCount = 0;

            // Mock the LayoutEngine.get method to return a layout with instrumented step method
            const originalGet = LayoutEngine.get;
            LayoutEngine.get = (type: string, opts: object) => {
                const engine = originalGet(type, opts);
                if (engine) {
                    const originalStep = engine.step.bind(engine);
                    engine.step = () => {
                        stepCount++;
                        originalStep();
                    };
                    // Ensure the layout doesn't settle during pre-steps
                    Object.defineProperty(engine, "isSettled", {
                        get: () => stepCount >= 10,
                        configurable: true,
                    });
                }

                return engine;
            };

            try {
                // Set layout which should trigger pre-steps
                await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});

                // Verify that pre-steps were run
                assert.equal(stepCount, 10, "Layout engine should have been stepped 10 times for pre-steps");

                // Verify layout is still running after pre-steps
                assert.isTrue(layoutManager.running);
            } finally {
                // Restore original method
                LayoutEngine.get = originalGet;
            }
        });

        it("should report an unknown layout name as a coded failure", async () => {
            // A bare TypeError left a consumer parsing a message to find out what went wrong, and
            // told it nothing about what it could have asked for instead.
            await expect(layoutManagerInternals.setLayout(layoutManager, "unknown", {})).rejects.toThrow(GraphtyError);

            let thrown: unknown;
            try {
                await layoutManagerInternals.setLayout(layoutManager, "unknown", {});
            } catch (error) {
                thrown = error;
            }

            assert.isTrue(isGraphtyError(thrown), "an unknown layout fails as a GraphtyError");
            const failure = thrown as GraphtyError;
            assert.strictEqual(failure.code, "E_UNKNOWN_LAYOUT");
            assert.include(failure.details.available as readonly string[], "ngraph", "and it says what is available");
        });

        it("keeps a layout package's E_TOO_LARGE code and its facts instead of calling it internal", async () => {
            // The layout package refuses a graph whose n x n tables it cannot hold with a coded
            // RangeError; the element used to rewrap every uncoded-looking throw as E_INTERNAL.
            let refusal: unknown;
            try {
                kamadaKawai(
                    fromEdgeArrays({
                        directed: false,
                        nodeCount: 3,
                        src: Uint32Array.of(0, 1),
                        dst: Uint32Array.of(1, 2),
                    }),
                    { maxNodes: 2 },
                );
            } catch (error) {
                refusal = error;
            }

            graph.setLayoutBehavior({ layout: { preSteps: 1 } });
            graph.getDataManager().addNodes([{ id: "a" }, { id: "b" }] as Record<string, unknown>[]);
            const originalGet = LayoutEngine.get;
            LayoutEngine.get = (type: string, opts: object) => {
                const engine = originalGet(type, opts);
                if (engine) {
                    engine.step = () => {
                        throw refusal;
                    };
                }

                return engine;
            };

            let thrown: unknown;
            try {
                await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});
            } catch (error) {
                thrown = error;
            } finally {
                LayoutEngine.get = originalGet;
            }

            assert.isTrue(isGraphtyError(thrown));
            const failure = thrown as GraphtyError;
            assert.strictEqual(failure.code, "E_TOO_LARGE");
            assert.strictEqual(failure.source, "layout");
            assert.include(failure.details, { nodeCount: 3, maxNodes: 2, layout: "ngraph" });
        });

        it("should handle zero pre-steps configuration", async () => {
            // Configure zero pre-steps
            graph.setLayoutBehavior({ layout: { preSteps: 0 } });

            // Add some nodes
            const dataManager = graph.getDataManager();
            dataManager.addNodes([
                { id: "node1", label: "Node 1" },
                { id: "node2", label: "Node 2" },
            ] as Record<string, unknown>[]);

            // Track the number of steps called during layout initialization
            let stepCount = 0;

            // Mock the LayoutEngine.get method to return a layout with instrumented step method
            const originalGet = LayoutEngine.get;
            LayoutEngine.get = (type: string, opts: object) => {
                const engine = originalGet(type, opts);
                if (engine) {
                    const originalStep = engine.step.bind(engine);
                    engine.step = () => {
                        stepCount++;
                        originalStep();
                    };
                }

                return engine;
            };

            try {
                // Set layout which should NOT trigger any pre-steps
                await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});

                // Verify that NO pre-steps were run
                assert.equal(stepCount, 0, "Layout engine should not have been stepped when preSteps is 0");

                // Verify layout is still running
                assert.isTrue(layoutManager.running);
            } finally {
                // Restore original method
                LayoutEngine.get = originalGet;
            }
        });

        it("should ensure pre-steps affect node positions", async () => {
            // Configure pre-steps in styles
            graph.setLayoutBehavior({ layout: { preSteps: 50 } });

            // Add some nodes in a connected graph
            const dataManager = graph.getDataManager();
            dataManager.addNodes([
                { id: "node1", label: "Node 1" },
                { id: "node2", label: "Node 2" },
                { id: "node3", label: "Node 3" },
                { id: "node4", label: "Node 4" },
            ] as Record<string, unknown>[]);
            dataManager.addEdges([
                { id: "edge1", src: "node1", dst: "node2" },
                { id: "edge2", src: "node2", dst: "node3" },
                { id: "edge3", src: "node3", dst: "node4" },
                { id: "edge4", src: "node4", dst: "node1" },
            ] as Record<string, unknown>[]);

            // Set layout which should trigger pre-steps
            await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});

            // Get positions after pre-steps
            const positions = ["node1", "node2", "node3", "node4"].map(positionOf);

            // Verify that nodes have positions
            positions.forEach((pos, i) => {
                assert.isDefined(pos, `Node ${i} should have a position after pre-steps`);

                if (pos) {
                    assert.isArray(pos);
                    assert.equal(pos.length, 3);
                }
            });

            // For force-directed layouts, pre-steps should spread nodes apart
            // Check that not all nodes are at the same position
            const uniquePositions = new Set(positions.map((p) => p?.join(",")));
            assert.isAbove(uniquePositions.size, 1, "Pre-steps should result in nodes having different positions");

            // Verify layout is still running after pre-steps
            assert.isTrue(layoutManager.running);
        });

        it("should dispose previous layout when setting new one", async () => {
            // Set first layout
            await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});
            const firstEngine = layoutManager.layoutEngine;

            // Set second layout
            await layoutManagerInternals.setLayout(layoutManager, "random", {});

            // LayoutEngine doesn't have a dispose method, so we just check that layout was set
            assert.isNotNull(firstEngine);
            assert.equal(layoutManager.layoutEngine?.type, "random");
        });
    });

    describe("layout stepping", () => {
        beforeEach(async () => {
            await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});
        });

        it("should step layout when running", () => {
            layoutManager.step();
            // Should not throw
            assert.isNotNull(layoutManager);
        });

        it("should not step when not running", () => {
            layoutManager.running = false;
            layoutManager.step();
            // Should not throw
            assert.isNotNull(layoutManager);
        });

        it("should not step when no layout engine", async () => {
            // Create new manager without layout
            const container = document.createElement("div");
            document.body.appendChild(container);
            const newGraph = new Graph(container);
            await newGraph.init();
            const newManager = newGraph.getLayoutManager();

            newManager.step();
            // Should not throw
            assert.isNotNull(newManager);

            // Cleanup
            newGraph.shutdown();
            container.remove();
        });
    });

    // The engine holding the graph's own `Node`s and `Edge`s is the "objects" path; under "batched" it is
    // handed rows. So this runs on "objects" in every project.
    describe("node and edge management", () => {
        beforeEach(() => {
            graph.setRenderPath("objects");
        });

        it("should get nodes from layout engine", async () => {
            // Add some test data
            const dataManager = graph.getDataManager();
            dataManager.addNodes([
                { id: "node1", label: "Node 1" },
                { id: "node2", label: "Node 2" },
            ] as Record<string, unknown>[]);

            await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});

            const nodes = Array.from(layoutManager.nodes);
            assert.equal(nodes.length, 2);
            assert.equal(nodes[0].id, "node1");
            assert.equal(nodes[1].id, "node2");
        });

        it("should get edges from layout engine", async () => {
            // Add some test data
            const dataManager = graph.getDataManager();
            dataManager.addNodes([
                { id: "node1", label: "Node 1" },
                { id: "node2", label: "Node 2" },
            ] as Record<string, unknown>[]);
            dataManager.addEdges([{ id: "edge1", src: "node1", dst: "node2" }] as Record<string, unknown>[]);

            await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});

            const edges = Array.from(layoutManager.edges);
            assert.equal(edges.length, 1);
            assert.equal(edges[0].id, "0", "the engine holds the same Edge, under the element's own id");
        });
    });

    describe("position management", () => {
        beforeEach(async () => {
            // Add some test data
            const dataManager = graph.getDataManager();
            dataManager.addNodes([{ id: "node1", label: "Node 1" }] as Record<string, unknown>[]);

            await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});
        });

        it("should get node position from layout engine", () => {
            const position = positionOf("node1");

            assert.isDefined(position);
            assert.isArray(position);
            assert.equal(position.length, 3);
        });

        it("should handle undefined position", () => {
            const position = positionOf("node1");

            assert.isDefined(position);
            assert.isArray(position);
        });

        it("should handle position without z coordinate", () => {
            const position = positionOf("node1");

            assert.isDefined(position);
            assert.equal(position.length, 3);
            // Z coordinate should default to 0 if not provided
            assert.isNumber(position[2]);
        });

        it("should return undefined when no layout engine", async () => {
            // Create new manager without layout
            const container = document.createElement("div");
            document.body.appendChild(container);
            const newGraph = new Graph(container);
            await newGraph.init();
            const newManager = newGraph.getLayoutManager();

            // Add a node to the new graph so we have a node to test with
            const newDataManager = newGraph.getDataManager();
            newDataManager.addNodes([{ id: "testNode", label: "Test Node" }] as Record<string, unknown>[]);

            const nodes = Array.from(newDataManager.nodes.values());
            const node = nodes[0];

            // Clear the layout engine to make it return undefined

            layoutManagerInternals.setEngine(newManager, undefined);

            const position = newManager.getNodePosition(node);

            assert.isUndefined(position);

            // Cleanup
            newGraph.shutdown();
            container.remove();
        });
    });

    describe("layout state", () => {
        it("should report settled state from layout engine", async () => {
            await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});

            const engine = layoutManager.layoutEngine;
            assert.isDefined(engine);
            assert.strictEqual(layoutManager.isSettled, engine.isSettled);
        });

        it("should report as settled when no layout engine", () => {
            // Get styles from current test graph
            const currentStyles = graph.styles;

            // Create a fresh layout manager without a graph (to avoid default layout)
            const eventManager = new EventManager();
            const dataManager = new DataManager(eventManager, currentStyles);
            const freshLayoutManager = new LayoutManager(eventManager, dataManager, currentStyles);

            // Should be settled when no layout engine is set
            assert.isTrue(freshLayoutManager.isSettled);

            // Cleanup
            freshLayoutManager.dispose();
        });

        it("a layout stopped before it converged is paused, not settled, and emits no graph-settled", async () => {
            graph.getDataManager().addNodes([{ id: "a" }, { id: "b" }] as Record<string, unknown>[]);
            await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});
            const engine = layoutManager.layoutEngine;
            assert.isDefined(engine);
            // Still arranging: the engine has not converged.
            Object.defineProperty(engine, "isSettled", { get: () => false });

            let settledEvents = 0;
            graph.getEventManager().addListener("graph-settled", () => {
                settledEvents += 1;
            });

            graph.setRunning(false);
            graph.update();

            assert.isFalse(layoutManager.isSettled, "a stop is not convergence");
            assert.isTrue(layoutManager.isPaused, "the stop is readable as its own state");
            assert.isTrue(layoutManager.getStats().isPaused);
            assert.isFalse(layoutManager.getStats().isSettled);
            assert.strictEqual(settledEvents, 0, "graph-settled is not emitted for a stop");
        });

        it("a converged layout is settled and not paused", async () => {
            graph.getDataManager().addNodes([{ id: "a" }] as Record<string, unknown>[]);
            await layoutManagerInternals.setLayout(layoutManager, "circular", {});
            layoutManager.running = false;

            assert.isTrue(layoutManager.isSettled);
            assert.isFalse(layoutManager.isPaused);
        });
    });

    describe("consumer pause", () => {
        it("holds through every internal restart until the consumer resumes", async () => {
            const dataManager = graph.getDataManager();
            dataManager.addNodes([{ id: "a" }, { id: "b" }] as Record<string, unknown>[]);
            await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});

            graph.setRunning(false);
            assert.isFalse(graph.isRunning());

            // What the element's own paths write: data arriving, a drag, a new layout.
            layoutManager.running = true;
            assert.isFalse(graph.isRunning(), "an internal restart does not undo the pause");

            dataManager.addNodes([{ id: "late" }] as Record<string, unknown>[]);
            await layoutManager.updatePositions([dataManager.getNode("late")!]);
            assert.isFalse(graph.isRunning(), "new data does not resume a paused layout");
            const late = layoutManager.getNodePosition(dataManager.getNode("late")!);
            assert.isDefined(late, "but the new node is placed");

            await layoutManagerInternals.setLayout(layoutManager, "circular", {});
            assert.isFalse(graph.isRunning(), "neither does setting another layout");

            graph.setRunning(true);
            assert.isTrue(graph.isRunning(), "the consumer's resume runs it again");
        });

        it("keeps a resting engine's publish scratch through its pre-steps and lets it go once after", async () => {
            graph.setLayoutBehavior({ layout: { preSteps: 20 } });
            graph.getDataManager().addNodes([{ id: "a" }, { id: "b" }, { id: "c" }] as Record<string, unknown>[]);
            graph.setRunning(false);

            const heldAfterStep: number[] = [];
            let built: LayoutEngine | undefined;
            const originalGet = LayoutEngine.get;
            LayoutEngine.get = (type: string, opts: object) => {
                const engine = originalGet(type, opts);
                if (engine) {
                    built = engine;
                    // Resting before its pre-steps, as a layout the consumer paused is.
                    layoutEngineInternals.rest(engine, true);
                    Object.defineProperty(engine, "isSettled", { get: () => false, configurable: true });
                    const originalStep = engine.step.bind(engine);
                    engine.step = () => {
                        originalStep();
                        heldAfterStep.push(layoutEngineInternals.scratchHeld(engine));
                    };
                }

                return engine;
            };

            try {
                await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});
            } finally {
                LayoutEngine.get = originalGet;
            }

            assert.strictEqual(heldAfterStep.length, 20);
            assert.isTrue(
                heldAfterStep.every((held) => held > 0),
                "held between steps, not made again on every step",
            );
            assert.isDefined(built);
            assert.strictEqual(layoutEngineInternals.scratchHeld(built), 0, "let go once the pre-steps are published");
        });
    });

    describe("a layout that cannot place the graph as it stands", () => {
        it("reports it on the error channel and the add is still drawn and painted", async () => {
            await graph.setLayout("planar");
            const ids = ["a", "b", "c", "d", "e"];
            await graph.addNodes(ids.map((id) => ({ id })));
            const errors: unknown[] = [];
            graph.on("error", (event) => errors.push(event));

            // The edges of K5, which planar refuses.
            await graph.addEdges(ids.flatMap((src, i) => ids.slice(i + 1).map((dst) => ({ src, dst }))));

            assert.lengthOf(errors, 1, "reported once, on the element's error channel");
            for (const node of graph.getNodes()) {
                assert.isNotNull(graph.getStylePainter().nodePaint(node.index), `node ${node.id} is painted`);
            }
        });
    });

    describe("while the lane is restoring", () => {
        it("neither a frame nor newcomers step the layout", async () => {
            const dataManager = graph.getDataManager();
            dataManager.addNodes([{ id: "a" }, { id: "b" }] as Record<string, unknown>[]);
            dataManager.addEdges([{ src: "a", dst: "b" }] as Record<string, unknown>[]);
            await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});
            const at = (): string => JSON.stringify(layoutManager.getNodePosition(dataManager.getNode("a")!));
            layoutManager.running = true;
            const { restoring } = layoutManager;
            layoutManager.restoring = () => true;
            // Strict state reports the placement it refuses; this test asks only that it refuses.
            const report = (globalThis as { __GRAPHTY_CAUGHT__?: (error: unknown) => void }).__GRAPHTY_CAUGHT__;
            const reported: unknown[] = [];
            (globalThis as { __GRAPHTY_CAUGHT__?: (error: unknown) => void }).__GRAPHTY_CAUGHT__ = (error) => {
                reported.push(error);
            };
            try {
                const before = at();
                layoutManager.step();
                assert.strictEqual(at(), before, "a frame does not step it");
                await layoutManager.updatePositions([dataManager.getNode("a")!]);
                assert.strictEqual(at(), before, "newcomers do not step it");
                assert.lengthOf(reported, 1, "strict state reports the placement");
            } finally {
                (globalThis as { __GRAPHTY_CAUGHT__?: (error: unknown) => void }).__GRAPHTY_CAUGHT__ = report;
                layoutManager.restoring = restoring;
            }
        });
    });

    describe("while a new layout waits its turn", () => {
        // The new engine starts from the arrangement it finds, so a frame that stepped the old
        // one first would make where the new layout ends depend on when frames fell.
        it("a frame does not step the engine it will replace", async () => {
            const dataManager = graph.getDataManager();
            dataManager.addNodes([{ id: "a" }, { id: "b" }] as Record<string, unknown>[]);
            dataManager.addEdges([{ src: "a", dst: "b" }] as Record<string, unknown>[]);
            await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});
            layoutManager.running = true;
            const at = (): string => JSON.stringify(layoutManager.getNodePosition(dataManager.getNode("a")!));
            const { replacing } = layoutManager;
            layoutManager.replacing = () => true;
            try {
                const before = at();
                layoutManager.step();
                assert.strictEqual(at(), before);
            } finally {
                layoutManager.replacing = replacing;
            }
        });

        it("is what the element asks while a layout.set is pending", async () => {
            const dispatcher = dispatcherOf(graph.getSession());
            const done = dispatcher.dispatch({ op: "layout.set", id: "circular", engine: "circular", options: {} });
            assert.isTrue(layoutManager.replacing(), "pending");
            await done;
            assert.isFalse(layoutManager.replacing(), "done");
        });
    });

    describe("catalogue ids", () => {
        it("setLayout accepts every id catalog.layouts() publishes, and engine names still work", async () => {
            // Each node has a location, which the location map reads from its columns.
            graph.getDataManager().addNodes([
                { id: "a", latitude: 45.43, longitude: 12.33 },
                { id: "b", latitude: 45.44, longitude: 12.34 },
            ] as Record<string, unknown>[]);
            graph.getDataManager().addEdges([{ src: "a", dst: "b" }] as Record<string, unknown>[]);
            // The options each layout requires; everything else runs on its defaults.
            const required: Record<string, object> = {
                hierarchical: { start: "a" },
                bipartite: { nodes: ["a"] },
                layers: { subsetKey: { first: ["a"], second: ["b"] } },
            };

            for (const { id, engine } of LAYOUT_DESCRIPTORS) {
                await layoutManagerInternals.setLayout(layoutManager, id, required[id] ?? {});
                assert.strictEqual(layoutManager.layoutType, engine, `"${id}" runs its default engine`);
            }

            await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});
            assert.strictEqual(layoutManager.layoutType, "ngraph");
        });
    });

    describe("2D layout dimension support", () => {
        it("should use 2D mode for NGraphEngine when twoD is set in styles", async () => {
            // Configure 2D mode in styles (testing deprecated API for backward compatibility)

            // The dimension's one home is the `layout` slice; the deprecated flag is computed from it.
            await graph.setViewMode("2d");

            // Add some nodes
            const dataManager = graph.getDataManager();
            dataManager.addNodes([
                { id: "node1", label: "Node 1" },
                { id: "node2", label: "Node 2" },
                { id: "node3", label: "Node 3" },
            ] as Record<string, unknown>[]);
            dataManager.addEdges([
                { id: "edge1", src: "node1", dst: "node2" },
                { id: "edge2", src: "node2", dst: "node3" },
            ] as Record<string, unknown>[]);

            // Set ngraph layout which should respect 2D configuration
            await layoutManagerInternals.setLayout(layoutManager, "ngraph", {});

            // Run some steps to let layout settle
            for (let i = 0; i < 100; i++) {
                layoutManager.step();
            }

            // Get positions for all nodes
            const positions = ["node1", "node2", "node3"].map(positionOf);

            // Verify all nodes have positions with z=0 in 2D mode
            positions.forEach((pos, i) => {
                assert.isDefined(pos, `Node ${i} should have a position`);

                if (pos) {
                    assert.equal(pos[2], 0, `Node ${i} Z coordinate should be 0 in 2D mode`);
                }
            });
        });

        it("should use 3D mode for NGraphEngine when twoD is not set", async () => {
            // Ensure 3D mode (testing deprecated API for backward compatibility)

            // The dimension's one home is the `layout` slice; the deprecated flag is computed from it.
            await graph.setViewMode("3d");

            // Add some nodes
            const dataManager = graph.getDataManager();
            dataManager.addNodes([
                { id: "node1", label: "Node 1" },
                { id: "node2", label: "Node 2" },
                { id: "node3", label: "Node 3" },
            ] as Record<string, unknown>[]);
            dataManager.addEdges([
                { id: "edge1", src: "node1", dst: "node2" },
                { id: "edge2", src: "node2", dst: "node3" },
            ] as Record<string, unknown>[]);

            // Set ngraph layout in 3D mode
            await layoutManagerInternals.setLayout(layoutManager, "ngraph", { seed: 12345 });

            // Run some steps to let layout settle
            for (let i = 0; i < 100; i++) {
                layoutManager.step();
            }

            // Get positions for all nodes
            const positions = ["node1", "node2", "node3"].map(positionOf);

            // In 3D mode, at least one node should have a non-zero z coordinate
            const hasNonZeroZ = positions.some((pos) => pos && Math.abs(pos[2]) > 0.001);
            assert.isTrue(hasNonZeroZ, "In 3D mode, nodes should have non-zero Z coordinates");
        });
    });
});
