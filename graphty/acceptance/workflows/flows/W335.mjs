/**
 * W335 Citation Census of a Work's Citing Literature by Field and Period: the keywords of the works
 * citing a paper, drawn on a fixed base map. Prepared: the keyword table (with x / y, so the graph
 * opens on Keep positions) and the co-occurrence table loaded, the 6 rows naming a keyword the
 * table lacks left out and listed in the load report, a card keeping the keywords with total 5 or
 * more, Leiden run and node color by mean year. The walk shows the legend. Retrieving the citing
 * works, the field-by-period crosstab and attaching the method record to the figure are missing.
 *
 * Data: fixtures/citing-keyword-nodes.csv (kw001..kw120 in 5 fields; kw001..kw030 have total under
 * 5; mean_year from 2012 on kw001 to 2024 on kw120) and fixtures/citing-keywords.csv (400 rows, 6
 * naming kw900..kw905).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W335.
 */
import assert from "node:assert/strict";

import { legendNames, runFor, showLegend } from "../prepare-analysis.mjs";
import { bindStyle, legendShows } from "../prepare-data.mjs";
import { card, loadWithRoles, looks, rowsOf, shown } from "../fixtures/process-map-state.mjs";

const NODES = rowsOf("citing-keyword-nodes.csv");
const KEPT = NODES.filter((r) => Number(r.total) >= 5)
    .map((r) => r.id)
    .sort();
// the load report's unmatched rows and the unknown-end issues left, read right after the load
let leftOut = null;

export default {
    id: "W335",
    name: "Citation Census of a Work's Citing Literature by Field and Period",
    data: "fixtures/citing-keyword-nodes.csv (120 keywords; Key id, X x, Y y) and fixtures/citing-keywords.csv (From keyword_a, To keyword_b, Weight count), undirected, unmatched ends left out",

    async prepare(p) {
        await p.openFile("citing-keywords.csv");
        await loadWithRoles(p, {
            nodes: "citing-keyword-nodes.csv",
            edges: "citing-keywords.csv",
            node: { key: "id" },
            edge: { source: "keyword_a", target: "keyword_b", weight: "count" },
            directed: false,
            unmatched: "leave-out",
            positions: { x: "x", y: "y" },
        });
        // fix-a-data-issue, read only: with unmatched "leave-out" the load makes no node for an
        // unknown end, so data.issues() raises no unknown-end issue (graphty-element issues.ts:
        // unknown-end is for nodes the load made); the left-out rows are listed in the load report
        leftOut = await p.session((s) => {
            const report = s.data.lastImport();
            return {
                rows: report.unmatched.rows,
                ids: (report.rows?.unmatched ?? [])
                    .filter((r) => r.reason.code === "unknown-end")
                    .flatMap((r) => r.reason.params.ids)
                    .sort(),
                issues: s.data.issues().filter((i) => i.code === "unknown-end").length,
            };
        });
        await card(p, "Total 5 or more", "nodes", [
            { op: "keep", rule: { kind: "range", attribute: "data.total", min: 5 } },
        ]);
        await runFor(p, "leiden", "Leiden");
        await bindStyle(p, "node.color", "mean_year");
        assert.deepEqual(
            await p.session((s) => s.data.count({ scope: "graph" })),
            { nodes: 120, edges: 394 },
            "the 6 rows to unknown keywords are left out",
        );
    },

    async walk(u) {
        await u.step("10. Show the legend", () => showLegend(u));
    },

    checks: {
        "the keywords sit at the file's x / y, on Keep positions": async (g) => {
            const r = await g.session((s) => ({
                layout: s.layout.id,
                at: Object.fromEntries(
                    // every keyword, the ones the Total 5 or more card hides too
                    s.data.nodes({ scope: "graph" }).map((n) => {
                        const at = s.positions.get(n.id);
                        return [n.id, at ? [at.x, at.y] : null];
                    }),
                ),
            }));
            assert.equal(r.layout, "fixed");
            for (const n of NODES) assert.deepEqual(r.at[n.id]?.map(Number), [Number(n.x), Number(n.y)], n.id);
        },
        "the shown keywords are exactly those with total 5 or more": async (g) =>
            assert.deepEqual(await shown(g), KEPT),
        "the earliest and the latest mean year are drawn in different colors": async (g) => {
            const color = await looks(g, "node", "node.color");
            assert.notEqual(color.kw001, color.kw120, `${color.kw001} vs ${color.kw120}`);
        },
        "the legend card shows the mean_year ramp from 2012 to 2024": async (g) => {
            await legendShows(g, [["node.color", "mean_year"]]);
            // the legend writes numbers with digit grouping: the year 2012 reads "2,012"
            await legendNames(g, ["mean_year", "2,012", "2,024"]);
        },
        "the 6 rows naming unknown keywords were listed in the load report and left out": async () =>
            assert.deepEqual(leftOut, {
                rows: 6,
                ids: ["kw900", "kw901", "kw902", "kw903", "kw904", "kw905"],
                issues: 0,
            }),
    },

    pending: [
        {
            step: 1,
            action: "Retrieve citing works from OpenAlex or a Web of Science / Scopus export",
            reason: "bibliographic-record-import missing: no bibliographic reader",
        },
        {
            step: 9,
            action: "Read the field-by-period counts",
            reason: "statistics-panel partial: the app shows no field-by-period crosstab; the selection summary gives only per-attribute counts",
        },
        {
            step: 11,
            action: "Attach the method record (query, date, thresholds) to the exported figure",
            reason: "export-image partial: the image export has a legend corner but no method text; the report export carries run methods, not the bibliographic query",
        },
    ],
    knownBugs: [],
};
