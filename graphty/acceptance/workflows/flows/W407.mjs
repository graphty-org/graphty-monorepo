/**
 * W407 Group Comparison with Epistemic Network Analysis, Including Automated Coding: eight codes with
 * co-occurrence edges for group A, group B and "A minus B", on one Circle layout that stands in for
 * the ENA positions, edges as wide as their count and colored by the larger group. Four filter cards:
 * Group A, Group B, A minus B (each keeping that group's edges) and Minimum weight 3; Group A and
 * Minimum weight 3 start on. The walk switches to group B's network, then to the subtracted network,
 * and reads the legend. Automated coding with agreement and the moving stanza window are missing in
 * the app; the fixture holds their result.
 *
 * Data: fixtures/codes.graphty.json (built by fixtures/build-research-network-projects.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W407.
 */
import assert from "node:assert/strict";

import { showLegend } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, csvRows, fixIssues, legendShows, look } from "../prepare-data.mjs";
import { filterCard, place, useFilter } from "../steps.mjs";

const DIFFERENCE = csvRows("codes-edges.csv")
    .filter((r) => r.group === "A minus B" && r.count >= 3)
    .map((r) => `${r.code_a}-${r.code_b}`)
    .sort();

let before = null;

/**
 * In the walk: wait until a card says none of its matches is drawn (another group is shown).
 * @param u the user's hands
 * @param card the card's name
 * @returns once the card says so
 */
const noneShown = (u, card) =>
    // a card whose rule the filter editor cannot read is named by its title alone (issue #11481);
    // its count chip says "<matched> of 30, 0 shown"
    filterCard(u, card)
        .filter({ hasText: /(?<!\d)\d+ of 30, 0 shown/ })
        .waitFor();

export default {
    id: "W407",
    name: "Group Comparison with Epistemic Network Analysis, Including Automated Coding",
    data: "fixtures/codes.graphty.json (8 codes; group A, group B and A minus B edges)",

    async prepare(p) {
        await p.openProject("codes.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [8, 30]);
        // each pair of codes has one edge per group, so the repeated pairs are kept as edges of their own
        assert.deepEqual(await fixIssues(p, { "repeated-edge": "keep" }), ["repeated-edge"]);
        assert.deepEqual(await p.session((s) => [s.data.issues().map((i) => i.code), s.data.edges().length]), [[], 30]);
        await applyLayout(p, "circular", { options: {} });
        await bindStyle(p, "edge.width", "count");
        await bindStyle(p, "edge.color", "larger");
        await p.session(async (s) => {
            const group = (name, value) =>
                s.visibility.addCondition({
                    effect: "keep",
                    name,
                    rule: { kind: "categories", attribute: "data.group", values: [value] },
                });
            await group("Group A", "A");
            await group("Group B", "B");
            await group("A minus B", "A minus B");
            await s.visibility.addCondition({
                effect: "keep",
                name: "Minimum weight 3",
                rule: { kind: "range", attribute: "data.count", min: 3 },
            });
            for (const name of ["Group B", "A minus B"])
                await s.visibility.updateCondition(s.visibility.conditions.find((c) => c.name === name).id, {
                    on: false,
                });
        });
        before = await p.session((s) => Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])));
    },

    async walk(u) {
        await u.step("3. Show group B's network on the same layout", async () => {
            await place(u, "Data");
            await useFilter(u, "Group A", false);
            await useFilter(u, "Group B", true);
            await noneShown(u, "Group A");
            // Group B's 10 edges, 9 of them with a count of at least 3, shown
            await filterCard(u, "Group B")
                .filter({ hasText: /(?<!\d)10 of 30, 9 shown/ })
                .waitFor();
        });
        await u.step("4. Show the subtracted network", async () => {
            await useFilter(u, "Group B", false);
            await useFilter(u, "A minus B", true);
            await noneShown(u, "Group B");
        });
        await u.step("5. Read the Legend card for the deliverable", () => showLegend(u));
    },

    checks: {
        "the subtracted network shows its 9 edges with a count of at least 3": async (g) => {
            assert.equal(DIFFERENCE.length, 9);
            const shown = await g.session((s) =>
                s.data
                    .edges()
                    .filter((e) => s.visibility.edges.has(e.id))
                    .map((e) => `${e.source}-${e.target}:${e.group}`)
                    .sort(),
            );
            assert.deepEqual(
                shown,
                DIFFERENCE.map((e) => `${e}:A minus B`),
            );
        },
        "each edge is colored by its larger side, two colors in all": async (g) => {
            const edges = await g.session((s) => s.data.edges());
            const colors = await look(g, "edge", "edge.color");
            const by = {};
            for (const e of edges) {
                by[e.larger] ??= new Set();
                by[e.larger].add(colors[e.id]);
            }
            assert.deepEqual(Object.keys(by).sort(), ["A", "B"]);
            for (const set of Object.values(by)) assert.equal(set.size, 1, JSON.stringify(by));
            assert.notEqual([...by.A][0], [...by.B][0]);
        },
        "every code keeps its place across the three networks": async (g) => {
            const now = await g.session((s) =>
                Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])),
            );
            for (const [id, at] of Object.entries(before))
                for (const axis of ["x", "y", "z"])
                    assert.ok(Math.abs((now[id]?.[axis] ?? 0) - (at?.[axis] ?? 0)) < 1e-6, `${id}.${axis} moved`);
        },
        "the shown network's statistics are the subtracted network's": async (g) =>
            assert.equal(await g.session((s) => s.data.statistics({ scope: "visible" }).edgeCount), 9),
        "the Legend card shows the edge color by the larger side, A and B": async (g) => {
            await legendShows(g, [["edge.color", "larger"]]);
            // the entries are single letters, so they are read as whole lines of the card
            const lines = (await g.page.getByRole("region", { name: "Legend" }).innerText())
                .split("\n")
                .map((l) => l.trim());
            for (const entry of ["A", "B"]) assert.ok(lines.includes(entry), `the legend names ${entry}: ${lines}`);
        },
    },

    pending: [
        {
            step: 1,
            action: "Code utterances automatically with regular expressions and measure agreement (kappa)",
            reason: "missing (coder-provenance): No coding or agreement tool",
        },
        {
            step: 2,
            action: "Accumulate co-occurrences in a moving stanza window per unit",
            reason: "missing (coded-segment-co-occurrence): No moving-window co-occurrence",
        },
    ],
    knownBugs: [],
};
