/**
 * W428 Learn a Lagged Causal Graph from Multivariate Time Series: lagged causal links between three
 * variables from a time-series discovery run, for two regimes. Prepared: an "Alpha 0.01" card, links
 * colored by value around 0 and labeled with their lags, variables colored by auto-dependence, an
 * "Uncertain" layer dashing links with p above 0.005, a "Regime 1" card (on) and a "Regime 2" card
 * (off), and a Circle layout. The walk compares the two regimes by switching the cards, then reads
 * the legend. PCMCI itself and the time-unrolled view are missing in the app.
 *
 * Data: fixtures/lagged.graphty.json (lagged-vars.csv and lagged-links.csv loaded with their roles,
 * built by fixtures/build-research-network-projects.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W428.
 */
import assert from "node:assert/strict";

import { legendNames, showLegend } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, legendShows, look } from "../prepare-data.mjs";
import { filterCard, place, useFilter } from "../steps.mjs";

let before = null;

export default {
    id: "W428",
    name: "Learn a Lagged Causal Graph from Multivariate Time Series",
    data: "fixtures/lagged.graphty.json (3 variables, 7 lagged links in two regimes)",

    async prepare(p) {
        await p.openProject("lagged.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [3, 7]);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Alpha 0.01",
                rule: { kind: "range", attribute: "data.p", max: 0.01 },
            });
        });
        await bindStyle(p, "edge.color", "value", { midpoint: 0 });
        await bindStyle(p, "node.color", "autodep");
        await bindStyle(p, "edge.label", "lags");
        await p.session(async (s) => {
            await s.styles.add({
                name: "Uncertain",
                target: "edge",
                selector: { match: "expression", where: "data.p > `0.005`" },
                set: { "edge.style": "dash" },
            });
            for (const regime of ["1", "2"])
                await s.visibility.addCondition({
                    effect: "keep",
                    name: `Regime ${regime}`,
                    rule: { kind: "categories", attribute: "data.regime", values: [`r${regime}`] },
                });
            await s.visibility.updateCondition(s.visibility.conditions.find((c) => c.name === "Regime 2").id, {
                on: false,
            });
        });
        await applyLayout(p, "circular", { options: {} });
        before = await p.session((s) => Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])));
    },

    async walk(u) {
        await u.step("3. Compare the two regimes", async () => {
            await place(u, "Data");
            // an edge-value card's group name carries no count (#11481), so each card's chip is read
            // before the switch: regime 1's 4 links, the 3 at alpha 0.01 shown
            await filterCard(u, "Regime 1")
                .getByText(/^4 of 7, 3 shown$/)
                .waitFor();
            await useFilter(u, "Regime 1", false);
            await useFilter(u, "Regime 2", true);
            await filterCard(u, "Regime 1")
                .getByText(/^4 of 7, 0 shown$/)
                .waitFor();
            // after it: regime 2's 3 links, the 2 at alpha 0.01 shown
            await filterCard(u, "Regime 2")
                .getByText(/^3 of 7, 2 shown$/)
                .waitFor();
        });
        await u.step("4. Read the Legend card for the deliverable", () => showLegend(u));
    },

    checks: {
        "regime 2 shows its 2 links at alpha 0.01: X -> Y and Z -> Y": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .edges({ scope: "visible" })
                        .map((e) => `${e.source}->${e.target}:${e.regime}`)
                        .sort(),
                ),
                ["X->Y:r2", "Z->Y:r2"],
            ),
        "every variable keeps its place through the switch": async (g) => {
            const now = await g.session((s) =>
                Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])),
            );
            for (const [id, at] of Object.entries(before))
                for (const axis of ["x", "y", "z"])
                    assert.ok(Math.abs((now[id]?.[axis] ?? 0) - (at?.[axis] ?? 0)) < 1e-6, `${id}.${axis} moved`);
        },
        "each link is labeled with its lags": async (g) => {
            // regime 1 is switched off, so its links are read from the whole graph
            const edges = await g.session((s) => s.data.edges({ scope: "graph" }));
            const labels = await look(g, "edge", "edge.label", "graph");
            for (const e of edges) assert.equal(String(labels[e.id]), String(e.lags), `${e.source}->${e.target}`);
            const r1 = edges.find((e) => e.regime === "r1" && String(e.source) === "X" && String(e.target) === "Y");
            assert.equal(String(labels[r1.id]), "1,3");
        },
        "link color follows value: Z -> X, the only negative link, has a color no positive link has": async (g) => {
            const edges = await g.session((s) => s.data.edges({ scope: "graph" }));
            const colors = await look(g, "edge", "edge.color", "graph");
            const negative = edges.filter((e) => e.value < 0);
            assert.equal(negative.length, 1);
            const positive = new Set(edges.filter((e) => e.value > 0).map((e) => colors[e.id]));
            assert.ok(!positive.has(colors[negative[0].id]), JSON.stringify(colors));
        },
        "Z -> X (p 0.008) is dashed and X -> Y in regime 1 (p 0.001) is not": async (g) => {
            const edges = await g.session((s) => s.data.edges({ scope: "graph" }));
            const styles = await look(g, "edge", "edge.style", "graph");
            const find = (a, b, regime) =>
                edges.find((e) => String(e.source) === a && String(e.target) === b && e.regime === regime);
            assert.equal(styles[find("Z", "X", "r1").id], "dash");
            assert.notEqual(styles[find("X", "Y", "r1").id], "dash");
        },
        "the Legend card shows the link and variable colors, and not the Uncertain layer": async (g) => {
            // the key names only what is drawn: regime 2's two shown links (p 0.002 and 0.001) are
            // both below 0.005, so the Uncertain layer dashes nothing shown and keys nothing
            await legendShows(g, [
                ["edge.color", "value"],
                ["node.color", "autodep"],
            ]);
            await legendNames(g, ["autodep"]);
            const text = await g.page.getByRole("region", { name: "Legend" }).innerText();
            assert.ok(!text.includes("Uncertain"), text);
        },
    },

    pending: [
        {
            step: 1,
            action: "Run PCMCI on time series",
            reason: "missing (lagged-causal-edges): No causal discovery; test opens prepared lagged links",
        },
        {
            step: 2,
            action: "Unroll into a time-series graph",
            reason: "missing (temporal-analysis): No process versus unrolled switch",
        },
    ],
    knownBugs: [],
};
