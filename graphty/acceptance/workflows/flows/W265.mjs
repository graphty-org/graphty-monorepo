/**
 * W265 Chemical Space, Activity Cliff and Scaffold Networks for SAR: compound similarity pairs
 * (fixtures/similarity-pairs.csv) with the repeated pair merged and self-pairs hidden, compound data
 * joined on (fixtures/compounds.csv), thresholded at 0.6, styled, laid out and analyzed. The walk
 * raises the threshold to 0.8 while watching density, then selects the largest component.
 *
 * Against the plan: step 13 is walked before step 3, so the Overview step 3 opens is still on screen
 * for the checks; the component it selects comes from the Components result, which raising the
 * threshold does not change, and the inspector's count of it is read inside step 13. While a filter
 * is on, the Overview shows only the counts showing, not their density (bug #11398). The runs'
 * color layers are switched off, so the pki_bin colors on the Everything layer show.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W265.
 */
import assert from "node:assert/strict";

import {
    applyLayout,
    bindStyle,
    csvRows,
    filterCard,
    fixIssues,
    hideSelfLoops,
    joinOntoNodes,
    look,
    runAlgorithm,
} from "../prepare-data.mjs";
import { hideRunLayers } from "../prepare-analysis.mjs";
import { editRangeCard, find, graphValues, place } from "../steps.mjs";

// the Find box rule that selects the largest component, worked out in prepare from the result
let largestRule = null;
// the pairs at tanimoto >= 0.8 that are not self-pairs (the repeated pair is below 0.8)
const AT_08 = csvRows("similarity-pairs.csv").filter((r) => r.tanimoto >= 0.8 && r.a !== r.b).length;
// how many compounds the largest component holds, worked out in prepare
let largestSize = null;

/**
 * The graph's Overview in the inspector.
 * @param page the page
 * @returns its locator
 */
const overviewOf = (page) => page.getByRole("group", { name: "Overview", exact: true });

export default {
    id: "W265",
    name: "Chemical Space, Activity Cliff and Scaffold Networks for SAR",
    data: "fixtures/similarity-pairs.csv (120 pairs over 40 compounds; 70 at tanimoto >= 0.6; one self-pair, one repeated pair) and fixtures/compounds.csv",

    async prepare(p) {
        await p.openFile("similarity-pairs.csv");
        await fixIssues(p, { "repeated-edge": "merge" });
        await hideSelfLoops(p, "No self-pairs");
        await joinOntoNodes(p, "compounds.csv", "id", ["pKi", "pki_bin", "smiles", "series", "scaffold"]);
        await filterCard(p, {
            name: "Similarity 0.6",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "range", attribute: "data.tanimoto", min: 0.6 } }],
        });
        await bindStyle(p, "node.color", "pki_bin");
        await bindStyle(p, "edge.style", { column: "band", values: { high: "solid", mid: "dash" } });
        await applyLayout(p, "force", { engine: "spring", options: { seed: 1 } });
        const components = await runAlgorithm(p, "components", "Connected components");
        const clustering = await runAlgorithm(p, "clustering-coefficient", "Clustering coefficient");
        const louvain = await runAlgorithm(p, "louvain", "Louvain");
        await hideRunLayers(p, [components, clustering, louvain]);
        [largestRule, largestSize] = await p.session((s, id) => {
            const path = s.results.path(id);
            const size = new Map();
            for (const n of s.data.nodes()) {
                const c = s.styles.valueAt({ node: n.id }, path);
                size.set(c, (size.get(c) ?? 0) + 1);
            }
            const [largest, count] = [...size.entries()].sort((a, b) => b[1] - a[1])[0];
            return [`= ${path} == \`${largest}\``, count];
        }, components);
    },

    async walk(u) {
        await u.step("13. Select one component to table it", async () => {
            await find(u, largestRule);
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("group", { name: "Summary", exact: true })
                .getByRole("group", { name: "Nodes", exact: true })
                .getByText(String(largestSize), { exact: true })
                .waitFor();
        });
        await u.step("3. Raise the similarity threshold while watching density", async () => {
            await editRangeCard(u, "Similarity 0.6", "tanimoto", { from: 0.8 });
            await u.key("Escape");
            // the graph's title is in the Graph place; the card's Edit left the Data place open
            await place(u, "Graph");
            await graphValues(u);
            await overviewOf(u.page)
                .getByRole("group", { name: "Edges showing", exact: true })
                .getByText(new RegExp(`^${AT_08} of `))
                .waitFor();
        });
    },

    checks: {
        "the card's count falls to the 0.8 pairs and the Overview's edges showing read them": async (g) => {
            // the similarity card, not the No self-pairs card that also counts edges and comes first
            const shown = await g.session((s) => {
                const card = s.visibility.conditions.find((c) => JSON.stringify(c.rule).includes("tanimoto"));
                return s.visibility.conditionCounts().find((c) => c.id === card?.id)?.edges?.matched;
            });
            assert.equal(shown, AT_08);
            const text = await overviewOf(g.page).innerText();
            assert.match(text, new RegExp(String.raw`Edges showing\s+${AT_08} of `), text);
        },
        "graphty-element's statistics of what is showing count the 0.8 pairs": async (g) => {
            const st = await g.session((s) => s.data.statistics({ scope: "visible" }));
            assert.equal(st.edgeCount, AT_08);
        },
        "the Overview showed the density of what is showing at 0.8": async (g) => {
            const density = await g.session((s) => s.data.statistics({ scope: "visible" }).density);
            const text = await overviewOf(g.page).innerText();
            const shown = /Density\s+([\d.]+)/.exec(text);
            assert.ok(shown, `no Density in the Overview: ${text}`);
            assert.ok(Math.abs(Number(shown[1]) - density) < 0.01, `${shown[1]} is ${density}`);
        },
        "the selection is the largest component's members (the inspector counted them in step 13)": async (g) => {
            const { selected, members } = await g.session((s) => {
                const path = s.results.path(s.runs.list().find((r) => r.algorithm === "components").id);
                const of = (id) => s.styles.valueAt({ node: id }, path);
                const sel = [...s.selection.nodes].map(String).sort();
                const c = of(sel[0]);
                return {
                    selected: sel,
                    members: s.data
                        .nodes()
                        .filter((n) => of(n.id) === c)
                        .map((n) => String(n.id))
                        .sort(),
                };
            });
            assert.deepEqual(selected, members);
            assert.equal(selected.length, largestSize);
        },
        "the selected compounds carry smiles and scaffold": async (g) =>
            assert.ok(
                await g.session((s) =>
                    s.selection.nodes.every((id) => s.data.node(id).smiles && s.data.node(id).scaffold),
                ),
            ),
        "node color follows pki_bin and edge dash follows band": async (g) => {
            const [nodes, colors] = [await g.session((s) => s.data.nodes()), await look(g, "node", "node.color")];
            const per = new Map();
            for (const n of nodes) per.set(n.pki_bin, (per.get(n.pki_bin) ?? new Set()).add(colors[n.id]));
            for (const c of per.values()) assert.equal(c.size, 1);
            const [edges, styles] = [await g.session((s) => s.data.edges()), await look(g, "edge", "edge.style")];
            for (const e of edges)
                assert.equal(styles[e.id], e.band === "high" ? "solid" : "dash", `${e.source}-${e.target}`);
        },
        "Components, Clustering coefficient and Louvain results exist": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    ["components", "clustering-coefficient", "louvain"].map(
                        (k) => s.runs.list().find((r) => r.algorithm === k)?.status,
                    ),
                ),
                ["succeeded", "succeeded", "succeeded"],
            ),
    },

    pending: [
        {
            step: 14,
            action: "Draw 2D structures on nodes",
            reason: "missing: capability molecule-structure-glyphs: no SMILES rendering",
        },
    ],
    knownBugs: [
        {
            check: "graphty-element's statistics of what is showing count the 0.8 pairs",
            bug: 11554,
        },
        {
            check: "the Overview showed the density of what is showing at 0.8",
            bug: 11398,
        },
    ],
};
