/**
 * AI Commands End-to-End Tests
 *
 * Tests all AI commands against a real Graph instance with Babylon.js rendering.
 * These tests catch integration issues that unit tests with mocks cannot detect.
 *
 * @module test/browser/ai/commands-e2e
 */

import { afterEach, assert, beforeEach, describe, it } from "vitest";

import type { ExecutionResult } from "../../../src/ai/AiController";
import type { MockLlmProvider } from "../../../src/ai/providers/MockLlmProvider";
import type { Graph } from "../../../src/Graph";
import { cleanupE2EGraph, createE2EGraph, DEFAULT_TEST_EDGES, DEFAULT_TEST_NODES } from "../../helpers/e2e-graph-setup";

/**
 * Type for data returned by queryGraph command.
 */
interface QueryData {
    nodeCount?: number;
    edgeCount?: number;
    layout?: string;
    is2D?: boolean;
}

/**
 * Type for data returned by findNodes command.
 */
interface FindNodesData {
    count: number;
    total: number;
    returned: number;
    truncated: boolean;
    nodeIds: string[];
}

/**
 * Type for data returned by runAlgorithm command.
 */
interface RunAlgorithmData {
    algorithm: string;
    summary: { count: number; top: { id: string }[]; max: number | null };
    graph: Record<string, unknown>;
    path?: { nodeIds: string[]; total: number; truncated: boolean };
}

/**
 * Assert a command succeeded and ran at least one tool: a reader's words that match no scripted
 * response get the mock's plain-text answer, which succeeds without running anything.
 * @param result - The command's result.
 */
function assertCommandRan(result: ExecutionResult): void {
    assert.strictEqual(result.success, true, `${result.code}: ${result.message}`);
    assert.isAbove(Number(result.params?.toolCalls), 0, "no tool ran");
}

describe("AI Commands End-to-End", () => {
    let graph: Graph;

    beforeEach(async () => {
        // Create a real graphty-element with test data
        const result = await createE2EGraph({
            nodes: DEFAULT_TEST_NODES,
            edges: DEFAULT_TEST_EDGES,
            enableAi: true,
        });
        ({ graph } = result);
    });

    afterEach(() => {
        cleanupE2EGraph();
    });

    /**
     * Get the mock provider from the graph's AI manager.
     */
    function getProvider(): MockLlmProvider {
        const aiManager = graph.getAiManager();
        if (!aiManager) {
            throw new Error("AI Manager not initialized");
        }

        const provider = aiManager.getProvider() as MockLlmProvider;

        return provider;
    }

    describe("queryGraph command", () => {
        it("returns correct node count from real graph", async () => {
            const provider = getProvider();

            provider.setResponse("count nodes", {
                text: "",
                toolCalls: [{ id: "1", name: "queryGraph", arguments: { query: "nodeCount" } }],
            });

            const result = await graph.aiCommand("count nodes");

            assertCommandRan(result);
            assert.strictEqual((result.data as QueryData).nodeCount, 5);
        });

        it("returns correct edge count from real graph", async () => {
            const provider = getProvider();

            provider.setResponse("count edges", {
                text: "",
                toolCalls: [{ id: "1", name: "queryGraph", arguments: { query: "edgeCount" } }],
            });

            const result = await graph.aiCommand("count edges");

            assertCommandRan(result);
            assert.strictEqual((result.data as QueryData).edgeCount, 5);
        });

        it("returns graph summary with all statistics", async () => {
            const provider = getProvider();

            provider.setResponse("summary", {
                text: "",
                toolCalls: [{ id: "1", name: "queryGraph", arguments: { query: "summary" } }],
            });

            const result = await graph.aiCommand("summary");

            assertCommandRan(result);
            const data = result.data as QueryData;
            assert.ok(data.nodeCount !== undefined);
            assert.ok(data.edgeCount !== undefined);
        });

        it("returns current layout information", async () => {
            const provider = getProvider();

            provider.setResponse("layout", {
                text: "",
                toolCalls: [{ id: "1", name: "queryGraph", arguments: { query: "currentLayout" } }],
            });

            const result = await graph.aiCommand("what layout");

            assertCommandRan(result);
            assert.ok((result.data as QueryData).layout !== undefined);
        });
    });

    describe("setLayout command", () => {
        it("changes to circular layout", async () => {
            const provider = getProvider();

            provider.setResponse("circular", {
                text: "",
                toolCalls: [{ id: "1", name: "setLayout", arguments: { type: "circular" } }],
            });

            const result = await graph.aiCommand("circular");

            assertCommandRan(result);

            // Verify layout actually changed
            const layoutManager = graph.getLayoutManager();
            assert.strictEqual(layoutManager.layoutEngine?.type, "circular");
        });

        it("changes to force-directed layout", async () => {
            const provider = getProvider();

            provider.setResponse("force", {
                text: "",
                toolCalls: [{ id: "1", name: "setLayout", arguments: { type: "ngraph" } }],
            });

            const result = await graph.aiCommand("force");

            assertCommandRan(result);
            const layoutManager = graph.getLayoutManager();
            assert.strictEqual(layoutManager.layoutEngine?.type, "ngraph");
        });

        it("rejects invalid layout type with helpful error", async () => {
            const provider = getProvider();

            provider.setResponse("invalid", {
                text: "",
                toolCalls: [{ id: "1", name: "setLayout", arguments: { type: "nonexistent" } }],
            });

            const result = await graph.aiCommand("invalid");

            assert.strictEqual(result.success, false);
            assert.strictEqual(result.code, "AI_TOOL_FAILED");
            assert.deepInclude(result.params, { tool: "setLayout", cause: "E_UNKNOWN_LAYOUT" });
        });

        it("changes to spiral layout", async () => {
            const provider = getProvider();

            provider.setResponse("spiral", {
                text: "",
                toolCalls: [{ id: "1", name: "setLayout", arguments: { type: "spiral" } }],
            });

            const result = await graph.aiCommand("spiral");

            assertCommandRan(result);
            const layoutManager = graph.getLayoutManager();
            assert.strictEqual(layoutManager.layoutEngine?.type, "spiral");
        });

        it("changes to shell layout", async () => {
            const provider = getProvider();

            provider.setResponse("shell", {
                text: "",
                toolCalls: [{ id: "1", name: "setLayout", arguments: { type: "shell" } }],
            });

            const result = await graph.aiCommand("shell");

            assertCommandRan(result);
            const layoutManager = graph.getLayoutManager();
            assert.strictEqual(layoutManager.layoutEngine?.type, "shell");
        });

        it("changes to random layout", async () => {
            const provider = getProvider();

            provider.setResponse("random", {
                text: "",
                toolCalls: [{ id: "1", name: "setLayout", arguments: { type: "random" } }],
            });

            const result = await graph.aiCommand("random");

            assertCommandRan(result);
            const layoutManager = graph.getLayoutManager();
            assert.strictEqual(layoutManager.layoutEngine?.type, "random");
        });
    });

    describe("setDimension command", () => {
        it("switches to 2D mode", async () => {
            const provider = getProvider();

            // Ensure we start in 3D
            assert.strictEqual(graph.getViewMode() === "2d", false);

            provider.setResponse("2d", {
                text: "",
                toolCalls: [{ id: "1", name: "setDimension", arguments: { dimension: "2d" } }],
            });

            const result = await graph.aiCommand("2d");

            assertCommandRan(result);
            assert.strictEqual(graph.getViewMode() === "2d", true);
        });

        it("switches to 3D mode", async () => {
            const provider = getProvider();

            // First switch to 2D
            provider.setResponse("2d", {
                text: "",
                toolCalls: [{ id: "1", name: "setDimension", arguments: { dimension: "2d" } }],
            });
            await graph.aiCommand("2d");
            assert.strictEqual(graph.getViewMode() === "2d", true);

            // Now switch back to 3D
            provider.setResponse("3d", {
                text: "",
                toolCalls: [{ id: "1", name: "setDimension", arguments: { dimension: "3d" } }],
            });

            const result = await graph.aiCommand("3d");

            assertCommandRan(result);
            assert.strictEqual(graph.getViewMode() === "2d", false);
        });

        it("handles 2d string dimension parameter", async () => {
            const provider = getProvider();

            provider.setResponse("flat", {
                text: "",
                toolCalls: [{ id: "1", name: "setDimension", arguments: { dimension: "2d" } }],
            });

            const result = await graph.aiCommand("flat");

            assertCommandRan(result);
            assert.strictEqual(graph.getViewMode() === "2d", true);
        });

        it("handles 3d string dimension parameter", async () => {
            const provider = getProvider();

            // First switch to 2D
            provider.setResponse("2d", {
                text: "",
                toolCalls: [{ id: "1", name: "setDimension", arguments: { dimension: "2d" } }],
            });
            await graph.aiCommand("2d");

            provider.setResponse("3d", {
                text: "",
                toolCalls: [{ id: "1", name: "setDimension", arguments: { dimension: "3d" } }],
            });

            const result = await graph.aiCommand("3d");

            assertCommandRan(result);
            assert.strictEqual(graph.getViewMode() === "2d", false);
        });
    });

    describe("setImmersiveMode command", () => {
        it("gracefully handles VR when WebXR not available", async () => {
            const provider = getProvider();

            provider.setResponse("vr", {
                text: "",
                toolCalls: [{ id: "1", name: "setImmersiveMode", arguments: { mode: "vr" } }],
            });

            const result = await graph.aiCommand("vr");

            // Refused: WebXR is not available in the test browser
            assert.strictEqual(result.success, false);
            assert.strictEqual(result.code, "AI_TOOL_FAILED");
            assert.deepInclude(result.params, { tool: "setImmersiveMode", cause: "AI_NOT_AVAILABLE" });
        });

        it("gracefully handles AR when WebXR not available", async () => {
            const provider = getProvider();

            provider.setResponse("ar", {
                text: "",
                toolCalls: [{ id: "1", name: "setImmersiveMode", arguments: { mode: "ar" } }],
            });

            const result = await graph.aiCommand("ar");

            // Refused: WebXR is not available in the test browser
            assert.strictEqual(result.success, false);
            assert.strictEqual(result.code, "AI_TOOL_FAILED");
            assert.deepInclude(result.params, { tool: "setImmersiveMode", cause: "AI_NOT_AVAILABLE" });
        });

        it("handles exit immersive mode", async () => {
            const provider = getProvider();

            provider.setResponse("exit", {
                text: "",
                toolCalls: [{ id: "1", name: "setImmersiveMode", arguments: { mode: "exit" } }],
            });

            const result = await graph.aiCommand("exit");

            assertCommandRan(result);
        });
    });

    describe("multiple commands in sequence", () => {
        it("executes layout then dimension change", async () => {
            const provider = getProvider();

            // Change layout
            provider.setResponse("circular", {
                text: "",
                toolCalls: [{ id: "1", name: "setLayout", arguments: { type: "circular" } }],
            });
            const layoutResult = await graph.aiCommand("circular");
            assertCommandRan(layoutResult);

            // Change dimension
            provider.setResponse("2d", {
                text: "",
                toolCalls: [{ id: "1", name: "setDimension", arguments: { dimension: "2d" } }],
            });
            const dimResult = await graph.aiCommand("2d");
            assertCommandRan(dimResult);

            // Verify dimension changed
            assert.strictEqual(graph.getViewMode() === "2d", true);
            // Note: dimension change may reset layout to default, which is expected behavior
        });

        it("query works after layout change", async () => {
            const provider = getProvider();

            // Change layout
            provider.setResponse("spiral", {
                text: "",
                toolCalls: [{ id: "1", name: "setLayout", arguments: { type: "spiral" } }],
            });
            await graph.aiCommand("spiral");

            // Query should still work
            provider.setResponse("count", {
                text: "",
                toolCalls: [{ id: "1", name: "queryGraph", arguments: { query: "nodeCount" } }],
            });
            const result = await graph.aiCommand("count");

            assertCommandRan(result);
            assert.strictEqual((result.data as QueryData).nodeCount, 5);
        });

        it("executes dimension then layout change", async () => {
            const provider = getProvider();

            // Change dimension first
            provider.setResponse("2d", {
                text: "",
                toolCalls: [{ id: "1", name: "setDimension", arguments: { dimension: "2d" } }],
            });
            await graph.aiCommand("2d");

            // Then change layout
            provider.setResponse("shell", {
                text: "",
                toolCalls: [{ id: "1", name: "setLayout", arguments: { type: "shell" } }],
            });
            await graph.aiCommand("shell");

            // Verify both changes took effect
            assert.strictEqual(graph.getViewMode() === "2d", true);
            const layoutManager = graph.getLayoutManager();
            assert.strictEqual(layoutManager.layoutEngine?.type, "shell");
        });
    });

    describe("error handling", () => {
        it("handles command execution errors gracefully", async () => {
            const provider = getProvider();

            // Try to call a non-existent command
            provider.setResponse("bad", {
                text: "",
                toolCalls: [{ id: "1", name: "nonExistentCommand", arguments: {} }],
            });

            const result = await graph.aiCommand("bad");

            assert.strictEqual(result.success, false);
            assert.strictEqual(result.code, "AI_TOOL_UNKNOWN");
            assert.deepInclude(result.params, { tool: "nonExistentCommand" });
        });

        it("recovers after error and can execute new commands", async () => {
            const provider = getProvider();

            // First, cause an error
            provider.setResponse("bad", {
                text: "",
                toolCalls: [{ id: "1", name: "nonExistentCommand", arguments: {} }],
            });
            await graph.aiCommand("bad");

            // Now execute a valid command
            provider.setResponse("circular", {
                text: "",
                toolCalls: [{ id: "1", name: "setLayout", arguments: { type: "circular" } }],
            });
            const result = await graph.aiCommand("circular");

            assertCommandRan(result);
        });

        it("handles AI not enabled gracefully", async () => {
            // Create a graph without AI enabled
            cleanupE2EGraph();
            const noAiResult = await createE2EGraph({
                nodes: [{ id: "A" }],
                edges: [],
                enableAi: false,
            });

            const result = await noAiResult.graph.aiCommand("count nodes");

            assert.strictEqual(result.success, false);
            assert.strictEqual(result.code, "AI_NOT_ENABLED");
        });
    });

    describe("findNodes command", () => {
        it("finds all nodes with empty selector", async () => {
            const provider = getProvider();

            provider.setResponse("find all", {
                text: "",
                toolCalls: [{ id: "1", name: "findNodes", arguments: { selector: "" } }],
            });

            const result = await graph.aiCommand("find all nodes");

            assertCommandRan(result);
            assert.strictEqual((result.data as FindNodesData).count, 5);
            assert.strictEqual((result.data as FindNodesData).total, 5);
            assert.strictEqual((result.data as FindNodesData).truncated, false);
        });

        it("finds nodes with type selector", async () => {
            const provider = getProvider();

            provider.setResponse("find servers", {
                text: "",
                toolCalls: [{ id: "1", name: "findNodes", arguments: { selector: "data.type == 'server'" } }],
            });

            const result = await graph.aiCommand("find servers");

            assertCommandRan(result);
            // We have 2 server nodes (A and C)
            assert.strictEqual((result.data as FindNodesData).count, 2);
        });

        it("limits results when specified", async () => {
            const provider = getProvider();

            provider.setResponse("find first", {
                text: "",
                toolCalls: [{ id: "1", name: "findNodes", arguments: { selector: "", limit: 2 } }],
            });

            const result = await graph.aiCommand("find first 2");

            assertCommandRan(result);
            assert.strictEqual((result.data as FindNodesData).count, 2);
            assert.strictEqual((result.data as FindNodesData).total, 5);
            assert.strictEqual((result.data as FindNodesData).truncated, true);
        });
    });

    describe("runAlgorithm command", () => {
        /**
         * Send one runAlgorithm call through the AI pipeline.
         * @param args - The command's arguments.
         * @returns The command result.
         */
        async function runAlgorithmCall(args: Record<string, unknown>): ReturnType<Graph["aiCommand"]> {
            getProvider().setResponse("run it", {
                text: "",
                toolCalls: [{ id: "1", name: "runAlgorithm", arguments: args }],
            });

            return graph.aiCommand("run it");
        }

        it("passes a source and target and returns the route", async () => {
            // A-B, A-C, B-D, C-E, D-E: the route from A to E is A, C, E.
            const result = await runAlgorithmCall({
                namespace: "graphty",
                type: "dijkstra",
                options: { source: "A", target: "E" },
            });

            assertCommandRan(result);
            const data = result.data as RunAlgorithmData;
            assert.strictEqual(data.algorithm, "shortest-path");
            assert.deepEqual(data.path, { nodeIds: ["A", "C", "E"], total: 3, truncated: false });
            assert.strictEqual(data.graph.hops, 2);
        });

        it("draws the route it finds, and only the route", async () => {
            // The command always paints the run as the element does by default, so a path it finds
            // is drawn without the model having to ask (#10993).
            const { styles } = graph.getSession();
            const before = styles.list().length;
            assertCommandRan(
                await runAlgorithmCall({
                    namespace: "graphty",
                    type: "dijkstra",
                    options: { source: "A", target: "E" },
                }),
            );
            const added = new Set(
                styles
                    .list()
                    .slice(before)
                    .map((layer) => layer.id),
            );
            assert.isNotEmpty(added, "the path was not drawn");
            const painted = (id: string): boolean =>
                styles.explain({ node: id }).contributions.some((contribution) => added.has(contribution.layerId));
            for (const id of ["A", "C", "E"]) {
                assert.isTrue(painted(id), `${id} is on the path and not drawn`);
            }

            for (const id of ["B", "D"]) {
                assert.isFalse(painted(id), `${id} is off the path and drawn`);
            }
        });

        it("runs pagerank with an option", async () => {
            const result = await runAlgorithmCall({
                namespace: "graphty",
                type: "pagerank",
                options: { dampingFactor: 0.9 },
            });

            assertCommandRan(result);
            assert.strictEqual((result.data as RunAlgorithmData).summary.count, 5);
        });

        it("returns a bounded top-N summary for degree, never every node", async () => {
            cleanupE2EGraph();
            // A star: hub joined to 40 leaves.
            const leaves = Array.from({ length: 40 }, (_, i) => ({ id: `leaf${i}`, label: `Leaf ${i}`, type: "leaf" }));
            ({ graph } = await createE2EGraph({
                nodes: [{ id: "hub", label: "Hub", type: "hub" }, ...leaves],
                edges: leaves.map((leaf) => ({ src: "hub", dst: leaf.id })),
                enableAi: true,
            }));

            const result = await runAlgorithmCall({ namespace: "graphty", type: "degree" });

            assertCommandRan(result);
            const data = result.data as RunAlgorithmData;
            assert.strictEqual(data.summary.count, 41);
            assert.isAtMost(data.summary.top.length, 10);
            assert.strictEqual(data.summary.top[0].id, "hub");
            assert.isUndefined(data.path);
        });

        it("refuses an unknown option and names it", async () => {
            const result = await runAlgorithmCall({
                namespace: "graphty",
                type: "pagerank",
                options: { dampingFactr: 0.5 },
            });

            assert.strictEqual(result.success, false);
            assert.strictEqual(result.code, "AI_TOOL_FAILED");
            assert.deepInclude(result.params, { tool: "runAlgorithm", cause: "E_UNKNOWN_OPTION" });
            assert.include(result.message, "dampingFactr");
        });

        it("refuses an out-of-range option and names it", async () => {
            const result = await runAlgorithmCall({
                namespace: "graphty",
                type: "pagerank",
                options: { dampingFactor: 7 },
            });

            assert.strictEqual(result.success, false);
            assert.strictEqual(result.code, "AI_TOOL_FAILED");
            assert.deepInclude(result.params, { tool: "runAlgorithm", cause: "AI_ARG_OUT_OF_RANGE" });
            assert.include(result.message, "dampingFactor");
        });
    });

    describe("findAndStyleNodes command", () => {
        it("styles all nodes with empty selector", async () => {
            const provider = getProvider();

            provider.setResponse("make red", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "findAndStyleNodes",
                        arguments: {
                            selector: "",
                            style: { color: "#ff0000" },
                            layerName: "red-nodes",
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("make red");

            assertCommandRan(result);
        });

        it("styles nodes matching selector", async () => {
            const provider = getProvider();

            // Use a selector that matches the E2E data structure
            provider.setResponse("highlight servers", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "findAndStyleNodes",
                        arguments: {
                            selector: "type == 'server'",
                            style: { color: "#0000ff", glowColor: "#0000ff", glowStrength: 1 },
                            layerName: "server-highlight",
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("highlight servers in blue");

            assertCommandRan(result);
        });

        it("applies size style to nodes", async () => {
            const provider = getProvider();

            provider.setResponse("bigger", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "findAndStyleNodes",
                        arguments: {
                            selector: "",
                            style: { size: 2 },
                            layerName: "big-nodes",
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("make nodes bigger");

            assertCommandRan(result);
        });

        it("handles non-matching selector gracefully", async () => {
            const provider = getProvider();

            provider.setResponse("no match", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "findAndStyleNodes",
                        arguments: {
                            selector: "data.type == 'nonexistent'",
                            style: { color: "#ff0000" },
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("no match");

            assertCommandRan(result);
        });
    });

    describe("findAndStyleEdges command", () => {
        it("styles all edges with empty selector", async () => {
            const provider = getProvider();

            provider.setResponse("green edges", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "findAndStyleEdges",
                        arguments: {
                            selector: "",
                            style: { color: "#00ff00" },
                            layerName: "green-edges",
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("green edges");

            assertCommandRan(result);
        });

        it("applies width style to edges", async () => {
            const provider = getProvider();

            provider.setResponse("thick edges", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "findAndStyleEdges",
                        arguments: {
                            selector: "",
                            style: { width: 3 },
                            layerName: "thick-edges",
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("thick edges");

            assertCommandRan(result);
        });
    });

    describe("clearStyles command", () => {
        it("clears specific style layer by name", async () => {
            const provider = getProvider();

            // First add a style
            provider.setResponse("add red", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "findAndStyleNodes",
                        arguments: {
                            selector: "",
                            style: { color: "#ff0000" },
                            layerName: "red-nodes",
                        },
                    },
                ],
            });
            const addResult = await graph.aiCommand("add red");
            assertCommandRan(addResult);

            // Now clear it
            provider.setResponse("clear red", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "clearStyles",
                        arguments: {
                            layerName: "red-nodes",
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("clear red styling");

            assertCommandRan(result);
        });

        it("clears all AI-added styles", async () => {
            const provider = getProvider();

            // Add a style
            provider.setResponse("add red", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "findAndStyleNodes",
                        arguments: {
                            selector: "",
                            style: { color: "#ff0000" },
                            layerName: "ai-red-nodes",
                        },
                    },
                ],
            });
            const addResult = await graph.aiCommand("add red");
            assertCommandRan(addResult);

            // Clear all
            provider.setResponse("clear all", {
                text: "",
                toolCalls: [{ id: "1", name: "clearStyles", arguments: {} }],
            });

            const result = await graph.aiCommand("clear all styling");

            assertCommandRan(result);
        });
    });

    describe("setCameraPosition command", () => {
        it("applies topView preset", async () => {
            const provider = getProvider();

            provider.setResponse("top view", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "setCameraPosition",
                        arguments: {
                            preset: "topView",
                            animate: false,
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("top view");

            assertCommandRan(result);
        });

        it("applies sideView preset", async () => {
            const provider = getProvider();

            provider.setResponse("side view", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "setCameraPosition",
                        arguments: {
                            preset: "sideView",
                            animate: false,
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("side view");

            assertCommandRan(result);
        });

        it("applies frontView preset", async () => {
            const provider = getProvider();

            provider.setResponse("front view", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "setCameraPosition",
                        arguments: {
                            preset: "frontView",
                            animate: false,
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("front view");

            assertCommandRan(result);
        });

        it("applies isometric preset", async () => {
            const provider = getProvider();

            provider.setResponse("isometric", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "setCameraPosition",
                        arguments: {
                            preset: "isometric",
                            animate: false,
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("isometric view");

            assertCommandRan(result);
        });

        it("applies fitToGraph preset", async () => {
            const provider = getProvider();

            provider.setResponse("fit", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "setCameraPosition",
                        arguments: {
                            preset: "fitToGraph",
                            animate: false,
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("fit all in view");

            assertCommandRan(result);
        });

        it("sets camera to custom position", async () => {
            const provider = getProvider();

            provider.setResponse("custom pos", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "setCameraPosition",
                        arguments: {
                            position: { x: 10, y: 20, z: 30 },
                            target: { x: 0, y: 0, z: 0 },
                            animate: false,
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("custom pos");

            assertCommandRan(result);
        });

        it("handles animation option", async () => {
            const provider = getProvider();

            provider.setResponse("animated", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "setCameraPosition",
                        arguments: {
                            preset: "topView",
                            animate: true,
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("animated");

            assertCommandRan(result);
        });

        it("handles invalid preset gracefully", async () => {
            const provider = getProvider();

            provider.setResponse("bad camera preset", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "setCameraPosition",
                        arguments: {
                            preset: "invalidPreset123",
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("bad camera preset");

            assert.strictEqual(result.success, false);
            assert.strictEqual(result.code, "AI_TOOL_FAILED");
            assert.deepInclude(result.params, { tool: "setCameraPosition", cause: "AI_UNKNOWN_ENTRY" });
        });

        it("handles missing parameters gracefully", async () => {
            const provider = getProvider();

            provider.setResponse("move camera", {
                text: "",
                toolCalls: [{ id: "1", name: "setCameraPosition", arguments: {} }],
            });

            const result = await graph.aiCommand("move camera");

            // Neither a preset nor a position: refused, nothing moved
            assert.strictEqual(result.success, false);
            assert.strictEqual(result.code, "AI_TOOL_FAILED");
            assert.deepInclude(result.params, { tool: "setCameraPosition", cause: "AI_ARG_INVALID" });
        });
    });

    describe("zoomToNodes command", () => {
        it("zooms to fit all nodes", async () => {
            const provider = getProvider();

            provider.setResponse("zoom to fit all", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "zoomToNodes",
                        arguments: {
                            selector: "",
                            animate: false,
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("zoom to fit all");

            assertCommandRan(result);
            assert.strictEqual(result.affectedNodes?.length, graph.getNodeCount());
        });

        it("zooms to nodes matching selector", async () => {
            const provider = getProvider();

            // The same selector findNodes and the style commands take: fields under data.
            provider.setResponse("zoom to servers", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "zoomToNodes",
                        arguments: {
                            selector: "data.type == 'server'",
                            animate: false,
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("zoom to servers");

            assertCommandRan(result);
            // We have 2 server nodes (A and C)
            assert.deepStrictEqual([...(result.affectedNodes ?? [])].sort(), ["A", "C"]);
        });

        it("handles animation option", async () => {
            const provider = getProvider();

            provider.setResponse("smoothly zoom", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "zoomToNodes",
                        arguments: {
                            selector: "",
                            animate: true,
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("smoothly zoom to fit");

            assertCommandRan(result);
            assert.deepStrictEqual(result.data, { nodeCount: graph.getNodeCount(), animated: true });
        });

        it("handles non-matching selector gracefully", async () => {
            const provider = getProvider();

            provider.setResponse("zoom to nonexistent", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "zoomToNodes",
                        arguments: {
                            selector: "data.type == 'nonexistent'",
                        },
                    },
                ],
            });

            const result = await graph.aiCommand("zoom to nonexistent");

            // Succeeds, moves nothing, and says nothing matched
            assertCommandRan(result);
            assert.isEmpty(result.affectedNodes ?? []);
        });
    });

    describe("style and camera commands in sequence", () => {
        it("styles nodes then changes camera view", async () => {
            const provider = getProvider();

            // Style nodes
            provider.setResponse("style", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "findAndStyleNodes",
                        arguments: {
                            selector: "",
                            style: { color: "#ff0000" },
                            layerName: "red-nodes",
                        },
                    },
                ],
            });
            const styleResult = await graph.aiCommand("style");
            assertCommandRan(styleResult);

            // Change camera
            provider.setResponse("camera", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "setCameraPosition",
                        arguments: {
                            preset: "topView",
                            animate: false,
                        },
                    },
                ],
            });
            const cameraResult = await graph.aiCommand("camera");
            assertCommandRan(cameraResult);

            // Both commands should succeed - style persistence depends on implementation
        });

        it("zooms to styled nodes", async () => {
            const provider = getProvider();

            // Style nodes (using empty selector for all nodes)
            provider.setResponse("style servers", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "findAndStyleNodes",
                        arguments: {
                            selector: "",
                            style: { color: "#0000ff" },
                            layerName: "server-style",
                        },
                    },
                ],
            });
            await graph.aiCommand("style servers");

            // Zoom to all nodes
            provider.setResponse("zoom servers", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "zoomToNodes",
                        arguments: {
                            selector: "",
                            animate: false,
                        },
                    },
                ],
            });
            const result = await graph.aiCommand("zoom servers");

            assertCommandRan(result);
        });

        it("clears styles then reapplies new ones", async () => {
            const provider = getProvider();

            // Add red style
            provider.setResponse("red", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "findAndStyleNodes",
                        arguments: {
                            selector: "",
                            style: { color: "#ff0000" },
                            layerName: "ai-color",
                        },
                    },
                ],
            });
            const redResult = await graph.aiCommand("red");
            assertCommandRan(redResult);

            // Clear all
            provider.setResponse("clear", {
                text: "",
                toolCalls: [{ id: "1", name: "clearStyles", arguments: {} }],
            });
            const clearResult = await graph.aiCommand("clear");
            assertCommandRan(clearResult);

            // Add blue style
            provider.setResponse("blue", {
                text: "",
                toolCalls: [
                    {
                        id: "1",
                        name: "findAndStyleNodes",
                        arguments: {
                            selector: "",
                            style: { color: "#0000ff" },
                            layerName: "ai-blue",
                        },
                    },
                ],
            });
            const result = await graph.aiCommand("blue");

            assertCommandRan(result);
        });
    });
});
