/**
 * W121 Allocating Traced Funds Under a Tracing Rule: an examiner builds the transaction graph a
 * tracing rule would allocate over (dated transactions with their bank-statement page, laid out
 * left to right in time order, widths by amount, a checkpoint note). The allocation itself, the
 * flow-of-funds diagram and the two-rule comparison are missing, so every step of this workflow's
 * own is pending and the test proves only the traceable graph it would start from.
 *
 * The plan opens a project fixture made from the two tables; the test loads the same two tables
 * through the element after opening the transactions file (load-tables-with-column-roles' own
 * prepared-state call), which gives the same graph without a builder.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W121.
 */
import assert from "node:assert/strict";

import { bind, loadTables } from "../fixtures/prepared-state.mjs";

export default {
    id: "W121",
    name: "Allocating Traced Funds Under a Tracing Rule",
    data: "fixtures/funds-accounts.csv (12 accounts) and fixtures/funds-transactions.csv (30 transactions), directed",

    async prepare(p) {
        await p.openFile("funds-transactions.csv");
        await loadTables(
            p,
            "funds-accounts.csv",
            "funds-transactions.csv",
            { key: "id", source: "from_account", target: "to_account", weight: "amount" },
            { directed: true },
        );
        await p.session(async (s) => {
            // declare-a-field-role: the transactions' dates
            await s.time.setField({ edges: { start: "date" } }, { asDates: true });
            // find-a-node: ACC01 selected
            await s.selection.apply({ nodes: ["ACC01"] }, "replace", { cause: "user" });
            // apply-a-layout: Layered, left to right
            await s.layout.set("graphviz-dot", { options: { rankdir: "LR" } });
            await s.layout.settle();
        });
        await bind(p, { channel: "edge.width", column: "amount" });
        await p.session((s) =>
            s.notes.add({
                text: "LIBR checkpoint: lowest intermediate balance 8,000 on 2024-02-10",
                tags: ["checkpoint"],
                targets: [{ node: "ACC05" }],
            }),
        );
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [12, 30],
            "the two tables load as 12 accounts and 30 transactions",
        );
    },

    // every step of this workflow's own is pending
    async walk() {},

    checks: {
        "every transaction carries its amount, date, statement file and page": async (g) => {
            const missing = await g.session((s) =>
                s.data
                    .edges()
                    .filter((e) =>
                        ["amount", "date", "source_file", "source_page"].some((k) => e[k] === undefined || e[k] === ""),
                    )
                    .map((e) => e.id),
            );
            assert.deepEqual(missing, []);
        },
        "the time field is the date, spanning 2024-01-05 to 2024-03-28": async (g) => {
            const { field, extent, from, to } = await g.session((s) => ({
                field: s.time.field,
                extent: s.time.extent(),
                from: s.time.parse("2024-01-05"),
                to: s.time.parse("2024-03-28"),
            }));
            assert.equal(field.edges.start, "date");
            // TimeExtent.to is just past the last instant, one millisecond on (graphty-element
            // src/session/time/TimeApi.ts, TimeExtent)
            assert.deepEqual([extent.from, extent.to], [from, to + 1]);
        },
        "the Layered drawing runs left to right along every transaction": async (g) => {
            const { id, backwards } = await g.session((s) => ({
                id: s.layout.id,
                backwards: s.data
                    .edges()
                    .filter((e) => s.positions.get(e.source).x >= s.positions.get(e.target).x)
                    .map((e) => `${e.source}>${e.target}`),
            }));
            assert.equal(id, "graphviz-dot");
            assert.deepEqual(backwards, []);
        },
        "edge width never shrinks as the amount grows, and the 50,000 seed is wider than the smallest": async (g) => {
            const rows = await g.session((s) =>
                s.data
                    .edges()
                    .map((e) => ({ amount: e.amount, width: s.styles.explain({ edge: e.id }).merged["edge.width"] })),
            );
            rows.sort((a, b) => a.amount - b.amount);
            for (let i = 1; i < rows.length; i++)
                assert.ok(
                    rows[i].width >= rows[i - 1].width,
                    `${JSON.stringify(rows[i - 1])} then ${JSON.stringify(rows[i])}`,
                );
            assert.ok(
                rows.at(-1).amount === 50_000 && rows.at(-1).width > rows[0].width,
                JSON.stringify([rows[0], rows.at(-1)]),
            );
        },
        "the checkpoint note sits on ACC05": async (g) => {
            const notes = await g.session((s) =>
                s.notes.list().map((n) => ({ tags: n.tags ?? [], targets: n.targets.map((t) => t.node) })),
            );
            assert.ok(
                notes.some((n) => n.tags.includes("checkpoint") && n.targets.includes("ACC05")),
                JSON.stringify(notes),
            );
        },
    },

    pending: [
        {
            step: 6,
            action: "Choose a tracing rule (LIBR, FIFO, pro rata) and compute running and traced balances in time order",
            reason: "missing capability flow-allocation-tracing: no balance-aware allocation exists in the app, graphty-element or algorithms",
        },
        {
            step: 7,
            action: "Draw a flow-of-funds (Sankey) diagram sized by traced amount, each band drillable to its transactions",
            reason: "missing capability flow-of-funds-diagram: no Sankey or flow-of-funds view exists",
        },
        {
            step: 8,
            action: "Compare the traced amount per destination under two rules side by side",
            reason: "shared step compare-networks-side-by-side is pending (missing): missing in the app and graphty-element",
        },
    ],
    knownBugs: [],
};
