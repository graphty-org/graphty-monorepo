/**
 * W2036 Precedent Authority Ranking in a Court Citation Network: 40 decisions (1990 to 2020, three
 * court levels) and 90 citations (4 naming a decision not in the table, left out; 3 decisions
 * neither cite nor are cited); in-degree, PageRank and HITS rank them, a growing timeline window to
 * the end of 2010 reruns the results, decisions are placed in columns by level and sized by
 * PageRank. The walk sorts the Table by PageRank.
 *
 * Differences from the plan, from the source: the tables are loaded through graphty-element after
 * "Open a file" (load-tables-with-column-roles' own call, with unknown ends left out), and the
 * load's report is read before anything else loads; the timeline's "grow" mode is graphty-element's
 * "cumulative".
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W2036.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { applyLayout, bindStyle, csvRows, fixturePath, look, rises } from "../prepare-data.mjs";
import { runFor } from "../prepare-analysis.mjs";
import { table, tableSort } from "../steps.mjs";

const DECISIONS = csvRows("w2036-decisions.csv");
// a window holds up to, not including, its end: every decision of 2010 is inside
const UNTIL = "2011-01-01";

/** The citation load's report, read in the prepare. */
const seen = { report: null };

export default {
    id: "W2036",
    name: "Precedent Authority Ranking in a Court Citation Network",
    data: "fixtures/w2036-decisions.csv (40 decisions) and w2036-citations.csv (90 citations, 4 to unknown decisions)",

    async prepare(p) {
        await p.openFile("w2036-citations.csv");
        seen.report = await p.session(
            async (s, f) => {
                const config = {
                    nodeFile: new File([f.nodes], "w2036-decisions.csv"),
                    edgeFile: new File([f.edges], "w2036-citations.csv"),
                };
                const draft = await s.data.prepare({ config, name: "w2036-citations.csv" }, { guess: "values" });
                await draft.load({
                    mapping: {
                        nodes: { rowsAre: "nodes", key: "id", kind: "level", time: "date" },
                        edges: { rowsAre: "edges", source: "from", target: "to" },
                    },
                    unmatched: "leave-out",
                    directed: true,
                    mode: "replace",
                });
                await s.config.set({ data: { directed: true } });
                const r = s.data.lastImport();
                return { edges: r.counts.edges, unmatched: r.unmatched.rows };
            },
            {
                nodes: readFileSync(fixturePath("w2036-decisions.csv"), "utf8"),
                edges: readFileSync(fixturePath("w2036-citations.csv"), "utf8"),
            },
        );
        // The date column becomes the time field before anything runs: making it a date column is a
        // data change, which leaves a finished run out of date for a reason no window move re-runs.
        await p.session(async (s) => {
            await s.time.setField({ nodes: { start: "data.date" } }, { asDates: true });
            await s.time.setSettings({ step: "year", mode: "cumulative", results: "rerun" });
        });
        await runFor(p, "degree", "Degree", { direction: "in" });
        const pagerank = await runFor(p, "pagerank", "PageRank");
        await runFor(p, "hits", "HITS");
        // The window opens to 2000, then grows to the end of 2010. A seek waits for the re-runs its
        // move starts (a window set alone does not), so the checks read the re-run results.
        await p.session(async (s, until) => {
            await s.time.window({ from: "1990-01-01", to: "2000-01-01" });
            await s.time.seek(Date.parse(until));
        }, UNTIL);
        await applyLayout(p, "layers", { options: { groupBy: "level" } });
        await bindStyle(p, "node.size", { run: pagerank, field: "value" });
    },

    async walk(u) {
        await u.step("1. Read the ranked table", async () => {
            await table(u, "Nodes");
            await tableSort(u, "PageRank", "descending");
        });
    },

    checks: {
        "the Table's first 5 rows are the 5 decisions of highest PageRank": async (g) => {
            const top = await g.session((s) => {
                const r = s.results.get(s.runs.list().find((x) => x.algorithm === "pagerank").id);
                return s.data
                    .nodes()
                    .filter((n) => typeof r.node(n.id)?.value === "number")
                    .sort((a, b) => r.node(b.id).value - r.node(a.id).value)
                    .slice(0, 6)
                    .map((n) => [String(n.id), r.node(n.id).value]);
            });
            assert.notEqual(top[4][1], top[5][1], "no tie at the fifth row");
            const rows = await g.page.getByRole("region", { name: "Table" }).getByRole("row").allInnerTexts();
            const ids = rows.map((text) => /\bD\d\d\b/.exec(text)?.[0]).filter(Boolean);
            assert.deepEqual(
                ids.slice(0, 5),
                top.slice(0, 5).map(([id]) => id),
            );
        },
        "the load left out the 4 citations to unknown decisions": async () =>
            assert.deepEqual(seen.report, { edges: 86, unmatched: 4 }),
        "3 decisions are isolated": async (g) =>
            assert.equal(await g.session((s) => s.data.statistics({ scope: "all" }).components.isolatedCount), 3),
        "PageRank, HITS and in-degree exist, each record naming its algorithm and settings": async (g) => {
            const records = await g.session((s) =>
                Object.fromEntries(s.runs.list().map((r) => [r.algorithm, JSON.stringify(s.runs.get(r.id).record)])),
            );
            assert.deepEqual(Object.keys(records).sort(), ["degree", "hits", "pagerank"]);
            assert.match(records.degree, /"direction":"in"/);
        },
        "with the window grown to 2010, PageRank covers only decisions dated by then": async (g) => {
            const covered = await g.session((s) => {
                const r = s.results.get(s.runs.list().find((x) => x.algorithm === "pagerank").id);
                return s.data
                    .nodes()
                    .filter((n) => typeof r.node(n.id)?.value === "number")
                    .map((n) => String(n.id))
                    .sort();
            });
            const want = DECISIONS.filter((d) => d.date < UNTIL)
                .map((d) => d.id)
                .sort();
            assert.deepEqual(covered, want);
        },
        "node size follows PageRank": async (g) => {
            const sizes = await look(g, "node", "node.size");
            const records = await g.session((s) => {
                const r = s.results.get(s.runs.list().find((x) => x.algorithm === "pagerank").id);
                return s.data.nodes().map((n) => ({ id: n.id, rank: r.node(n.id)?.value }));
            });
            rises(records, sizes, (r) => r.rank, "node size by PageRank");
        },
    },

    pending: [],
    // graphty-element issue #11098: a rerun on a window move reads the whole graph, so PageRank
    // covers every decision, not only those dated by the end of 2010
    knownBugs: [{ check: "with the window grown to 2010, PageRank covers only decisions dated by then", bug: 11098 }],
};
