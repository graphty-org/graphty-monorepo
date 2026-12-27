/**
 * W37 Characterizing a New Network Against Null Models: the characterization a reader takes from
 * Les Miserables before comparing it with a null model. The walk reads the Graph inspector's
 * Overview (direction, self-loops, repeated edges, size, density, components) and its Degree
 * histogram, then opens the Clustering coefficient result in the inspector. The null models
 * themselves are pending, except the plan's closing check: a random graph with the same node and
 * edge count, generated through graphty-element, has the same density.
 *
 * A walk cannot read graphty-element and the inspector shows one thing at a time, so the Overview
 * and Degree reads are checked in the walk itself, against the sample's known figures (77 nodes, 254
 * edges, undirected, density 0.08681, one component, no self-loops or repeated edges, and degree 1 as
 * the commonest degree: 17 nodes), and the clustering read is checked against the element after the
 * walk.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W37.
 */
import assert from "node:assert/strict";

import { graphValues, place } from "../steps.mjs";

/**
 * One labeled value of an inspector section, as the reader reads it ("Density 0.08681" reads "0.08681").
 * @param u the user's hands
 * @param section the section
 * @param name the value's label
 * @returns its text
 */
async function valueOf(u, section, name) {
    const row = u.page
        .getByRole("complementary", { name: "Inspector" })
        .getByRole("group", { name: section })
        .getByRole("group", { name, exact: true });
    return (await row.innerText()).replace(name, "").replaceAll(/\s+/g, " ").trim();
}

const inspector = (g) => g.page.getByRole("complementary", { name: "Inspector" });

export default {
    id: "W37",
    name: "Characterizing a New Network Against Null Models",
    data: "Sample: Les Miserables (77 nodes, 254 edges, undirected, edge column shared_chapters)",

    async prepare(p) {
        await p.openSample("Les Miserables");
        await p.session(async (s) => {
            // run-an-algorithm, twice, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
            const cc = s.runs.start(
                "clustering-coefficient",
                {},
                { style: { name: "Clustering coefficient", groups: "layers" } },
            );
            await cc;
            const degree = s.runs.start("degree", {}, { style: { name: "Degree", groups: "layers" } });
            await degree;
            // combine-results-into-a-score
            await s.data.deriveScore(
                "Clustered hubs",
                [
                    { path: s.results.path(degree.id), weight: 1 },
                    { path: s.results.path(cc.id), weight: 1 },
                ],
                { kind: "node" },
            );
        });
    },

    async walk(u) {
        await u.step("2. Check the representation: direction, self-loops, repeated edges", async () => {
            await place(u, "Graph");
            await graphValues(u);
            const overview = u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("group", { name: "Overview" });
            await overview.waitFor();
            assert.equal((await valueOf(u, "Overview", "Direction")).toLowerCase(), "undirected");
            const text = await overview.innerText();
            assert.doesNotMatch(text, /from a node to itself/, "no self-loop row");
            assert.doesNotMatch(text, /repeated edge/, "no repeated-edge row");
        });
        await u.step("3. Read size, density and components", async () => {
            assert.equal(await valueOf(u, "Overview", "Nodes"), "77");
            assert.equal(await valueOf(u, "Overview", "Edges"), "254");
            assert.equal(await valueOf(u, "Overview", "Components"), "1");
            assert.ok(Math.abs(Number(await valueOf(u, "Overview", "Density")) - 0.0868079) < 5e-5, "density");
        });
        await u.step("4. Read the degree distribution", async () => {
            const table = u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("group", { name: "Degree" })
                .getByRole("table", { name: "Degree" });
            const heads = await table.getByRole("rowheader").allInnerTexts();
            const counts = (await table.getByRole("cell").allInnerTexts()).map((t) => Number(t.replaceAll(",", "")));
            assert.equal(
                counts.reduce((a, b) => a + b, 0),
                77,
                "every node is in a bar",
            );
            const largest = heads.at(counts.indexOf(Math.max(...counts)));
            assert.match(largest.trim(), /^1\b/, `the largest bar holds degree 1: ${largest}`);
        });
        await u.step("6. Read the clustering distribution: Data, Calculated, Clustering coefficient", async () => {
            await u.page
                .getByRole("toolbar", { name: "Places" })
                .getByRole("button", { name: "Data", exact: true })
                .click();
            await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
            await u.page
                .getByRole("region", { name: "Data place" })
                .getByRole("button", { name: /^Clustering coefficient( |$)/ })
                .first()
                .click();
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("tab", { name: "Values", exact: true })
                .click();
        });
    },

    checks: {
        "the clustering result shows a histogram and a Top 10 equal to the result's ten highest": async (g) => {
            const top = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "clustering-coefficient");
                return s.results
                    .get(run.id)
                    .top("value", 10)
                    .entries.map((e) => `${s.data.nodeName(e.id).name} ${e.value}`);
            });
            assert.ok(
                await inspector(g).getByRole("group", { name: "Distribution" }).getByRole("table").first().isVisible(),
                "a histogram is shown",
            );
            const shown = (
                await inspector(g).getByRole("group", { name: "Top 10" }).getByRole("button").allInnerTexts()
            ).map((t) => t.replaceAll(/\s+/g, " ").trim());
            assert.deepEqual(shown, top);
        },
        "every node has a clustering coefficient between 0 and 1": async (g) => {
            const out = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "clustering-coefficient");
                return s.data
                    .nodes()
                    .map((n) => s.results.get(run.id).node(n.id)?.value)
                    .filter((v) => !(typeof v === "number" && v >= 0 && v <= 1));
            });
            assert.deepEqual(out, []);
        },
        "every node carries the Clustered hubs score": async (g) => {
            const missing = await g.session((s) =>
                s.data
                    .nodes()
                    .filter((n) => typeof n["Clustered hubs"] !== "number")
                    .map((n) => n.id),
            );
            assert.deepEqual(missing, []);
        },
        "each run's record names its algorithm and settings": async (g) => {
            const records = await g.session((s) =>
                s.runs.list().map((r) => ({
                    algorithm: s.runs.get(r.id).record.algorithm,
                    params: s.runs.get(r.id).record.params,
                })),
            );
            assert.deepEqual(
                records.map((r) => r.algorithm),
                ["clustering-coefficient", "degree"],
            );
            for (const r of records) assert.equal(typeof r.params, "object", `${r.algorithm} records its settings`);
        },
        "a random graph of the same 77 nodes and 254 edges has the same density": async (g) => {
            const facts = await g.session(async (s) => {
                const observed = s.data.statistics({ scope: "all" }).density;
                await s.data.generate("erdos-renyi-gnm", { n: 77, m: 254, seed: 1 }, { mode: "replace" });
                const st = s.data.statistics({ scope: "all" });
                return { observed, nodes: st.nodeCount, edges: st.edgeCount, density: st.density };
            });
            assert.deepEqual([facts.nodes, facts.edges], [77, 254]);
            assert.ok(Math.abs(facts.density - facts.observed) < 1e-12, JSON.stringify(facts));
        },
    },

    pending: [
        {
            step: 8,
            action: "Generate a degree-preserving randomization of the loaded graph, N times",
            reason: "pending shared step generate-a-null-ensemble (missing: only generators from parameters; no rewiring of the loaded graph and no ensemble)",
        },
        {
            step: 9,
            action: "Fit the degree distribution (power law vs alternatives)",
            reason: "missing: no degree-distribution fit (power law vs alternatives) in the app or packages",
        },
        {
            step: 10,
            action: "Count motifs with z-scores against a null",
            reason: "missing: no motif counts or z-scores in the app or packages",
        },
        {
            step: 11,
            action: "Compute assortativity and the rich-club coefficient",
            reason: "missing: no assortativity or rich-club coefficient in the app or packages",
        },
        {
            step: 14,
            action: "Compare the observed graph with the null side by side",
            reason: "pending shared step compare-networks-side-by-side (missing)",
        },
    ],
    knownBugs: [],
};
