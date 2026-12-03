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

    it("prepares again once the data moves, and not when only the selection does", async () => {
        const session = await people(1000);
        await idle();
        const builds = findCounters.indexBuilds;

        await session.selection.apply({ nodes: ["n1"] }, "replace", { cause: "user" });
        await idle();
        assert.strictEqual(findCounters.indexBuilds - builds, 0, "a selection moves no data");

        await session.data.addNodes([{ id: "late", name: "Late Comer", dept: "Legal", year: 2020 }]);
        await idle();
        assert.strictEqual(findCounters.indexBuilds - builds, 1, "built once for the new data");
        const found = session.find("late comer");
        assert.strictEqual(findCounters.indexBuilds - builds, 1, "and read by the next find");
        assert.deepEqual(
            found.records.map((hit) => hit.id),
            ["late"],
        );
    });
});
