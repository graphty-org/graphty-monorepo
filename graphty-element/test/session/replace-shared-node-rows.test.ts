/**
 * @file Replacing or refreshing a load beside a separate edge table: a node the newer copy drops goes
 * with its links when the edge table left unmatched ends out, as it only named the node by its ends
 * (issues #11691, #11968), and stays when the edge table adds unmatched ends, as it would make the
 * node. The same holds for a file read through a mapping draft or without one, and for a network load.
 */

import { afterEach, assert, describe, it } from "vitest";

import { createGraphSession, defineSource, type GraphSession, registerSource } from "../../session";

/** The node ids each query of the network source answers with, each linked to the next. */
const PEOPLE: Readonly<Record<string, readonly string[]>> = { first: ["a", "b", "c"], second: ["b", "c", "d"] };

/** What a query-less read of the network source answers with, changed between reads by a test. */
let live: readonly string[] = PEOPLE.first;

registerSource(
    defineSource({
        id: "replace-shared-people",
        descriptor: { plainName: "People", params: [{ name: "query", plainName: "Query", type: "query" }] },
        records: (params: Record<string, unknown>) => {
            const ids = typeof params.query === "string" ? (PEOPLE[params.query] ?? []) : live;
            return Promise.resolve({
                nodes: ids.map((id) => ({ id })),
                edges: ids.slice(1).map((id, at) => ({ source: ids[at], target: id })),
            });
        },
    }),
);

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

describe("replaceSource beside an edge table imported without a mapping draft", () => {
    /**
     * A session holding a node table and then a separate edge table, each imported directly.
     * @param unmatched - what the edge table does with an end no node row names, or the default
     * @returns the session and the node table's key
     */
    async function imported(unmatched?: "leave-out"): Promise<{ session: GraphSession; key: string }> {
        const session = createGraphSession();
        await session.data.import(
            { config: { file: new File([nodesCsv(["A", "B", "C"])], "n.csv") } },
            { mapping: { rowsAre: "nodes", key: "id" }, mode: "merge" },
        );
        await session.data.import(
            { config: { file: new File(["from,to\nA,B\nB,C\nA,Z\n"], "e.csv") } },
            { mapping: { rowsAre: "edges", source: "from", target: "to" }, mode: "merge", unmatched },
        );
        const key = session.data.sources()[0]?.key;
        assert.isDefined(key);
        return { session, key };
    }

    it("keeps the nodes it makes by default, as the import adds unmatched ends", async () => {
        const { session, key } = await imported();
        assert.deepStrictEqual(nodeIds(session), ["A", "B", "C", "Z"], "the import made Z");

        await replaceNodes(session, key, ["A", "B"]);

        assert.deepStrictEqual(nodeIds(session), ["A", "B", "C", "Z"], "a fresh read of the edge table makes C");
        assert.strictEqual(session.data.edges({ scope: "graph" }).length, 3);
    });

    it("removes the nodes it only linked when it left unmatched ends out", async () => {
        const { session, key } = await imported("leave-out");

        await replaceNodes(session, key, ["A", "B"]);

        assert.deepStrictEqual(nodeIds(session), ["A", "B"], "C is in no node row any more");
        assert.strictEqual(session.data.edges({ scope: "graph" }).length, 1, "B-C goes with C");
    });
});

/**
 * A session holding the network source's first answer and then an edge table linking a to c.
 * @param unmatched - what the edge table does with an end no node row names
 * @returns the session
 */
async function networkAndEdgeTable(unmatched: "add" | "leave-out"): Promise<GraphSession> {
    const session = createGraphSession();
    await session.data.import({ source: "replace-shared-people", config: {} });
    await session.data.import(
        { config: { file: new File(["from,to\na,c\n"], "e.csv") } },
        { mapping: { rowsAre: "edges", source: "from", target: "to" }, unmatched, mode: "merge" },
    );
    return session;
}

const edgePairs = (session: GraphSession): string[] =>
    session.data
        .edges({ scope: "graph" })
        .map((edge) => `${String(edge.source)}-${String(edge.target)}`)
        .sort();

describe("a network load beside an edge table that only linked its nodes", () => {
    afterEach(() => {
        live = PEOPLE.first;
    });

    for (const how of ["replaceSource", "refresh"] as const) {
        /**
         * Read the network load's second answer through one path.
         * @param session - the session
         */
        const readAgain = async (session: GraphSession): Promise<void> => {
            if (how === "replaceSource") {
                const key = session.data.sources()[0]?.key;
                assert.isDefined(key);
                await session.data.replaceSource(key, { source: "replace-shared-people", config: { query: "second" } });
            } else {
                live = PEOPLE.second;
                await session.data.refresh(session.data.loads()[0]?.key ?? "");
            }
        };

        it(`${how} removes a node the edge table only named when it left unmatched ends out`, async () => {
            const session = await networkAndEdgeTable("leave-out");

            await readAgain(session);

            assert.deepStrictEqual(nodeIds(session), ["b", "c", "d"], "a is in no row any more");
            assert.deepStrictEqual(edgePairs(session), ["b-c", "c-d"], "a-c goes with a");
        });

        it(`${how} keeps a node the edge table makes when it adds unmatched ends`, async () => {
            const session = await networkAndEdgeTable("add");

            await readAgain(session);

            assert.deepStrictEqual(nodeIds(session), ["a", "b", "c", "d"], "a fresh read of the edge table makes a");
            assert.deepStrictEqual(edgePairs(session), ["a-c", "b-c", "c-d"]);
        });
    }
});
