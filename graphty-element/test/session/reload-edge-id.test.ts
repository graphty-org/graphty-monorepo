/**
 * @file Reading a load again with a newly chosen edge id column (`data.reloadSource` with
 * `{ edges: { edgeId } }`): the load's edges are keyed by that column, one edge per row, and undo
 * puts back how they were keyed (#11997). A newer copy whose row keeps an edge's id but names
 * other ends moves that edge there (#12000).
 */

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../session";
import type { GraphSession } from "../../src/session/types";

/**
 * A session holding a node table and a two-row edge table with an `eid` column, read in one load
 * with no edge id column chosen.
 * @returns The session.
 */
async function loaded(): Promise<GraphSession> {
    const session = createGraphSession();
    const draft = await session.data.prepare({
        config: {
            nodeFile: new File(["id\na\nb\nc\n"], "nodes.csv"),
            edgeFile: new File(["eid,source,target,w\ne1,a,b,1\ne2,b,c,2\n"], "edges.csv"),
        },
    });
    await draft.load();
    return session;
}

/**
 * Whether a set naming the edge between a and b by the file id `e1` holds the session edge.
 * @param session - The session.
 * @param edge - The session edge id.
 * @returns True when it does.
 */
async function keyedByE1(session: GraphSession, edge: string): Promise<boolean> {
    const set = session.sets.create({
        kind: "fixed",
        reading: "listed",
        nodes: [],
        edges: [{ source: "a", target: "b", id: "e1" }],
    });
    const { sets } = await session.sets.containing({ edge });
    return sets.includes(set);
}

describe("data.reloadSource with a new edge id column", () => {
    it("keys the load's edges by the column, one edge per row (#11997)", async () => {
        const session = await loaded();
        const before = session.data.edges().map((edge) => edge.id);
        assert.lengthOf(before, 2);
        assert.isFalse(await keyedByE1(session, before[0]));

        const [{ key }] = session.data.sources();
        const report = await session.data.reloadSource(key, { mapping: { edges: { edgeId: "eid" } } });

        assert.deepEqual(
            session.data.edges().map((edge) => edge.id),
            before,
        );
        assert.deepEqual(report.edges, { added: 0, removed: 0, changed: 0 });
        assert.isTrue(await keyedByE1(session, before[0]));
        session.dispose();
    });

    it("undoes the re-key with the reload", async () => {
        const session = await loaded();
        const [first] = session.data.edges().map((edge) => edge.id);
        const [{ key }] = session.data.sources();
        await session.data.reloadSource(key, { mapping: { edges: { edgeId: "eid" } } });
        await session.undo();

        assert.lengthOf(session.data.edges(), 2);
        assert.isFalse(await keyedByE1(session, first));
        session.dispose();
    });

    it("moves a kept edge to the new ends its row names, and counts it changed (#12000)", async () => {
        const session = await loaded();
        const [{ key }] = session.data.sources();
        await session.data.reloadSource(key, { mapping: { edges: { edgeId: "eid" } } });
        const before = session.data.edges().map(({ source, target }) => `${String(source)}-${String(target)}`);

        const report = await session.data.replaceSource(key, {
            config: {
                nodeFile: new File(["id\na\nb\nc\n"], "nodes.csv"),
                edgeFile: new File(["eid,source,target,w\ne1,a,c,1\ne2,b,c,2\n"], "edges.csv"),
            },
        });

        assert.deepEqual(
            session.data.edges().map(({ source, target }) => `${String(source)}-${String(target)}`),
            ["b-c", "a-c"],
        );
        assert.deepEqual(report.edges, { added: 0, removed: 0, changed: 1 });
        const moved = session.sets.create({
            kind: "fixed",
            reading: "listed",
            nodes: [],
            edges: [{ source: "a", target: "c", id: "e1" }],
        });
        const atNewEnds = session.data.edges().find((edge) => edge.source === "a" && edge.target === "c");
        assert.isDefined(atNewEnds);
        assert.include((await session.sets.containing({ edge: atNewEnds.id })).sets, moved);

        // The set's creation, then the replacement.
        await session.undo();
        await session.undo();
        assert.deepEqual(
            session.data.edges().map(({ source, target }) => `${String(source)}-${String(target)}`),
            before,
        );
        session.dispose();
    });
});
