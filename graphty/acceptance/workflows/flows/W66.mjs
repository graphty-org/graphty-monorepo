/**
 * W66 Prioritizing Contacts and Places by Network Position: people and the places they met, with
 * Degree, Betweenness and Louvain already run. A responder reads the top places by betweenness and
 * ranks people and places in one table for the briefing.
 *
 * The plant: venue V3 is the only link between two groups of people that share no direct contact,
 * so it has the highest betweenness; p12 has the highest degree.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W66.
 */
import assert from "node:assert/strict";

import { loadTables, runAlgorithm } from "../prepare-data.mjs";
import { openResult, table, tableColumns, tableSort } from "../steps.mjs";

/**
 * The Table's Nodes grid as a reader sees it: the header's cell texts and each shown row's cell texts.
 * @param g the readers
 * @returns the header and the rows
 */
async function readGrid(g) {
    const grid = g.page.getByRole("region", { name: "Table" }).getByRole("grid", { name: "Nodes" });
    // header cells are <th> elements whose columnheader role is implicit, so they are matched by tag
    const cells = (row) => row.locator("th, td").allInnerTexts();
    const rows = await grid.getByRole("row").all();
    const [header, ...body] = await Promise.all(rows.map(async (r) => (await cells(r)).map((t) => t.trim())));
    return { header, rows: body };
}

export default {
    id: "W66",
    name: "Prioritizing Contacts and Places by Network Position",
    data: "fixtures/contacts-nodes.csv (40 people, 6 places) and fixtures/contacts-places.csv",

    async prepare(p) {
        await loadTables(p, {
            nodes: "contacts-nodes.csv",
            edges: "contacts-places.csv",
            roles: { nodes: { key: "id" }, edges: { source: { column: "source" }, target: { column: "target" } } },
            directed: false,
        });
        await runAlgorithm(p, "degree", "Degree");
        await runAlgorithm(p, "betweenness", "Betweenness");
        await runAlgorithm(p, "louvain", "Louvain");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [46, 67]);
    },

    async walk(u) {
        await u.step("1. Read the top places by betweenness", () => openResult(u, "Betweenness"));
        await u.step("2. Rank people and places in one table with their measures and status", async () => {
            await table(u, "Nodes");
            await tableColumns(u, ["Degree", "Betweenness", "Louvain", "test_status"]);
            await tableSort(u, "Betweenness", "descending");
        });
    },

    checks: {
        "V3 is first in the Top 10 and in the Betweenness result": async (g) => {
            const top = g.page.getByRole("group", { name: "Top 10" }).getByRole("button");
            assert.match(await top.first().innerText(), /^V3\b/);
            const best = await g.session((s) => {
                const result = s.results.get(s.runs.list().find((r) => r.algorithm === "betweenness").id);
                return s.data.nodes().toSorted((a, b) => result.node(b.id).value - result.node(a.id).value)[0].id;
            });
            assert.equal(best, "V3");
        },
        "the Table sorted by Betweenness starts with V3, each row with its community group": async (g) => {
            const { header, rows } = await readGrid(g);
            const column = (name) => header.findIndex((h) => h.endsWith(name));
            for (const name of ["Degree", "Betweenness", "Louvain", "test_status"])
                assert.ok(column(name) >= 0, `no ${name} column in ${JSON.stringify(header)}`);
            assert.ok(rows.length > 1, "the Table shows rows");
            assert.match(rows[0][0], /^V3\b/);
            const louvain = column("Louvain");
            for (const row of rows) assert.notEqual(row[louvain] ?? "", "", `no group on ${row[0]}`);
        },
        "p12's row shows the highest Degree in the Table": async (g) => {
            const { header, rows } = await readGrid(g);
            const degree = header.findIndex((h) => h.endsWith("Degree"));
            const value = (row) => Number(row[degree]);
            const p12 = rows.find((row) => /^p12\b/.test(row[0]));
            assert.ok(p12, "p12's row is shown");
            assert.equal(value(p12), Math.max(...rows.map((row) => value(row))));
        },
        "p12 carries the highest degree, and every node has all three results": async (g) => {
            const st = await g.session((s) => {
                const of = (key) => s.results.get(s.runs.list().find((r) => r.algorithm === key).id);
                const [degree, betweenness, louvain] = ["degree", "betweenness", "louvain"].map((key) => of(key));
                const nodes = s.data.nodes();
                return {
                    top: nodes.toSorted((a, b) => degree.node(b.id).value - degree.node(a.id).value)[0].id,
                    missing: nodes.filter(
                        (n) =>
                            degree.node(n.id)?.value === undefined ||
                            betweenness.node(n.id)?.value === undefined ||
                            louvain.node(n.id) === undefined,
                    ).length,
                };
            });
            assert.deepEqual(st, { top: "p12", missing: 0 });
        },
    },

    pending: [
        {
            step: 3,
            action: "Derive person-to-person edges from overlapping critical periods",
            reason: "interval-overlap-edges (missing)",
        },
        {
            step: 4,
            action: "Split one apparent outbreak into concurrent lineages using sequence data",
            reason: "multiplex-relations (no combine rule across relation types)",
        },
        {
            step: 5,
            action: "Hide names on screen when sharing the briefing",
            reason: "de-identified-display (missing display mode)",
        },
    ],
    knownBugs: [],
};
