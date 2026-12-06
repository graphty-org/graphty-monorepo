/**
 * @file What a find and a type preview read once per data revision is built while the page is idle
 * after the data moves, so the first Find keystroke and the first Data panel open after a load read
 * no node (#10801: at 100k nodes they were 239 ms and 303 ms, most of it this one-time work).
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../session";
import { previewCounters } from "../../src/session/data";
import { whenIdle } from "../../src/session/nextTask";
import { findCounters } from "../../src/session/query";

/**
 * A loaded graph of people in a ring, with a name, a department and a year each.
 * @param count - How many nodes.
 * @returns The session, loaded.
 */
async function people(count: number): Promise<GraphSession> {
    const session = createGraphSession({ workingGraph: false });
    const depts = ["Finance", "Legal", "Library", "Research"];
    await session.data.addNodes(
        Array.from({ length: count }, (_, at) => ({
            id: `n${String(at)}`,
            name: `Person ${String(at)}`,
            dept: depts[at % depts.length],
            year: 2000 + (at % 20),
        })),
    );
    await session.data.addEdges(
        Array.from({ length: count }, (_, at) => ({
            source: `n${String(at)}`,
            target: `n${String((at + 1) % count)}`,
        })),
    );
    await session.config.set({ data: { knownFields: { nodeLabelPath: "name" } } });
    return session;
}

/**
 * Settle once the idle work asked for so far has run: idle work runs in the order it was asked for.
 * @returns Settles after it.
 */
function idle(): Promise<void> {
    return new Promise<void>((done) => {
        whenIdle(done);
    });
}

describe("reads prepared while idle (#10801)", () => {
    for (const count of [1000, 4000]) {
        it(`a first find and a first type preview after a load walk no node, at ${String(count)} nodes`, async () => {
            const session = await people(count);
            await idle();

            const builds = findCounters.indexBuilds;
            const found = session.find("person 1", { edgeNameJoiner: " -- " });
            assert.strictEqual(findCounters.indexBuilds - builds, 0, "the find index was built while idle");
            assert.isAbove(found.total, 0);

            const reads = previewCounters.recordReads;
            const preview = session.data.previewType({ kind: "node", name: "dept" }, "number");
            assert.strictEqual(previewCounters.recordReads - reads, 0, "the records were read while idle");
            assert.strictEqual(preview.fails, count);
        });
    }

    it("prepares again once the data moves while Find is in use, and not when only the selection does", async () => {
        const session = await people(1000);
        await idle();
        const builds = findCounters.indexBuilds;

        await session.selection.apply({ nodes: ["n1"] }, "replace", { cause: "user" });
        await idle();
        assert.strictEqual(findCounters.indexBuilds - builds, 0, "a selection moves no data");

        // An edit nobody finds after costs no index over every element.
        await session.data.addNodes([{ id: "early", name: "Early Bird", dept: "Legal", year: 2020 }]);
        await idle();
        assert.strictEqual(findCounters.indexBuilds - builds, 0, "no find since the last prepare");

        session.find("early bird");
        assert.strictEqual(findCounters.indexBuilds - builds, 1, "the find builds the index it reads");

        await session.data.addNodes([{ id: "late", name: "Late Comer", dept: "Legal", year: 2020 }]);
        await idle();
        assert.strictEqual(findCounters.indexBuilds - builds, 2, "built once for the new data, Find being in use");
        const found = session.find("late comer");
        assert.strictEqual(findCounters.indexBuilds - builds, 2, "and read by the next find");
        assert.deepEqual(
            found.records.map((hit) => hit.id),
            ["late"],
        );
    });

    it("reads the records again once the data moves while previews are in use, and not otherwise", async () => {
        const session = await people(1000);
        await idle();
        const reads = previewCounters.recordReads;

        await session.data.addNodes([{ id: "early", name: "Early Bird", dept: "Legal", year: 2020 }]);
        await idle();
        assert.strictEqual(previewCounters.recordReads - reads, 0, "no preview since the last prepare");

        session.data.previewType({ kind: "node", name: "dept" }, "number");
        const read = previewCounters.recordReads;
        assert.isAbove(read, reads, "the preview reads the records it needs");

        await session.data.addNodes([{ id: "late", name: "Late Comer", dept: "Legal", year: 2020 }]);
        await idle();
        assert.isAbove(previewCounters.recordReads, read, "read again for the new data, previews being in use");
        const prepared = previewCounters.recordReads;
        session.data.previewType({ kind: "node", name: "dept" }, "number");
        assert.strictEqual(previewCounters.recordReads, prepared, "and the next preview reads none");
    });
});
