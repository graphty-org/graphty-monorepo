/**
 * W3102 Metabolite List to a Knowledge-Driven Metabolite, Gene and Disease Network: a knowledge
 * network of metabolites, genes and diseases (Kind declared), the six seed metabolites found and
 * kept with their direct neighbors, Connected components, Degree and Betweenness computed, node
 * shape by kind, size by Degree and color by Betweenness, and the shortest path from the first seed
 * to a disease in its subnetwork. The walk browses the subnetwork rich in the TCA cycle: its
 * Summary Size (which selects its members) and its Over-represented values. Mapping pasted names to
 * ids, gene-set enrichment, database pages and SIF export are pending.
 *
 * The plan's step 2 also says clicking the group row only opens the group without selecting. Checks
 * read only the end state, after Size has changed the selection, so that half is not checked here;
 * in the source the group row only sets what the inspector shows (graphty/src/workspace/inspector/
 * RunValues.tsx, the Sizes rows' onClick).
 *
 * The deliverable's last clause (a pasted name list selected, then kept with "Is in Selected") would
 * replace the seed neighborhood this test checks, so it is not prepared here; selecting and keeping
 * the selection are their own shared steps.
 *
 * Data: fixtures/metab-nodes.csv (60 nodes; seeds n01-n03 in the TCA cycle, n04-n06 in the urea
 * cycle) and fixtures/metab-edges.csv (90 edges; the seeds' neighborhoods are two separate
 * subnetworks of 15 and 13 nodes), built into fixtures/metabolites.graphty.json by
 * fixtures/build-law-genealogy-evidence-projects.mjs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W3102.
 */
import assert from "node:assert/strict";

import { bind, run } from "../fixtures/prepared-state.mjs";
import { csvRows, latestPath } from "../prepare-data.mjs";
import { place } from "../steps.mjs";

const SEEDS = ["n01", "n02", "n03", "n04", "n05", "n06"];
/** The seeds and their direct neighbors, worked out from the edge table. */
const AROUND = (() => {
    const out = new Set(SEEDS);
    for (const { from, to } of csvRows("metab-edges.csv")) {
        if (SEEDS.includes(from)) out.add(to);
        if (SEEDS.includes(to)) out.add(from);
    }
    return [...out].sort();
})();
/** The runs' ids and the rank of the TCA subnetwork's group, set in the prepare. */
const RUNS = {};

export default {
    id: "W3102",
    name: "Metabolite List to a Knowledge-Driven Metabolite, Gene and Disease Network",
    data: "fixtures/metabolites.graphty.json: 60 metabolites, genes and diseases (6 seeds), 90 edges",

    async prepare(p) {
        await p.openProject("metabolites.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [60, 90]);
        await p.session(async (s) => {
            // find-a-node "= seed is yes", then the matches selected
            const seeds = s.data
                .nodes()
                .filter((n) => n.seed === "yes")
                .map((n) => n.id);
            await s.selection.apply({ nodes: seeds }, "replace", { cause: "user" });
            await s.visibility.addCondition({
                effect: "keep",
                name: "Seeds and neighbors",
                rule: { kind: "neighborhood", seeds, depth: 1 },
            });
        });
        RUNS.components = await run(p, "components", "Connected components");
        RUNS.degree = await run(p, "degree", "Degree");
        RUNS.betweenness = await run(p, "betweenness", "Betweenness");
        await bind(p, { channel: "node.shape", column: "kind" });
        await bind(p, { channel: "node.size", run: RUNS.degree, field: "value" });
        await bind(p, { channel: "node.color", run: RUNS.betweenness, field: "value" });
        await run(p, "shortest-path", "Shortest path", { source: "n01", target: "n18" });
        RUNS.rank = await p.session((s, id) => {
            const group = s.results.get(id).node("n01").group;
            return s.runs
                .get(id)
                .result.summary()
                .groups.find((x) => x.group === group).rank;
        }, RUNS.components);
    },

    async walk(u) {
        const inspector = u.page.getByRole("complementary", { name: "Inspector" });
        await u.step("2. Open the subnetwork rich in the TCA cycle", async () => {
            await place(u, "Data");
            await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
            await u.page
                .getByRole("list", { name: "Results" })
                .getByRole("button", { name: /^Connected components/ })
                .click();
            await inspector.getByRole("tab", { name: "Values", exact: true }).click();
            await inspector.getByRole("button", { name: new RegExp(String.raw`^Group ${RUNS.rank}\b`) }).click();
            await inspector.getByRole("button", { name: /^Size\b/ }).click();
        });
        await u.step("3. Read the enriched pathways of that subnetwork", () =>
            inspector.getByRole("group", { name: "Over-represented" }).waitFor(),
        );
    },

    checks: {
        "Size selected exactly the TCA subnetwork's members": async (g) => {
            const r = await g.session((s, id) => {
                const res = s.results.get(id);
                const group = res.node("n01").group;
                return {
                    members: s.data
                        .nodes({ scope: "visible" })
                        .filter((n) => res.node(n.id)?.group === group)
                        .map((n) => String(n.id))
                        .sort(),
                    selected: s.selection.nodes.map(String).sort(),
                };
            }, RUNS.components);
            assert.equal(r.members.length, 15);
            assert.deepEqual(r.selected, r.members);
        },
        "Over-represented lists the pathway TCA cycle": async (g) => {
            const text = await g.page.getByRole("group", { name: "Over-represented" }).innerText();
            assert.match(text, /pathway: TCA cycle/, text);
        },
        "the shown nodes are the 6 seeds and their neighbors": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .map((n) => String(n.id))
                        .sort(),
                ),
                AROUND,
            ),
        "node shape follows kind, size the Degree result and color the Betweenness result": async (g) => {
            const encode = await g.session(
                (s) => s.styles.list().find((l) => l.name === "Everything" && l.target === "node").encode,
            );
            assert.match(JSON.stringify(encode["node.shape"]), /kind/);
            assert.ok(JSON.stringify(encode["node.size"]).includes(RUNS.degree));
            assert.ok(JSON.stringify(encode["node.color"]).includes(RUNS.betweenness));
        },
        "the shortest path runs from seed n01 to the disease n18, its nodes in order": async (g) => {
            const path = await latestPath(g);
            assert.equal(path.nodes[0], "n01");
            assert.equal(path.nodes.at(-1), "n18");
            assert.ok(path.nodes.length >= 2);
        },
    },

    pending: [
        {
            step: 1,
            action: "Paste a metabolite list and map names to HMDB or KEGG ids",
            reason: "pending shared step map-identifiers (missing)",
        },
        {
            step: 4,
            action: "Enrich against GMT gene sets with adjusted p-values",
            reason: "missing: Over-represented reads node columns only (gene-set-enrichment partial)",
        },
        { step: 5, action: "Open a node's database page", reason: "missing capability item-link-out" },
        {
            step: 6,
            action: "Export subnetworks as SIF",
            reason: "missing: no SIF writer (GraphML export is covered by export-data)",
        },
    ],
    knownBugs: [
        // Connected components paints each group with its own layer, so the group row opens that
        // layer instead of the group, and the layer has no Size row and no Over-represented section
        { step: "2. Open the subnetwork rich in the TCA cycle", bug: 11089 },
    ],
};
