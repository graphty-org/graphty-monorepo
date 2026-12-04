/**
 * W425 Learn Causal Structure from Tabular Data with Tiers, Bootstrap and Averaging: an averaged arc
 * table from a structure-learning run, with tiers. Prepared: arcs as wide as their strength, a "Low
 * direction confidence" layer dashing arcs with direction below 0.6, an "Undirected mark" layer
 * putting an open dot on arcs below 0.5, Columns by group on the tier column, and two cards,
 * "Strength 0.5" (on) and "Strength 0.8" (off). The walk compares the two thresholds by switching
 * the cards, then reads the legend. Structure learning itself is missing in the app.
 *
 * Data: fixtures/causal-arcs.graphty.json (causal-tiers.csv and causal-arcs.csv loaded with their
 * roles, built by fixtures/build-research-network-projects.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W425.
 */
import assert from "node:assert/strict";

import { legendNames, showLegend } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, legendShows, look, rises } from "../prepare-data.mjs";
import { filterCard, place, useFilter } from "../steps.mjs";

let before = null;

export default {
    id: "W425",
    name: "Learn Causal Structure from Tabular Data with Tiers, Bootstrap and Averaging",
    data: "fixtures/causal-arcs.graphty.json (6 variables in 4 tiers, 7 arcs with strength and direction)",

    async prepare(p) {
        await p.openProject("causal-arcs.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [6, 7]);
        await bindStyle(p, "edge.width", "strength");
        await p.session(async (s) => {
            await s.styles.add({
                name: "Low direction confidence",
                target: "edge",
                selector: { match: "expression", where: "data.direction < `0.6`" },
                set: { "edge.style": "dash" },
            });
            await s.styles.add({
                name: "Undirected mark",
                target: "edge",
                selector: { match: "expression", where: "data.direction < `0.5`" },
                set: { "edge.arrowTail": "open-dot" },
            });
        });
        await applyLayout(p, "layers", { options: { groupBy: "data.tier" } });
        await p.session(async (s) => {
            for (const min of [0.5, 0.8])
                await s.visibility.addCondition({
                    effect: "keep",
                    name: `Strength ${min}`,
                    rule: { kind: "range", attribute: "data.strength", min },
                });
            await s.visibility.updateCondition(s.visibility.conditions.find((c) => c.name === "Strength 0.8").id, {
                on: false,
            });
        });
        before = await p.session((s) => Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])));
    },

    async walk(u) {
        await u.step("2. Compare two thresholds: switch from 0.5 to 0.8", async () => {
            await place(u, "Data");
            await useFilter(u, "Strength 0.5", false);
            await useFilter(u, "Strength 0.8", true);
            // the 0.5 card's six arcs are now four shown; an edge-value card's group name carries no
            // count (#11481), so its chip is read: "6 of 7, 4 shown"
            await filterCard(u, "Strength 0.5")
                .getByText(/^6 of 7, 4 shown$/)
                .waitFor();
        });
        await u.step("3. Read the Legend card for the deliverable", () => showLegend(u));
    },

    checks: {
        "at 0.8, the four arcs Age-Smoking, SES-Smoking, Smoking-Tar and Tar-Cancer are shown": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .edges({ scope: "visible" })
                        .map((e) => `${e.source}-${e.target}`)
                        .sort(),
                ),
                ["Age-Smoking", "SES-Smoking", "Smoking-Tar", "Tar-Cancer"],
            ),
        "the 0.5 card keeps 6 of the 7 arcs": async (g) =>
            assert.equal(
                await g.session((s) => {
                    const card = s.visibility.conditions.find((c) => c.name === "Strength 0.5");
                    return s.visibility.conditionCounts().find((c) => c.id === card.id)?.edges?.matched;
                }),
                6,
            ),
        "every variable keeps its place through the switch": async (g) => {
            const now = await g.session((s) =>
                Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])),
            );
            for (const [id, at] of Object.entries(before))
                for (const axis of ["x", "y", "z"])
                    assert.ok(Math.abs((now[id]?.[axis] ?? 0) - (at?.[axis] ?? 0)) < 1e-6, `${id}.${axis} moved`);
        },
        "arcs are never thinner for a higher strength": async (g) => {
            const edges = await g.session((s) => s.data.edges());
            rises(edges, await look(g, "edge", "edge.width"), (e) => e.strength, "edge width by strength");
        },
        "3 arcs are dashed and 1 has an open-dot tail": async (g) => {
            const edges = await g.session((s) => s.data.edges());
            const styles = await look(g, "edge", "edge.style");
            const tails = await look(g, "edge", "edge.arrowTail");
            const name = (e) => `${e.source}-${e.target}`;
            assert.deepEqual(
                edges
                    .filter((e) => styles[e.id] === "dash")
                    .map((x) => name(x))
                    .sort(),
                ["Age-Cancer", "SES-Diet", "SES-Smoking"],
            );
            assert.deepEqual(
                edges.filter((e) => tails[e.id] === "open-dot").map((x) => name(x)),
                ["SES-Diet"],
            );
        },
        "the variables stand in 4 columns, one per tier": async (g) => {
            const rows = await g.session((s) =>
                s.data.nodes().map((n) => ({ tier: n.tier, at: s.positions.get(n.id) })),
            );
            const axis = ["x", "y"].find((a) => {
                const by = {};
                for (const r of rows) {
                    by[r.tier] ??= new Set();
                    by[r.tier].add(r.at[a].toFixed(3));
                }
                return (
                    Object.values(by).every((set) => set.size === 1) &&
                    new Set(Object.values(by).map((set) => [...set][0])).size === 4
                );
            });
            assert.ok(axis, JSON.stringify(rows));
        },
        "the arc table an export writes is the four shown arcs": async (g) =>
            assert.equal(await g.session((s) => s.data.edges({ scope: "visible" }).length), 4),
        "the Legend card shows the width by strength and both edge layers": async (g) => {
            await legendShows(g, [["edge.width", "strength"]]);
            await legendNames(g, ["Low direction confidence", "Undirected mark"]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Learn structure from data with tiers and bootstrap",
            reason: "missing (structure-learning): No causal discovery; test opens a prepared arc table",
        },
    ],
    knownBugs: [],
};
