/**
 * W1138 Legislative Cosponsorship and Roll-Call Networks Compared Across Sessions: 20 members linked
 * by the bills they cosponsor together (at least 2 shared, the shared count read as closeness),
 * links under 3 filtered out, four measures run (Leiden with seed 1), laid out with seed 1, colored
 * by party and sized by degree. The walk replaces the 117th session's cosponsorship file with the
 * 118th's. The two-mode drawing, a linked two-mode and projection view, party mixing and small
 * multiples per session are pending.
 *
 * Differences from the plan, from the source:
 *  - the member table is read keyed by icpsr (session.data.prepare and load with that mapping,
 *    after "Open a file");
 *  - project-shared-value-edges is graphty-element's shared-value link join (shape "link"), whose
 *    edges carry the shared count as "shared": that is the weight;
 *  - a link join only links nodes the graph holds, so the 118th session's 2 new icpsr ids add no
 *    members (the member table has no row for them); the checks read that the links are now the
 *    118th session's projection, still over the 20 members, that the replace marks earlier results
 *    stale and that it keeps the members' positions, not "2 members added";
 *  - the two-mode drawing loads another pair of tables (below).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1138.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { weightMeaning } from "../prepare.mjs";
import { applyLayout, bindStyle, csvRows, fixturePath, look } from "../prepare-data.mjs";
import { runFor } from "../prepare-analysis.mjs";
import { replaceSource } from "../steps.mjs";

const MEMBERS = new Set(csvRows("w1138-members.csv").map((r) => String(r.icpsr)));

/**
 * A session's projection worked out from its file: "a|b" to the number of bills two members share,
 * for members of the member table (a link join links only the nodes the graph holds).
 * @param file the cosponsorship file
 * @returns the shared counts
 */
function sharedCounts(file) {
    const by = new Map();
    for (const { icpsr, bill } of csvRows(file))
        if (MEMBERS.has(String(icpsr))) by.set(bill, [...(by.get(bill) ?? []), String(icpsr)]);
    const out = {};
    for (const members of by.values())
        for (const a of members) for (const b of members) if (a < b) out[`${a}|${b}`] = (out[`${a}|${b}`] ?? 0) + 1;
    return out;
}

/**
 * The links at least 2 shared bills make.
 * @param file the cosponsorship file
 * @returns sorted ["a|b", count] pairs
 */
const linksOf = (file) =>
    Object.entries(sharedCounts(file))
        .filter(([, n]) => n >= 2)
        .sort();

/** Every member's position before the walk. */
const before = { positions: {} };

export default {
    id: "W1138",
    name: "Legislative Cosponsorship and Roll-Call Networks Compared Across Sessions",
    data: "fixtures/w1138-members.csv (20 members), w1138-cosponsor-117.csv (90 rows), then w1138-cosponsor-118.csv",

    async prepare(p) {
        await p.openFile("w1138-members.csv");
        await p.session(
            async (s, f) => {
                const members = new File([f.members], "w1138-members.csv", { type: "text/csv" });
                const draft = await s.data.prepare(
                    { config: { file: members }, name: "w1138-members.csv" },
                    { guess: "values" },
                );
                await draft.load({ mapping: { rowsAre: "nodes", key: "icpsr" }, mode: "replace" });
                const bills = new File([f.bills], "w1138-cosponsor-117.csv", { type: "text/csv" });
                const join = await s.data.prepare(
                    { config: { file: bills }, name: "w1138-cosponsor-117.csv" },
                    { onto: "graph" },
                );
                await join.load({
                    join: {
                        keys: [{ file: "icpsr", graph: "id" }],
                        shape: "link",
                        link: { columns: ["bill"], minShared: 2 },
                    },
                });
            },
            {
                members: readFileSync(fixturePath("w1138-members.csv"), "utf8"),
                bills: readFileSync(fixturePath("w1138-cosponsor-117.csv"), "utf8"),
            },
        );
        // the projection: members sharing at least 2 bills, the shared count on each link
        const links = await p.session((s) =>
            s.data.edges().map((e) => [[String(e.source), String(e.target)].sort().join("|"), e.shared]),
        );
        assert.deepEqual(
            links.sort(),
            linksOf("w1138-cosponsor-117.csv"),
            "the projection links members sharing 2 or more bills",
        );
        await weightMeaning(p, "strength");
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Weight >= 3",
                rule: { kind: "range", attribute: "data.shared", min: 3 },
            }),
        );
        await runFor(p, "clustering-coefficient", "Clustering coefficient");
        const degree = await runFor(p, "degree", "Degree");
        await runFor(p, "betweenness", "Betweenness");
        await runFor(p, "leiden", "Leiden", { randomSeed: 1 });
        await applyLayout(p, "force", { options: { seed: 1 } });
        await bindStyle(p, "node.color", "party");
        await bindStyle(p, "node.size", { run: degree, field: "value" });
        before.positions = await p.session((s) =>
            Object.fromEntries(
                s.data.nodes().map((n) => [String(n.id), [s.positions.get(n.id).x, s.positions.get(n.id).y]]),
            ),
        );
        assert.equal(Object.keys(before.positions).length, 20, "the 20 members");
    },

    async walk(u) {
        await u.step("4. Load the next session with the same member ids", async () => {
            await replaceSource(u, "w1138-cosponsor-118.csv", "w1138-cosponsor-117.csv");
            await u.page.getByRole("listitem", { name: "w1138-cosponsor-118.csv", exact: true }).waitFor();
        });
    },

    checks: {
        "the links are now the 118th session's: members sharing 2 or more of its bills": async (g) => {
            const { links, members } = await g.session((s) => ({
                links: s.data.edges().map((e) => [[String(e.source), String(e.target)].sort().join("|"), e.shared]),
                members: s.data.nodes().length,
            }));
            assert.deepEqual(links.sort(), linksOf("w1138-cosponsor-118.csv"));
            assert.equal(members, 20);
        },
        "results computed on the 117th session are marked out of date": async (g) => {
            const stale = await g.session((s) =>
                s.runs.list().map((r) => [r.algorithm, r.stale !== null && r.stale !== undefined]),
            );
            assert.ok(stale.length >= 4);
            for (const [key, isStale] of stale) assert.ok(isStale, `${key} is stale`);
        },
        "every member keeps the position it had": async (g) => {
            const now = await g.session((s) =>
                Object.fromEntries(
                    s.data.nodes().map((n) => [String(n.id), [s.positions.get(n.id).x, s.positions.get(n.id).y]]),
                ),
            );
            for (const [id, was] of Object.entries(before.positions))
                assert.ok(Math.abs(now[id][0] - was[0]) < 1e-3 && Math.abs(now[id][1] - was[1]) < 1e-3, `${id} moved`);
        },
        "weight meaning is Closer": async (g) =>
            assert.equal(await g.session((s) => s.config.data.knownFields.edgeWeightMeaning), "strength"),
        "the four results exist and Leiden's record holds seed 1": async (g) => {
            const runs = await g.session((s) =>
                s.runs.list().map((r) => [r.algorithm, JSON.stringify(s.runs.get(r.id).record)]),
            );
            assert.deepEqual(runs.map(([key]) => key).sort(), [
                "betweenness",
                "clustering-coefficient",
                "degree",
                "leiden",
            ]);
            assert.match(Object.fromEntries(runs).leiden, /"randomSeed":1\b/);
        },
        "node color follows party": async (g) => {
            const colors = await look(g, "node", "node.color");
            const party = await g.session((s) => s.data.nodes().map((n) => [String(n.id), n.party]));
            const by = {};
            for (const [id, value] of party) {
                by[value] ??= new Set();
                by[value].add(colors[id]);
            }
            assert.deepEqual(
                Object.values(by).map((set) => set.size),
                [1, 1],
            );
        },
        "the same seed draws the same positions again": async (g) => {
            const same = await g.session(async (s) => {
                const read = () => s.data.nodes().map((n) => [s.positions.get(n.id).x, s.positions.get(n.id).y]);
                await s.layout.set("force", { options: { seed: 1 } });
                await s.layout.settle();
                const a = read();
                await s.layout.set("force", { options: { seed: 1 } });
                await s.layout.settle();
                const b = read();
                return a.every(([x, y], i) => Math.abs(x - b[i][0]) < 1e-6 && Math.abs(y - b[i][1]) < 1e-6);
            });
            assert.ok(same);
        },
    },

    pending: [
        {
            step: 1,
            action: "Keep the network two-mode and draw it in two columns",
            reason: "a runner limit, not a plan gap: the plan walks this step in its own short test from the start page, and the runner gives a workflow test one case with one base open (tracked as bug workflow-test-has-one-case, #11728); in this page the two-mode load would replace the projection the checks read",
        },
        {
            step: 2,
            action: "Compare clustering in the two-mode network and its projection side by side",
            reason: "bipartite-projection-comparison (missing): no linked two-mode and projection view",
        },
        {
            step: 3,
            action: "Read party mixing (EI index, assortativity)",
            reason: "homophily-mixing (missing): no mixing matrix or assortativity",
        },
        {
            step: 5,
            action: "Show sessions as small multiples with one seed and shared styling",
            reason: "network-collection-small-multiples (pending: missing; shared step compare-networks-side-by-side): no small-multiples view",
        },
    ],
    knownBugs: [{ step: "4. Load the next session with the same member ids", bug: 11501 }],
};
