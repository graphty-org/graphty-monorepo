/**
 * W2096 Unknown Parent from Shared-Match Clusters: a DNA tester's 60 matches and who shares DNA
 * with whom (in-common-with pairs; the two pairs naming M99, which is not a match, left out), the
 * tester and the close relatives filtered out, grouped with Leiden (seed 1), the known father's and
 * the unknown side's groups renamed and node labels taken off for a de-identified figure. The walk
 * reads the unknown side's group in the Leiden result: its Over-represented surname. Overlapping
 * membership, scoring placements and exporting per cluster are pending.
 *
 * Data: fixtures/dna-surname-matches.csv and fixtures/dna-surname-icw.csv (the plan's
 * dna-matches.csv and dna-icw.csv: those names hold another test's smaller list), built into
 * fixtures/dna-surname-matches.graphty.json by fixtures/build-law-genealogy-evidence-projects.mjs.
 * Surname clusters: Kowal M01-M13, Brennan M14-M26, Duarte M27-M39, Lind M40-M52; M53 the mystery
 * match, paired with four Duarte and four Lind matches; M58-M60 close relatives above 1300 cM.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W2096.
 */
import assert from "node:assert/strict";

import { run } from "../fixtures/prepared-state.mjs";
import { place } from "../steps.mjs";

/** The Leiden run's id and the rank of M27's group, set in the prepare. */
const RUNS = {};

export default {
    id: "W2096",
    name: "Unknown Parent from Shared-Match Clusters",
    data: "fixtures/dna-surname-matches.graphty.json: the tester T00 and 60 matches, 193 in-common-with pairs",

    async prepare(p) {
        await p.openProject("dna-surname-matches.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [61, 193]);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "exclude",
                name: "Tester",
                rule: { kind: "text", reads: "id", mode: "exact", text: "T00" },
            });
            await s.visibility.addCondition({
                effect: "keep",
                name: "20 to 400 cM",
                rule: { kind: "range", attribute: "data.shared_cM", min: 20, max: 400 },
            });
        });
        RUNS.leiden = await run(p, "leiden", "Leiden", {}, { seed: 1 });
        RUNS.rank = await p.session(async (s, id) => {
            const own = new Set(
                s.styles
                    .list()
                    .filter((l) => l.source?.runId === id)
                    .map((l) => l.id),
            );
            const layerOf = (node) =>
                s.styles
                    .explain({ node })
                    .contributions.map((c) => s.styles.get(c.layerId))
                    .find((l) => own.has(l?.id) && /^Group \d+$/.test(l.name));
            const kowal = layerOf("M01");
            const duarte = layerOf("M27");
            await s.styles.renameRow(kowal.row ?? kowal.id, "Kowal (known father)");
            await s.styles.renameRow(duarte.row ?? duarte.id, "Duarte (unknown side)");
            // set-graph-display-options: no names on the figure
            const everything = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const set = Object.fromEntries(Object.entries(everything.set ?? {}).filter(([c]) => c !== "node.label"));
            await s.styles.update(everything.id, { set });
            const group = s.results.get(id).node("M27").group;
            return s.runs
                .get(id)
                .result.summary()
                .groups.find((x) => x.group === group).rank;
        }, RUNS.leiden);
    },

    async walk(u) {
        await u.step("1. Read a cluster's members and over-represented surnames", async () => {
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
            // (graphty/src/workspace/inspector/inspected.ts, groupInspected), whose Values tab lists the
            // members but has no Over-represented section: issue #11089, checked below.
            await inspector.getByRole("heading", { name: /^Duarte \(unknown side\)/, level: 2 }).waitFor();
            await inspector.getByRole("tab", { name: "Values", exact: true }).click();
            await inspector.getByRole("heading", { name: "Members", level: 3 }).waitFor();
        });
    },

    checks: {
        "Over-represented lists the surname Duarte for M27's group": async (g) => {
            // count() reads without waiting: innerText on a missing section waits forever, and the
            // runner retries this check frame by frame instead
            const section = g.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("group", { name: "Over-represented", exact: true });
            assert.equal(await section.count(), 1, "the inspector shows no Over-represented section");
            const text = await section.innerText();
            assert.match(text, /surname: Duarte/, text);
        },
        "the tester and the close relatives are hidden; every shown match has 20 to 400 cM and a group": async (g) => {
            const r = await g.session((s, id) => {
                const shown = s.data.nodes({ scope: "visible" });
                const ids = new Set(shown.map((n) => String(n.id)));
                return {
                    hidden: ["T00", "M58", "M59", "M60"].filter((x) => !ids.has(x)),
                    outside: shown.filter((n) => !(n.shared_cM >= 20 && n.shared_cM <= 400)).map((n) => n.id),
                    ungrouped: shown.filter((n) => s.results.get(id).node(n.id)?.group === undefined).map((n) => n.id),
                };
            }, RUNS.leiden);
            assert.deepEqual(r, { hidden: ["T00", "M58", "M59", "M60"], outside: [], ungrouped: [] });
        },
        "M53's matches fall in the Duarte and Lind groups, which places the mystery match between them": async (g) => {
            const r = await g.session((s, id) => {
                const res = s.results.get(id);
                const groupOf = (n) => res.node(n)?.group;
                return {
                    neighbors: [
                        ...new Set(
                            s.data
                                .neighbors("M53", { limit: Infinity, scope: "visible" })
                                .records.map((x) => groupOf(x.node.id)),
                        ),
                    ].sort(),
                    sides: [groupOf("M27"), groupOf("M40")].sort(),
                };
            }, RUNS.leiden);
            assert.notEqual(r.sides[0], r.sides[1], "Duarte and Lind are separate groups");
            assert.deepEqual(r.neighbors, r.sides);
        },
        "the two group layers carry the typed names, and no layer sets a node label": async (g) => {
            const layers = await g.session((s) =>
                s.styles.list().map((l) => ({ name: l.name, set: Object.keys(l.set ?? {}) })),
            );
            const names = layers.map((l) => l.name);
            assert.ok(
                names.includes("Kowal (known father)") && names.includes("Duarte (unknown side)"),
                JSON.stringify(names),
            );
            const labeled = layers.filter((l) => l.set.includes("node.label")).map((l) => l.name);
            assert.deepEqual(labeled, []);
        },
    },

    pending: [
        {
            step: 2,
            action: "Find matches joining two unknown clusters (overlapping membership, shared matrix cells)",
            reason: "missing capability overlapping-cluster-membership; show-an-adjacency-matrix pending",
        },
        {
            step: 3,
            action: "Score candidate placements against shared centimorgans",
            reason: "missing capability probabilistic-inference",
        },
        {
            step: 4,
            action: "Export one file per cluster",
            reason: "missing capability export-by-cluster (meanwhile export Scope: Selection per group)",
        },
    ],
    knownBugs: [{ check: "Over-represented lists the surname Duarte for M27's group", bug: 11089 }],
};
