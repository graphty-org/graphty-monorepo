/**
 * W126 Rebuilding Money Flows From Subpoenaed Bank Records: a forensic accountant loads two banks'
 * statements against the account list, settles the repeated row and the account no list names,
 * folds the rows into one flow per account pair, keeps the window and amounts that matter and
 * draws the flows left to right, wider for larger amounts. Transfer matching, drilling from a flow
 * to its rows and the Sankey are missing, so every step of the workflow's own is pending: the walk
 * is empty and the checks read the deliverable.
 *
 * Differences from the plan, each because of the app or element as built:
 *  - the plan opens a project fixture made from the accounts and bank A; the test loads the same
 *    two tables through the element after opening bank A's file (load-tables-with-column-roles'
 *    own call);
 *  - the plan's account list is "funds-accounts.csv plus a row for ACC13", but funds-accounts.csv
 *    (W121's) holds 12 rows, so this list is fixtures/funds-accounts-with-acc13.csv;
 *  - the runner opens the app without the source-steps experiment, so bank B's file is added as
 *    the join screen adds a second file: a separate source, merged into the graph.
 * The app keeps graphty-element's working graph on, so session.data.edges() with no scope lists only
 * what the window-and-threshold card keeps; the checks count rows over the whole graph (scope "graph").
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W126.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { addFile, bind, fileOf, loadTables } from "../fixtures/prepared-state.mjs";

/**
 * The rows of a fixture table, as objects.
 * @param name the file
 * @returns the rows
 */
function rowsOf(name) {
    const [head, ...lines] = readFileSync(fileOf(name), "utf8").trim().split("\n");
    const columns = head.split(",");
    return lines.map((line) => Object.fromEntries(line.split(",").map((v, i) => [columns[i], v])));
}

/** Each account pair's rows in funds-flows.csv: their summed amount and their count. */
const FLOWS = (() => {
    const out = {};
    for (const r of rowsOf("funds-flows.csv")) {
        const pair = (out[`${r.from_account}>${r.to_account}`] ??= { sum: 0, count: 0 });
        pair.sum += Number(r.amount);
        pair.count += 1;
    }
    return out;
})();

export default {
    id: "W126",
    name: "Rebuilding Money Flows From Subpoenaed Bank Records",
    data: "fixtures/funds-accounts-with-acc13.csv (13), funds-bank-a.csv (22), funds-bank-b.csv (15) and funds-flows.csv (36)",

    async prepare(p) {
        await p.openFile("funds-bank-a.csv");
        await loadTables(
            p,
            "funds-accounts-with-acc13.csv",
            "funds-bank-a.csv",
            { key: "id", source: "from_account", target: "to_account", weight: "amount" },
            { directed: true, unmatched: "add" },
        );
        // add-a-second-source: bank B's rows, with their ends named (the app's add-a-file path reads
        // it with prepare({ guess: "values" }), graphty/src/workspace/start/open.ts, which finds the
        // ends from the account ids; a plain import guesses only source/target, src/dst and from/to)
        await addFile(p, "funds-bank-b.csv", {
            mapping: { rowsAre: "edges", source: "from_account", target: "to_account", weight: "amount" },
        });
        // fix-a-data-issue: the repeated bank A row, with the issue's own fix
        await p.session(async (s) => {
            for (const issue of s.data.issues())
                if (issue.code === "repeated-edge" && issue.fixes.length > 0) await s.data.fix(issue, issue.fixes[0]);
        });
        // join-an-edge-table: one edge per account pair, its amounts summed and its rows counted
        await addFile(p, "funds-flows.csv", {
            join: {
                shape: "edges",
                keys: [
                    { file: "from_account", graph: "id" },
                    { file: "to_account", graph: "id" },
                ],
                // a single reduction is written under the column's own name; a list of them as
                // "<column> (<reduction>)", which names can rename (JoinChoices.aggregate)
                aggregate: { amount: "sum", from_account: ["count"] },
                names: { "from_account (count)": "rows" },
            },
        });
        await p.session(async (s) => {
            // add-a-filter-card: the window and the threshold
            await s.visibility.addCondition({
                effect: "keep",
                name: "Window and threshold",
                rule: {
                    kind: "all",
                    of: [
                        {
                            kind: "range",
                            attribute: "data.date",
                            as: "time",
                            min: s.time.parse("2024-01-15"),
                            max: s.time.parse("2024-03-15"),
                        },
                        { kind: "range", attribute: "data.amount", min: 1000 },
                    ],
                },
            });
            // apply-a-layout: Layered, left to right
            await s.layout.set("graphviz-dot", { options: { rankdir: "LR" } });
            await s.layout.settle();
        });
        await bind(p, { channel: "edge.width", column: "amount" });
    },

    // every step of the workflow's own is pending
    async walk() {},

    checks: {
        "the sources are bank A, bank B and the flows table": async (g) => {
            const names = await g.session((s) => s.data.sources().map((x) => x.name));
            for (const name of ["funds-bank-a.csv", "funds-bank-b.csv", "funds-flows.csv"])
                assert.ok(names.includes(name), `${name} in ${JSON.stringify(names)}`);
        },
        "the banks' rows are 36 edges, each with its statement file and page": async (g) => {
            const rows = await g.session((s) => {
                const banks = new Set(
                    s.data
                        .sources()
                        .filter((x) => x.name !== "funds-flows.csv")
                        .map((x) => x.key),
                );
                return s.data
                    .edges({ scope: "graph" })
                    .filter((e) => s.data.sourcesOf(e.id, { kind: "edge" }).some((k) => banks.has(k)))
                    .map((e) => ({ file: e.source_file, page: e.source_page }));
            });
            assert.equal(rows.length, 22 - 1 + 15);
            assert.ok(
                rows.every((r) => r.file && r.page !== undefined),
                JSON.stringify(rows.filter((r) => !r.file)),
            );
        },
        // The fold adds one funds-flows edge beside each pair's bank rows, and graphty-element's
        // repeated-edge issue names every edge after the first between a pair (session/issues.ts), so
        // the issue is open again after the fold by design: the check reads the duplicate row itself.
        "ACC99 is a node and the exactly repeated bank row is gone": async (g) => {
            const { acc99, rows } = await g.session((s) => {
                const banks = new Set(
                    s.data
                        .sources()
                        .filter((x) => x.name !== "funds-flows.csv")
                        .map((x) => x.key),
                );
                return {
                    acc99: s.data.node("ACC99") !== undefined,
                    rows: s.data
                        .edges({ scope: "graph" })
                        .filter((e) => s.data.sourcesOf(e.id, { kind: "edge" }).some((k) => banks.has(k)))
                        .map((e) =>
                            JSON.stringify([e.source, e.target, e.amount, e.date, e.source_file, e.source_page]),
                        ),
                };
            });
            assert.ok(acc99, "the unmatched end ACC99 was added");
            assert.equal(new Set(rows).size, rows.length, "no two bank rows are the same row");
        },
        "each flow's summed amount and row count equal its pair's rows": async (g) => {
            const flows = await g.session((s) => {
                const key = s.data.sources().find((x) => x.name === "funds-flows.csv").key;
                return s.data
                    .edges({ scope: "graph" })
                    .filter((e) => s.data.sourcesOf(e.id, { kind: "edge" }).includes(key))
                    .map((e) => ({ pair: `${e.source}>${e.target}`, sum: e.amount, count: e.rows }));
            });
            assert.equal(flows.length, Object.keys(FLOWS).length, "one edge per pair");
            for (const f of flows) assert.deepEqual({ sum: f.sum, count: f.count }, FLOWS[f.pair], f.pair);
        },
        "only edges inside the window and at or over 1,000 are shown": async (g) => {
            const { shown, expected } = await g.session((s) => {
                const from = s.time.parse("2024-01-15");
                const to = s.time.parse("2024-03-15");
                return {
                    shown: s.visibility.summary.visibleEdges,
                    expected: s.data.edges({ scope: "graph" }).filter((e) => {
                        const at = s.time.parse(String(e.date));
                        return at >= from && at <= to && Number(e.amount) >= 1000;
                    }).length,
                };
            });
            assert.equal(shown, expected);
        },
        "edge width never shrinks as the amount grows": async (g) => {
            const rows = await g.session((s) =>
                s.data.edges({ scope: "graph" }).map((e) => ({
                    amount: Number(e.amount),
                    width: s.styles.explain({ edge: e.id }).merged["edge.width"],
                })),
            );
            rows.sort((a, b) => a.amount - b.amount);
            for (let i = 1; i < rows.length; i++)
                assert.ok(
                    rows[i].width >= rows[i - 1].width,
                    `${JSON.stringify(rows[i - 1])} then ${JSON.stringify(rows[i])}`,
                );
        },
    },

    pending: [
        {
            step: 5,
            action: "Propose internal-transfer matches (same amount, a few days apart, across own accounts) for one-by-one review",
            reason: "missing capability computed-attributes: no transfer matching exists",
        },
        {
            step: 11,
            action: "Click a flow to list its transactions with source file and page",
            reason: "missing capability details-on-demand: no drill-down from an edge to the records behind it",
        },
        {
            step: 12,
            action: "Draw a flow-of-funds Sankey",
            reason: "missing capability flow-of-funds-diagram: no Sankey view",
        },
    ],
    // graphty-element's repeated-edge issue counts every edge after the first between a pair, and
    // its one fix ("merge") removes them all: the exact duplicate goes, and so do 8 distinct transfers
    // (other dates, amounts and pages), leaving 28 of the banks' 36 rows
    knownBugs: [
        {
            check: "the banks' rows are 36 edges, each with its statement file and page",
            bug: 11521,
        },
    ],
};
