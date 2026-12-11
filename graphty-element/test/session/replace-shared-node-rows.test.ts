/**
 * @file Replacing a node table beside a separate edge table: a node the newer node table drops goes
 * with its links when the edge table left unmatched ends out, as it only named the node by its ends
 * (issue #11691), and stays when the edge table adds unmatched ends, as it would make the node.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../session";

const nodesCsv = (ids: string[]): string => ["id,name", ...ids.map((id) => `${id},name ${id}`)].join("\n");

/**
 * A session holding a node table and then a separate edge table, each from its own mapping draft.
 * @param ids - the node table's ids
 * @param edges - the edge table, `from,to`
 * @param unmatched - what the loads do with an edge end no node row names
 * @returns the session and the node table's key
 */
async function nodeAndEdgeTables(
    ids: string[],
    edges: string,
    unmatched: "add" | "leave-out",
): Promise<{ session: GraphSession; key: string }> {
    const session = createGraphSession();
    const nodeDraft = await session.data.prepare({ config: { file: new File([nodesCsv(ids)], "n.csv") } });
    await nodeDraft.load({ mapping: { rowsAre: "nodes", key: "id" }, unmatched, mode: "merge" });
    const edgeDraft = await session.data.prepare({ config: { file: new File([edges], "e.csv") } });
    await edgeDraft.load({ mapping: { rowsAre: "edges", source: "from", target: "to" }, unmatched, mode: "merge" });
    const key = session.data.sources()[0]?.key;
    assert.isDefined(key);
    return { session, key };
}

/**
 * Replace the node table with a copy holding other ids.
 * @param session - the session
 * @param key - the node table's key
 * @param ids - the copy's ids
 */
async function replaceNodes(session: GraphSession, key: string, ids: string[]): Promise<void> {
    await session.data.replaceSource(
        key,
        { config: { file: new File([nodesCsv(ids)], "n2.csv") }, name: "n2.csv" },
        { mapping: { rowsAre: "nodes", key: "id" } },
    );
}

const nodeIds = (session: GraphSession): string[] =>
    session.data
        .nodes({ scope: "graph" })
        .map((node) => String(node.id))
        .sort();

describe("replaceSource beside an edge table that only linked nodes", () => {
    it("removes the nodes the newer node table drops", async () => {
        const { session, key } = await nodeAndEdgeTables(
            ["A", "B", "C", "D"],
            "from,to\nA,B\nB,C\nC,D\nA,D\nA,Z\n",
            "leave-out",
        );
        assert.strictEqual(session.data.nodes({ scope: "graph" }).length, 4, "the edge table made no node");
        assert.strictEqual(session.data.edges({ scope: "graph" }).length, 4, "A-Z is left out");

        await replaceNodes(session, key, ["A", "B", "E"]);

        assert.deepStrictEqual(nodeIds(session), ["A", "B", "E"], "C and D are in no node row any more");
        assert.deepStrictEqual(
            session.data.edges({ scope: "graph" }).map((edge) => [String(edge.source), String(edge.target)]),
            [["A", "B"]],
            "the links to C and D go with them",
        );
    });

    it("keeps a node an edge table read with unmatched ends added still makes", async () => {
        const { session, key } = await nodeAndEdgeTables(["A", "B", "C"], "from,to\nA,B\nB,C\n", "add");

        await replaceNodes(session, key, ["A", "B"]);

        assert.deepStrictEqual(nodeIds(session), ["A", "B", "C"], "a fresh read of the edge table makes C");
        assert.strictEqual(session.data.edges({ scope: "graph" }).length, 2);
    });
});
