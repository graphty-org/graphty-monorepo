/**
 * @file Opening the graphty app's Views place and its Export dialog reads only these session calls, and
 * they must do the same work at any graph size (#10801: at 100k nodes the Views place took 465 ms
 * and the Export dialog 362 ms, because each camera card and the export's scope list walked the graph).
 * The work is counted with the element's work counters at 1,000 and 4,000 nodes: the Views place does none, and
 * the Export dialog's first open counts each scope with a fixed number of edge passes, kept for the next open.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../session";
import { previewCounters } from "../../src/session/data";
import { digestCounters } from "../../src/session/project/digest";
import { findCounters } from "../../src/session/query";
import { resolveCounters } from "../../src/session/sets/resolve";
import { signatureCounters } from "../../src/session/sets/signature";
import { agreementCounters, countCounters } from "../../src/session/styles/explain";
import { workingViewCounters } from "../../src/session/working/view";

/**
 * A loaded ring of `count` people, with a saved camera and a kept set.
 * @param count - How many nodes.
 * @returns The session.
 */
async function ring(count: number): Promise<GraphSession> {
    const session = createGraphSession({ workingGraph: false });
    await session.data.addNodes(
        Array.from({ length: count }, (_, at) => ({ id: `n${String(at)}`, dept: at % 2 === 0 ? "Legal" : "Finance" })),
    );
    await session.data.addEdges(
        Array.from({ length: count }, (_, at) => ({
            source: `n${String(at)}`,
            target: `n${String((at + 1) % count)}`,
        })),
    );
    await session.selection.apply({ nodes: ["n1", "n2"] });
    await session.views.save([{ name: "Overview", camera: { zoom: 2 } }]);
    return session;
}

/**
 * Every counted unit of whole-graph work so far, summed.
 * @returns The total.
 */
function work(): number {
    const groups: readonly Readonly<Record<string, number>>[] = [
        resolveCounters,
        previewCounters,
        findCounters,
        digestCounters,
        signatureCounters,
        workingViewCounters,
        countCounters,
        agreementCounters,
    ];
    return groups.reduce((sum, group) => sum + Object.values(group).reduce((a, b) => a + b, 0), 0);
}

/**
 * What the Views place reads when it opens: the cameras with their saved state, the built-in cameras and the tours.
 * @param session - The session.
 * @returns How many cameras and tours it listed.
 */
function openViews(session: GraphSession): number {
    const cameras = [...session.views].map(([name]) => session.views.get(name));
    session.catalog.cameras();
    return cameras.length + [...session.tours].length;
}

/**
 * What the Export dialog's Data output reads when it opens: the totals and the count of each scope it offers.
 * @param session - The session.
 * @returns The node counts of All, Shown and Selection.
 */
async function openExport(session: GraphSession): Promise<number[]> {
    session.catalog.formats();
    session.data.sources();
    const all = session.data.statistics({ scope: "all" }).nodeCount;
    const [shown, selected] = await Promise.all([session.scope.count("visible"), session.scope.count("selection")]);
    await Promise.all(session.sets.list().map((set) => session.scope.count({ set: set.id })));
    return [all, shown.nodes, selected.nodes];
}

describe("opening the Views place and the Export dialog (#10801)", () => {
    it("the Views place does no counted work, at 1,000 and at 4,000 nodes", async () => {
        for (const count of [1000, 4000]) {
            const session = await ring(count);
            const before = work();
            assert.isAbove(openViews(session), 0);
            assert.strictEqual(work() - before, 0, `at ${String(count)} nodes`);
            session.dispose();
        }
    });

    it("the Export dialog makes as many edge passes at 4,000 nodes as at 1,000, and none when opened again", async () => {
        const passes: number[] = [];
        for (const count of [1000, 4000]) {
            const session = await ring(count);
            const before = resolveCounters.edgePasses;
            const rows = resolveCounters.edgeRowVisits;
            assert.deepEqual(await openExport(session), [count, count, 2]);
            const made = resolveCounters.edgePasses - before;
            passes.push(made);
            // Each pass reads each edge once: the first open is linear, never worse.
            assert.isAtMost(resolveCounters.edgeRowVisits - rows, made * count);

            const again = work();
            await openExport(session);
            assert.strictEqual(work() - again, 0, "a second open reads what the first one counted");
            session.dispose();
        }
        assert.strictEqual(passes[1], passes[0], `edge passes at 1,000 then 4,000 nodes: ${passes.join(", ")}`);
    });
});
