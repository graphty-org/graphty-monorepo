/**
 * W140 Build and Mine a Biomedical Knowledge Graph: a researcher loads a KGX node and edge table,
 * splits the pipe-separated categories into category nodes, settles the unknown ends and repeated
 * edges, finds the paths from a compound to a disease, predicts links and marks the imported
 * predicted edges. The walk shows the legend. Searching typed metapaths is pending.
 *
 * Differences from the plan, each because of the app as built:
 *  - the plan opens a project fixture made from the two tables; the test loads the same tables
 *    through the element after opening the edge file (load-tables-with-column-roles' own call);
 *  - splitting the category column into category nodes (split-a-multi-value-column, "Node per
 *    category") runs only under the source-steps experiment (`--features source-steps`), and under
 *    that experiment graphty-element refuses the fixes for unknown ends and repeated edges the plan
 *    prepares before it (each writes records); no one run can prepare both, so the split is listed
 *    as pending and not prepared;
 *  - the plan's legend check names a link prediction "In a pair" entry, but graphty-element paints
 *    no layer for a link prediction run by design (a predicted link is an edge that does not exist
 *    yet: graphty-element/src/algorithms/LinkPredictionAlgorithm.ts), so the legend has no entry
 *    for it; the check reads the categories and the Predicted dashed-line entry instead, and the
 *    20 pairs are read from the run's result.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W140.
 */
import assert from "node:assert/strict";

import { canvasTool } from "../steps.mjs";
import { bind, loadTables, run } from "../fixtures/prepared-state.mjs";

export default {
    id: "W140",
    name: "Build and Mine a Biomedical Knowledge Graph",
    data: "fixtures/kgx-nodes.tsv (2,400 nodes) and fixtures/kgx-edges.tsv (9,000 edges)",

    async prepare(p) {
        await p.openFile("kgx-edges.tsv");
        await loadTables(
            p,
            "kgx-nodes.tsv",
            "kgx-edges.tsv",
            { key: "id", source: "subject", target: "object" },
            { directed: true },
        );
        await p.session(async (s) => {
            // fix-a-data-issue: each issue's offered fix
            for (const issue of s.data.issues()) if (issue.fixes.length > 0) await s.data.fix(issue, issue.fixes[0]);
            await s.selection.apply({ nodes: ["CHEBI:1"] }, "replace", { cause: "user" });
        });
        await run(p, "shortest-path", "Shortest path", { source: "CHEBI:1", target: "DOID:1", direction: "out" });
        await p.session((s) => s.selection.apply({ nodes: ["CHEBI:1", "DOID:1"] }, "replace", { cause: "user" }));
        await run(p, "all-paths", "Every route", { source: "CHEBI:1", target: "DOID:1", maxLength: 3 });
        await run(p, "link-prediction", "Link prediction", { method: "adamic-adar", topK: 20 });
        await p.session((s) =>
            s.styles.add({
                name: "Predicted",
                target: "edge",
                selector: { match: "expression", where: "data.predicated == `true`" },
                set: { "edge.style": "dash" },
            }),
        );
        await bind(p, { channel: "node.color", column: "category" });
    },

    async walk(u) {
        await u.step("11. Show the legend of categories", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    checks: {
        "the legend lists the categories and the Predicted dashed-line entry": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const text = await region.innerText();
            for (const c of ["biolink:ChemicalEntity", "biolink:Disease"])
                assert.ok(text.includes(c), `${c} in the legend: ${text}`);
            // the predicted edges' dashed line is keyed too
            assert.match(text, /Edge line: Predicted/);
        },
        "the shortest path is CHEBI:1, GENE:1, DOID:1": async (g) => {
            const on = await g.session((s) => {
                const result = s.results.get(s.runs.list().find((r) => r.algorithm === "shortest-path").id);
                return s.data
                    .nodes()
                    .filter((n) => result.node(n.id)?.onPath === true)
                    .sort((a, b) => result.node(a.id).order - result.node(b.id).order)
                    .map((n) => String(n.id));
            });
            assert.deepEqual(on, ["CHEBI:1", "GENE:1", "DOID:1"]);
        },
        "Every route finds the two routes of 3 or fewer between CHEBI:1 and DOID:1": async (g) => {
            const r = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "all-paths");
                const result = s.results.get(run.id);
                return {
                    status: run.status,
                    paths: result?.graph.paths?.length,
                    complete: result?.graph.complete,
                };
            });
            assert.deepEqual(r, { status: "succeeded", paths: 2, complete: true });
        },
        "Link prediction scored 20 pairs": async (g) => {
            const r = await g.session((s) => {
                const run = s.runs.list().find((x) => x.algorithm === "link-prediction");
                return { status: run.status, pairs: s.results.get(run.id)?.graph.pairs?.length };
            });
            assert.deepEqual(r, { status: "succeeded", pairs: 20 });
        },
        "exactly the imported predicted edges are dashed": async (g) => {
            const wrong = await g.session((s) =>
                s.data
                    .edges()
                    .filter(
                        (e) =>
                            (s.styles.explain({ edge: e.id }).merged["edge.style"] === "dash") !==
                            (e.predicated === true || e.predicated === "true"),
                    )
                    .map((e) => e.id),
            );
            assert.deepEqual(wrong.slice(0, 5), []);
        },
    },

    pending: [
        {
            step: "prepared",
            action: "Prepared shared step split-a-multi-value-column: one node per category value",
            reason: "the split (data.extract) runs only under the source-steps experiment, and under that experiment graphty-element refuses the plan's earlier fix-a-data-issue fixes, which write records (leave-out on unknown ends: graphty-element/src/session/issues.ts, refused by data.ts send / refuseUnderSteps): no one run can prepare both",
        },
        {
            step: 8,
            action: "Search typed metapaths (Compound-binds-Gene-associates-Disease) with per-pattern counts",
            reason: "missing capability metapath-search: Every route cannot restrict paths to a type sequence",
        },
    ],
    knownBugs: [],
};
