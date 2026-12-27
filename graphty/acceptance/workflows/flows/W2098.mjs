/**
 * W2098 Endogamy Check and Adapted Match Clustering: 80 matches from an endogamous population, half
 * of all pairs sharing DNA, filtered to matches of 30 cM or more and pairs of 20 cM or more without
 * the tester, grouped with Leiden (seed 1), clustering coefficients computed, the largest group
 * selected and the verdict recorded in a note. The walk reads the endogamy test in the graph's
 * Overview: density, components and transitivity. A minimum cluster size, a threshold sweep, the
 * speckled matrix and similarity ranking are pending.
 *
 * Corrections to the plan, from the source (graphty/src/workspace/inspector/GraphValues.tsx
 * Overview): while a filter is on, the Overview's Density and Components rows sit under "Full graph"
 * and read the whole graph (session.data.statistics({ scope: "all" })); only the degree section
 * below ("Degree showing", ending in Transitivity) reads what is showing. The checks hold each row to
 * the statistics it reads. The endogamy verdict (density above 0.3) is the plan's test of the
 * filtered matches, so it reads the density of what is showing; the Overview has no density row for
 * the filtered graph, so that number is read through the element. The plan opens the Overview by clicking the empty canvas; the walk opens
 * the same Graph inspector from the graph's title in the Graph place (the dry run's graphValues step).
 *
 * Data: fixtures/dna-endogamy-matches.csv and fixtures/dna-endogamy-icw.csv (E01-E80, each pair
 * sharing DNA with chance 0.5 and pair_cM 5-60, plus the tester T00 paired with everyone), built
 * into fixtures/dna-endogamy.graphty.json by fixtures/build-law-genealogy-evidence-projects.mjs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W2098.
 */
import assert from "node:assert/strict";

import { run } from "../fixtures/prepared-state.mjs";
import { graphValues } from "../steps.mjs";

const NOTE = "Clustering separates nothing at shared_cM >= 30 and pair_cM >= 20";
/** The runs' ids, set in the prepare. */
const RUNS = {};

/**
 * The text of one row of the inspector: its name, then its value.
 * @param text the inspector's text
 * @param name the row's name
 * @returns the value
 */
const row = (text, name) => new RegExp(String.raw`${name}\s+([^\n]+)`).exec(text)?.[1]?.trim();

export default {
    id: "W2098",
    name: "Endogamy Check and Adapted Match Clustering",
    data: "fixtures/dna-endogamy.graphty.json: the tester T00 and 80 matches, about 1,650 in-common-with pairs with pair_cM",

    async prepare(p) {
        await p.openProject("dna-endogamy.graphty.json");
        assert.equal(await p.session((s) => s.data.nodes().length), 81);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "30 cM or more",
                rule: { kind: "range", attribute: "data.shared_cM", min: 30 },
            });
            await s.visibility.addCondition({
                effect: "keep",
                name: "Pairs of 20 cM or more",
                rule: { kind: "range", attribute: "data.pair_cM", min: 20 },
            });
            await s.visibility.addCondition({
                effect: "exclude",
                name: "Tester",
                rule: { kind: "text", reads: "id", mode: "exact", text: "T00" },
            });
        });
        RUNS.leiden = await run(p, "leiden", "Leiden", {}, { seed: 1 });
        RUNS.cc = await run(p, "clustering-coefficient", "Clustering coefficient");
        await p.session(
            async (s, o) => {
                const r = s.results.get(o.id);
                const [largest] = s.runs.get(o.id).result.summary().groups;
                const members = s.data
                    .nodes({ scope: "visible" })
                    .filter((n) => r.node(n.id)?.group === largest.group)
                    .map((n) => n.id);
                await s.selection.apply({ nodes: members }, "replace", { cause: "user" });
                await s.notes.add({ text: o.note, targets: [{ graph: true }] });
            },
            { id: RUNS.leiden, note: NOTE },
        );
    },

    async walk(u) {
        await u.step("1. Test for endogamy: read density, components and transitivity", async () => {
            await graphValues(u);
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("heading", { name: "Degree showing", level: 3 })
                .waitFor();
        });
    },

    checks: {
        "Density and Components read the full graph, Transitivity what is showing; the shown matches' density is above 0.3":
            async (g) => {
                const st = await g.session((s) => {
                    const format = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 4 });
                    const all = s.data.statistics({ scope: "all" });
                    const shown = s.data.statistics();
                    return {
                        density: format.format(all.density),
                        shownDensity: shown.density,
                        components: String(all.components.count),
                        transitivity: format.format(shown.transitivity),
                    };
                });
                const text = await g.page.getByRole("complementary", { name: "Inspector" }).innerText();
                assert.equal(row(text, "Density"), st.density, text);
                assert.equal(row(text, "Components"), st.components);
                assert.equal(row(text, "Transitivity"), st.transitivity);
                assert.ok(st.shownDensity > 0.3, String(st.shownDensity));
            },
        "a finished Leiden run and a Clustering coefficient run": async (g) =>
            assert.deepEqual(
                await g.session((s, ids) => [s.runs.get(ids.leiden).status, s.runs.get(ids.cc).status], RUNS),
                ["succeeded", "succeeded"],
            ),
        "the selection is the largest group, counted with the edges among its members": async (g) => {
            const r = await g.session(async (s, id) => {
                const res = s.results.get(id);
                const [largest] = s.runs.get(id).result.summary().groups;
                const members = s.data
                    .nodes({ scope: "visible" })
                    .filter((n) => res.node(n.id)?.group === largest.group);
                const ids = new Set(members.map((n) => n.id));
                const st = await s.selection.statistics();
                return {
                    nodes: st.nodes,
                    members: members.length,
                    induced: st.inducedEdges,
                    among: s.data.edges({ scope: "visible" }).filter((e) => ids.has(e.source) && ids.has(e.target))
                        .length,
                };
            }, RUNS.leiden);
            assert.equal(r.nodes, r.members);
            assert.equal(r.induced, r.among);
        },
        "the verdict note is kept": async (g) =>
            assert.ok((await g.session((s) => s.notes.list().map((n) => n.text))).includes(NOTE)),
    },

    pending: [
        {
            step: 2,
            action: "Cluster with a minimum cluster size",
            reason: "missing: Leiden has no minimum cluster size setting",
        },
        {
            step: 3,
            action: "Sweep thresholds and resolution",
            reason: "pending shared step check-result-stability (element-only)",
        },
        {
            step: 4,
            action: "Read the speckled matrix for small groups",
            reason: "pending shared step show-an-adjacency-matrix (missing)",
        },
        {
            step: 5,
            action: "For one cluster, rank other matches by similarity to its members",
            reason: "missing capability similarity-graph-construction",
        },
    ],
    knownBugs: [],
};
