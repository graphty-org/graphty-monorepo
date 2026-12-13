/**
 * @file The data manager bound to a real session, under each way it can store its rows (an object per
 * node and edge, edges stored with no `Edge`, and rows drawn under renderPath "batched"): merges,
 * replacing loads and removals undone and redone draw the same graph whichever way it stores them,
 * and its strict-state check names every way the drawn maps and a slice disagree. The binding is
 * test/helpers/session-bound-data-manager.ts.
 */

import { assert, describe, it } from "vitest";

import { DataManager } from "../../src/managers/DataManager";
import { EventManager } from "../../src/managers/EventManager";
import type { GraphSlice } from "../../src/session/project/state";
import { Styles } from "../../src/Styles";
import {
    type BoundDataManager,
    type BoundDataManagerOptions,
    drawnEdges,
    drawnNodes,
    sessionBoundDataManager,
} from "../helpers/session-bound-data-manager";

/** Each way the manager can store its rows. */
const STORAGE: [string, BoundDataManagerOptions][] = [
    ["an object per node and edge", {}],
    ["edges stored with no Edge", { unbuiltEdges: true }],
    ["rows drawn batched, edges stored with no Edge", { batched: true, unbuiltEdges: true }],
    ["rows drawn batched", { batched: true }],
];

/**
 * A bound manager holding the triangle a > b > c > a.
 * @param options - How it stores its rows.
 * @returns The harness.
 */
async function triangle(options: BoundDataManagerOptions): Promise<BoundDataManager> {
    const h = sessionBoundDataManager(options);
    await h.session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
    await h.session.data.addEdges([
        { src: "a", dst: "b" },
        { src: "b", dst: "c" },
        { src: "c", dst: "a" },
    ]);
    return h;
}

/**
 * A slice holding the given node and edge ids, each with an empty record.
 * @param nodes - The node ids.
 * @param edges - The edge ids.
 * @returns The slice.
 */
function sliceOf(nodes: (string | number)[], edges: string[]): GraphSlice {
    return {
        nodes: new Map(nodes.map((id) => [id, {}])),
        edges: new Map(edges.map((id) => [id, {}])),
    } as unknown as GraphSlice;
}

describe.each(STORAGE)("a graph whose rows are stored as %s", (_name, options) => {
    it("draws a merge, its undo and its redo, counting the edges before any is read", async () => {
        const h = await triangle(options);

        await h.session.data.mergeNodes(["a", "b"]);
        assert.strictEqual(h.dataManager.nodes.size, 2);
        assert.strictEqual(h.dataManager.edges.size, 3, "the merged node's edges move onto the kept one");

        await h.session.undo();
        assert.strictEqual(h.dataManager.nodes.size, 3);
        assert.strictEqual(h.dataManager.edges.size, 3);

        await h.session.redo();
        assert.deepStrictEqual(drawnNodes(h.dataManager), ["a", "c"]);
        assert.deepStrictEqual(drawnEdges(h.dataManager), ["a>a", "a>c", "c>a"]);
    });

    it("draws a merge of three nodes into the last one, undone after its edges were read", async () => {
        const h = await triangle(options);

        await h.session.data.mergeNodes(["a", "b", "c"], { into: "c" });
        assert.deepStrictEqual(drawnNodes(h.dataManager), ["c"]);
        assert.deepStrictEqual(drawnEdges(h.dataManager), ["c>c", "c>c", "c>c"]);

        await h.session.undo();
        assert.deepStrictEqual(drawnNodes(h.dataManager), ["a", "b", "c"]);
        assert.deepStrictEqual(drawnEdges(h.dataManager), ["a>b", "b>c", "c>a"]);
    });

    it("puts a replaced graph back on its own rows when the replacing load is undone", async () => {
        const h = await triangle(options);
        await h.dataManager.addDataFromSource(
            "json",
            {
                data: JSON.stringify({
                    nodes: [{ id: "x" }, { id: "c" }, { id: "a" }],
                    edges: [{ source: "x", target: "a" }],
                }),
            },
            { replace: true },
        );
        assert.deepStrictEqual(drawnNodes(h.dataManager), ["a", "c", "x"]);
        assert.strictEqual(h.dataManager.edges.size, 1);

        await h.session.undo();
        assert.deepStrictEqual(drawnNodes(h.dataManager), ["a", "b", "c"]);
        assert.strictEqual(h.dataManager.edges.size, 3);
        for (const id of ["a", "b", "c"]) {
            const node = h.dataManager.nodes.get(id);
            assert.strictEqual(h.dataManager.nodeIdAtRow(node?.index ?? -1), id, `${id} sits on its own row`);
        }

        assert.deepStrictEqual(drawnEdges(h.dataManager), ["a>b", "b>c", "c>a"]);
    });

    it("finds each node on its row after a removal renumbers them, and none past the end", async () => {
        const h = await triangle(options);
        await h.session.data.removeNodes(["a"]);

        h.dataManager.getSnapshot();
        for (const id of ["b", "c"]) {
            const node = h.dataManager.nodes.get(id);
            assert.strictEqual(h.dataManager.nodeIdAtRow(node?.index ?? -1), id, `${id} sits on its own row`);
            assert.strictEqual(h.dataManager.nodesByIndex[node?.index ?? -1], node);
        }

        assert.isUndefined(h.dataManager.nodeAtRow(3));
        assert.isUndefined(h.dataManager.nodeIdAtRow(-1));
    });
});

describe("the strict-state check of a bound manager", () => {
    it("finds nothing wrong when the slice holds what is drawn", async () => {
        const h = await triangle({ unbuiltEdges: true });
        const edges = [...h.dataManager.edges.keys()];

        assert.deepStrictEqual(h.dataManager.sliceProblems(sliceOf(["a", "b", "c"], edges)), []);
    });

    it("names each node and edge drawn but missing from the slice, and each in it but not drawn", async () => {
        const h = await triangle({ unbuiltEdges: true });
        const [first, ...rest] = h.dataManager.edges.keys();

        const problems = h.dataManager.sliceProblems(sliceOf(["a", "b", "z"], [...rest, "999"]));
        assert.sameMembers(problems, [
            'node "c" is drawn but not in the slice',
            'node "z" is in the slice but not drawn',
            `edge ${JSON.stringify(first)} is drawn but not in the slice`,
            'edge "999" is in the slice but neither drawn nor waiting',
        ]);
    });
});

describe("a data manager bound to no session", () => {
    it("refuses a node before it has a graph context to draw it in", () => {
        const manager = new DataManager(new EventManager(), Styles.default());
        assert.throws(() => {
            manager.addNodes([{ id: "a" }]);
        }, /GraphContext not set/);
        assert.strictEqual(manager.nodes.size, 0);
        manager.dispose();
    });

    it("replaces its nodes, keeping the ones the new set names", () => {
        const { dataManager } = sessionBoundDataManager({ unbound: true });
        dataManager.addNodes([{ id: "a" }, { id: "b" }]);

        dataManager.setNodes([{ id: "b" }, { id: "c" }]);
        assert.deepStrictEqual(drawnNodes(dataManager), ["b", "c"]);
    });

    it("replaces its edges", () => {
        const { dataManager } = sessionBoundDataManager({ unbound: true });
        dataManager.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
        dataManager.addEdges([{ src: "a", dst: "b" }]);

        dataManager.setEdges([
            { src: "b", dst: "c" },
            { src: "c", dst: "b" },
        ]);
        assert.deepStrictEqual(drawnEdges(dataManager), ["b>c", "c>b"]);
        assert.deepStrictEqual(
            dataManager.getEdgesBetween("b", "c").map((edge) => `${String(edge.srcId)}>${String(edge.dstId)}`),
            ["b>c"],
            "the pair is ordered",
        );
        assert.deepStrictEqual(dataManager.getEdgesBetween("b", "missing"), []);
    });

    it("loads a file from a data source", async () => {
        const { dataManager } = sessionBoundDataManager({ unbound: true });
        await dataManager.addDataFromSource("json", {
            data: JSON.stringify({ nodes: [{ id: "p" }, { id: "q" }], edges: [{ source: "p", target: "q" }] }),
        });

        assert.deepStrictEqual(drawnNodes(dataManager), ["p", "q"]);
        assert.deepStrictEqual(drawnEdges(dataManager), ["p>q"]);
    });
});

describe("the edges between nodes, read from a bound manager", () => {
    it("finds none for an id that is not a node or cannot be one", async () => {
        const h = await triangle({});

        assert.deepStrictEqual(h.dataManager.getEdgesBetween("a", "missing"), []);
        assert.deepStrictEqual(h.dataManager.getEdgesBetween("missing", "a"), []);
        assert.deepStrictEqual(
            h.dataManager.getEdgesBetween("a", "c"),
            [],
            "the pair is ordered: c > a runs the other way",
        );
        assert.deepStrictEqual(h.dataManager.getEdgesBetween(Number.NaN, "a"), []);
        assert.strictEqual(h.dataManager.getEdgesBetween("a", "b").length, 1);
    });

    it("answers each pair once, with no edges for a pair naming a missing node", async () => {
        const h = await triangle({});

        const pairs = h.dataManager.builtEdgesOfPairs(
            [
                ["a", "b"],
                ["b", "a"],
                ["a", "missing"],
                ["missing", "a"],
                [Number.NaN, "a"],
                ["a", Number.NaN],
            ],
            true,
        );
        assert.isNotNull(pairs);
        assert.deepStrictEqual(
            pairs?.map(({ a, b, edges }) => [a, b, edges.length]),
            [
                ["a", "b", 1],
                ["a", "missing", 0],
                [Number.NaN, "a", 0],
            ],
        );
    });

    it("answers no pairs while a change waits to be frozen, unless it may freeze it now", () => {
        const { dataManager } = sessionBoundDataManager({ unbound: true });
        dataManager.addNodes([{ id: "a" }, { id: "b" }]);
        dataManager.getSnapshot();
        dataManager.addEdges([{ src: "a", dst: "b" }]);
        assert.isTrue(dataManager.snapshotStale);

        assert.isNull(dataManager.builtEdgesOfPairs([["a", "b"]], false));
        assert.strictEqual(dataManager.builtEdgesOfPairs([["a", "b"]], true)?.[0]?.edges.length, 1);
    });
});

describe("an edge waiting for its ends", () => {
    it("keeps waiting while another node arrives, and is drawn once both ends are there", () => {
        const { dataManager } = sessionBoundDataManager({ unbound: true });
        dataManager.addNodes([{ id: "a" }]);
        dataManager.addEdges([{ src: "a", dst: "z" }]);
        assert.strictEqual(dataManager.edges.size, 0, "the edge to z waits");
        const a = dataManager.nodes.get("a");
        assert.deepStrictEqual(
            a === undefined ? null : dataManager.incidentEdgeIds(a),
            [],
            "a waiting edge is not a's yet",
        );

        dataManager.addNodes([{ id: "y" }]);
        assert.strictEqual(dataManager.edges.size, 0, "still waiting for z");

        dataManager.addNodes([{ id: "z" }]);
        assert.deepStrictEqual(drawnEdges(dataManager), ["a>z"]);
    });

    it("draws two waiting edges of one pair together, leaving another pair's waiting", () => {
        const { dataManager } = sessionBoundDataManager({ unbound: true });
        dataManager.addNodes([{ id: "a" }]);
        dataManager.addEdges([
            { src: "a", dst: "z" },
            { src: "a", dst: "z" },
            { src: "a", dst: "w" },
        ]);

        dataManager.addNodes([{ id: "z" }]);
        assert.deepStrictEqual(drawnEdges(dataManager), ["a>z", "a>z"]);

        dataManager.addNodes([{ id: "w" }]);
        assert.deepStrictEqual(drawnEdges(dataManager), ["a>w", "a>z", "a>z"]);
    });
});
