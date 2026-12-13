/**
 * W133 Debug an Agent's Temporal Memory Graph: an engineer checks what an agent's memory held to
 * be true on one day: Alice's facts with their valid times, the window at that day, expired facts
 * dashed, the path from Alice to the episode that mentions her. The walk lists Alice's facts in
 * the table sorted by valid time. A second time axis (when a fact was recorded) is pending.
 *
 * The plan opens a project fixture made from the two tables; the test loads the same tables
 * through the element after opening the facts file (load-tables-with-column-roles' own call).
 * The plan's table step switches Records to All, expecting the time window to have hidden the
 * Globex fact; the window hides nothing (common.json, move-the-timeline-window), so the Shown
 * records (Alice's neighborhood) already list every fact of Alice's, while All would list all 300
 * facts, of which the table draws only the rows in view. The walk keeps Shown.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W133.
 */
import assert from "node:assert/strict";

import { loadTables, run } from "../fixtures/prepared-state.mjs";
import { table, tableSort } from "../steps.mjs";

export default {
    id: "W133",
    name: "Debug an Agent's Temporal Memory Graph",
    data: "fixtures/memory-nodes.csv (150) and fixtures/memory-facts.csv (300 facts, directed)",

    async prepare(p) {
        await p.openFile("memory-facts.csv");
        await loadTables(
            p,
            "memory-nodes.csv",
            "memory-facts.csv",
            { key: "id", source: "from", target: "to" },
            { directed: true },
        );
        // find-a-node: Alice
        await p.session((s) => s.selection.apply({ nodes: ["N-001"] }, "replace", { cause: "user" }));
        // find-a-path: Alice to the episode, before the filter and the window (a run reads the working graph)
        await run(p, "shortest-path", "Shortest path", { source: "N-001", target: "E-0042", direction: "all" });
        await p.session(async (s) => {
            // filter-to-a-neighborhood: Alice and her neighbors
            await s.visibility.addCondition({
                effect: "keep",
                name: "Around Alice",
                rule: { kind: "neighborhood", seeds: ["N-001"], depth: 1 },
            });
            // declare-a-field-role: a fact is valid from valid_at until invalid_at
            await s.time.setField({ edges: { start: "valid_at", end: "invalid_at" } }, { asDates: true });
            // move-the-timeline-window: the day T
            await s.time.window({ from: s.time.parse("2024-03-01"), to: s.time.parse("2024-03-01T23:59") });
            // add-a-style-layer-with-a-condition: expired facts dashed
            await s.styles.add({
                name: "Expired facts",
                target: "edge",
                selector: { match: "expression", where: "data.invalid_at != null && data.invalid_at != ''" },
                set: { "edge.style": "dash" },
            });
        });
    },

    async walk(u) {
        await u.step("4. List Alice's facts ordered by valid time", async () => {
            // the toolbar's Table only when the dock is not already open: opening the facts file
            // can leave it open, and Table (or Shift+T) would then close it
            await table(u, "Edges");
            await tableSort(u, "valid_at", "ascending");
        });
    },

    checks: {
        "the table lists facts by valid time, Acme's before Globex's": async (g) => {
            const grid = g.page.getByRole("grid", { name: "Edges" });
            const rows = await grid.getByRole("row").allInnerTexts();
            // the valid_at cells: a time column is drawn as a date ("Jan 10, 2024"), while the text
            // columns beside it (invalid_at, created_at) keep their ISO text, so read that column only
            const headers = await grid.getByRole("columnheader").allInnerTexts();
            const column = headers.findIndex((h) => h.trim().split(/\s+/).includes("valid_at"));
            assert.ok(column >= 0, `a valid_at column in ${JSON.stringify(headers)}`);
            const cells = [];
            for (const row of await grid.getByRole("row").all()) {
                const texts = await row.locator('[role="rowheader"], [role="gridcell"]').allInnerTexts();
                if (texts.length > column) cells.push(texts[column]);
            }
            const dates = cells.map((c) => Date.parse(c));
            assert.ok(
                dates.length > 1 && dates.every((d) => Number.isFinite(d)),
                `valid_at cells: ${JSON.stringify(cells)}`,
            );
            for (let i = 1; i < dates.length; i++)
                assert.ok(dates[i] >= dates[i - 1], `${cells[i - 1]} then ${cells[i]}`);
            const acme = rows.findIndex((r) => r.includes("Alice WORKS_AT Acme"));
            const globex = rows.findIndex((r) => r.includes("Alice WORKS_AT Globex"));
            assert.ok(acme >= 0 && globex >= 0 && acme < globex, `Acme at ${acme}, Globex at ${globex}`);
        },
        "on 2024-03-01 the window holds the facts valid that day: Acme's, not Globex's": async (g) => {
            // the window hides nothing (common.json, move-the-timeline-window): read what it holds
            const r = await g.session((s) => {
                const from = s.time.parse("2024-03-01");
                const to = s.time.parse("2024-03-01T23:59");
                const valid = (e) =>
                    s.time.parse(String(e.valid_at)) <= to &&
                    (!e.invalid_at || s.time.parse(String(e.invalid_at)) > from);
                const fact = (id) => s.data.edges().find((e) => e.fact_id === id);
                return {
                    inside: s.time.inside.edges,
                    valid: s.data.edges().filter((e) => valid(e)).length,
                    f1: valid(fact("F-1")),
                    f2: valid(fact("F-2")),
                };
            });
            assert.deepEqual([r.f1, r.f2], [true, false]);
            assert.equal(r.inside, r.valid);
        },
        "the Acme fact is dashed and the Globex fact is not": async (g) => {
            const look = await g.session((s) => {
                const style = (id) =>
                    s.styles.explain({ edge: s.data.edges().find((e) => e.fact_id === id).id }).merged["edge.style"];
                return [style("F-1"), style("F-2")];
            });
            assert.equal(look[0], "dash");
            assert.notEqual(look[1], "dash");
        },
        "the Acme fact ends when the Globex fact starts": async (g) => {
            // the time field's start (valid_at) became a date column, its end (invalid_at) keeps its
            // text: compare the instants both name, read the way the field reads them
            const [ends, starts] = await g.session((s) => {
                const [f1, f2] = ["F-1", "F-2"].map((id) => s.data.edges().find((e) => e.fact_id === id));
                return [
                    { text: String(f1.invalid_at), at: s.time.parse(String(f1.invalid_at)) },
                    { text: String(f2.valid_at), at: s.time.parse(String(f2.valid_at)) },
                ];
            });
            assert.ok(Number.isFinite(ends.at), JSON.stringify(ends));
            assert.equal(ends.at, starts.at, `${ends.text} vs ${starts.text}`);
        },
        "the shortest path runs Alice, then the episode that mentions her": async (g) => {
            const on = await g.session((s) => {
                // results.get takes the run's id, not the algorithm's
                const result = s.results.get(s.runs.list().find((r) => r.algorithm === "shortest-path").id);
                return s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => result.node(n.id)?.onPath === true)
                    .map((n) => String(n.id))
                    .sort();
            });
            assert.deepEqual(on, ["E-0042", "N-001"]);
        },
    },

    pending: [
        {
            step: 7,
            action: "Also require that the fact was recorded before T (second time axis)",
            reason: "missing capability temporal-validity: no second time axis",
        },
    ],
    knownBugs: [],
};
