/**
 * W2072 Screening Public Tenders for Bid-Rigging Groups: 40 firms linked when they bid on the same
 * tender (a projection of 300 bids, each edge's "shared" the number of tenders the two firms share),
 * their owners added as a second source, grouped with Leiden (weighted by the shared count, seed
 * 1), cut points found (articulation points) and the prosecuted firms painted red. The walk reads
 * the group holding F03 in the Leiden result: its Size, its Members and its Over-represented values. Reading OCDS releases,
 * single-bid flags, a co-bidding screen against shuffles, per-group price screens and a case list
 * are pending.
 *
 * Corrections to the plan, from the source (graphty-element/src/session/join.ts linkOf): a link
 * join makes edges that carry only the shared count, so the projected edges have no date, and the
 * timeline window the plan prepares on them (2021) is left out, as the plan's note says to. For the
 * same reason the bid rows never become rows of the graph: their "n/a" prices and the three bids by
 * firms F97-F99, which name no firm, are left out of the projection instead of raising data issues,
 * so the deliverable's not-a-number and unknown-end issue counts are not checked.
 *
 * Data: fixtures/tender-firms.csv, fixtures/tender-bids.csv and fixtures/tender-ownership.csv (two
 * rings F01-F10 and F11-F19, F20 the only firm bidding with both, all of it in 2021; owners O1-O4 each
 * inside one ring), built into fixtures/tenders.graphty.json by
 * fixtures/build-law-genealogy-evidence-projects.mjs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W2072.
 */
import assert from "node:assert/strict";

import { run } from "../fixtures/prepared-state.mjs";
import { layerMembers } from "../prepare-analysis.mjs";
import { place } from "../steps.mjs";

/** The runs' ids and the rank of F03's Leiden group, set in the prepare. */
const RUNS = {};

/**
 * For checks: F03's Leiden group's members.
 * @param g the readers
 * @returns their ids, sorted
 */
const f03Group = (g) =>
    g.session((s, id) => {
        const r = s.results.get(id);
        const group = r.node("F03").group;
        return s.data
            .nodes()
            .filter((n) => r.node(n.id)?.group === group)
            .map((n) => String(n.id))
            .sort();
    }, RUNS.leiden);

export default {
    id: "W2072",
    name: "Screening Public Tenders for Bid-Rigging Groups",
    data: "fixtures/tenders.graphty.json: 40 firms linked by shared tenders (fixtures/tender-bids.csv) and 4 owners",

    async prepare(p) {
        await p.openProject("tenders.graphty.json");
        const counts = await p.session((s) => ({
            nodes: s.data.nodes({ scope: "graph" }).length,
            owners: s.data
                .edges({ scope: "graph" })
                .filter((e) => /^O\d$/.test(String(e.target)) || /^O\d$/.test(String(e.source))).length,
            sources: s.data.sources().length,
        }));
        // Three loads: the firms file, the bids joined onto it as a link projection, and the owners.
        assert.deepEqual(counts, { nodes: 44, owners: 10, sources: 3 });
        RUNS.leiden = await run(p, "leiden", "Leiden", { weight: "shared" }, { seed: 1 });
        RUNS.cut = await run(p, "articulation-points", "Articulation points");
        await p.session((s) =>
            s.styles.add({
                name: "Prosecuted",
                target: "node",
                selector: {
                    match: "rule",
                    where: { kind: "categories", attribute: "data.prosecuted", values: ["yes"] },
                },
                set: { "node.color": "#D62728" },
            }),
        );
        RUNS.rank = await p.session((s, id) => {
            const group = s.results.get(id).node("F03").group;
            return s.runs
                .get(id)
                .result.summary()
                .groups.find((x) => x.group === group).rank;
        }, RUNS.leiden);
    },

    async walk(u) {
        await u.step("4. Read a suspicious group's members and over-represented values beside it", async () => {
            const inspector = u.page.getByRole("complementary", { name: "Inspector" });
            await place(u, "Data");
            await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
            await u.page
                .getByRole("list", { name: "Results" })
                .getByRole("button", { name: /^Leiden/ })
                .click();
            await inspector.getByRole("tab", { name: "Values", exact: true }).click();
            await inspector.getByRole("button", { name: new RegExp(String.raw`^Group ${RUNS.rank}\b`) }).click();
            // The group has its own layer, so its row opens that layer's inspector on the Style tab
            // (graphty/src/workspace/inspector/inspected.ts, groupInspected); its Values tab counts
            // and lists the members, but has no Summary or Over-represented section (issue #11089).
            await inspector
                .getByRole("heading", { name: new RegExp(String.raw`^Group ${RUNS.rank}\b`), level: 2 })
                .waitFor();
            await inspector.getByRole("tab", { name: "Values", exact: true }).click();
            await inspector.getByRole("heading", { name: "Members", level: 3 }).waitFor();
        });
    },

    checks: {
        "F03's group counts its members and lists F03 and F04 among them": async (g) => {
            const members = await f03Group(g);
            const inspector = g.page.getByRole("complementary", { name: "Inspector" });
            const covers = await inspector.getByRole("group", { name: "Covers", exact: true }).innerText();
            assert.match(covers, new RegExp(String.raw`Matched nodes\s*${members.length}(?!\d)`), covers);
            const listed = await inspector.getByRole("group", { name: "Members", exact: true }).innerText();
            assert.match(listed, /Firm 03/);
            assert.match(listed, /Firm 04/);
        },
        "Over-represented beside F03's group names exactly the values significant for it": async (g) => {
            // The inspector draws the section only when some value's adjusted p is below 0.05
            // (graphty/src/workspace/inspector/RunValues.tsx, GroupValues), so with none it is absent.
            // The layer row this walk reaches never draws it (issue #11089), so this holds only
            // while no value is significant; should one become significant, mark it with 11089.
            const expected = await g.session((s, id) => {
                const group = s.results.get(id).node("F03").group;
                const profile = s.data.overRepresented(s.results.path(id, "group"));
                return (profile.groups.find((x) => x.group === group)?.values ?? [])
                    .filter((row) => row.adjustedP < 0.05)
                    .map((row) => String(row.value));
            }, RUNS.leiden);
            const section = g.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("group", { name: "Over-represented" });
            if (expected.length === 0) {
                assert.equal(await section.count(), 0, "no value is significant, so no section");
                return;
            }
            const text = await section.innerText();
            for (const value of expected) assert.ok(text.includes(value), `${value} in ${text}`);
        },
        "F03 and F04 share a Leiden group, and every firm has one": async (g) => {
            const members = await f03Group(g);
            assert.ok(members.includes("F04"), JSON.stringify(members));
            const missing = await g.session(
                (s, id) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .filter(
                            (n) => /^F\d\d$/.test(String(n.id)) && s.results.get(id).node(n.id)?.group === undefined,
                        )
                        .map((n) => n.id),
                RUNS.leiden,
            );
            assert.deepEqual(missing, []);
        },
        "F20, the only firm bidding with both rings, is a cut point": async (g) =>
            assert.equal(await g.session((s, id) => s.results.get(id).node("F20")?.in, RUNS.cut), true),
        "the Prosecuted layer paints exactly F03, F04, F11 and F12": async (g) =>
            assert.deepEqual(await layerMembers(g, "Prosecuted"), ["F03", "F04", "F11", "F12"]),
    },

    pending: [
        {
            step: 1,
            action: "Read OCDS releases and flatten them to one row per bid",
            reason: "missing capability procurement-data-import (open-an-unsupported-format)",
        },
        {
            step: 2,
            action: "Flag tenders where only the winning bid was submitted",
            reason: "missing: no per-tender bid count; the data issues list covers the 'n/a' prices (not-a-number) and unknown bidders (unknown-end) only",
        },
        {
            step: 3,
            action: "Score groups against seeded shuffles of bids within product codes and find overlapping groups",
            reason: "missing capability co-bidding-group-screen",
        },
        {
            step: 5,
            action: "Read per-group price screens (bid relative to reserve, bid spread, single bidding)",
            reason: "missing: no per-group aggregate of edge or row values",
        },
        {
            step: 6,
            action: "Triage a sortable case list of suspicious groups",
            reason: "missing capability case-list-triage",
        },
    ],
    knownBugs: [],
};
