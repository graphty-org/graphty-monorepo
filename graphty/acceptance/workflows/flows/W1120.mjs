/**
 * W1120 Open Pipeline Output Tables as Parquet or Arrow: a pipeline's node and edge tables (200
 * nodes, 400 edges, 3 edges naming a node not in the node table) load with their roles, unknown
 * ends left out; color shows the component, size the score, and a card keeps scores of 0.5 or more.
 * Every runnable step of the tables is a shared step, so the test is the prepared state and the
 * deliverable check. Parquet and Arrow readers and a notebook widget are pending; CSV tables stand in.
 *
 * Difference from the plan, from the source: the tables are loaded through graphty-element after
 * "Open a file" (load-tables-with-column-roles' own call, with unknown ends left out), not from a
 * saved project.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1120.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { bindStyle, csvRows, fixturePath } from "../prepare-data.mjs";

const NODES = csvRows("w1120-nodes.csv");

export default {
    id: "W1120",
    name: "Open Pipeline Output Tables as Parquet or Arrow",
    data: "fixtures/w1120-nodes.csv (200 rows) and w1120-edges.csv (400 rows, 3 naming unknown nodes)",

    async prepare(p) {
        await p.openFile("w1120-edges.csv");
        await p.session(
            async (s, f) => {
                const config = {
                    nodeFile: new File([f.nodes], "w1120-nodes.csv"),
                    edgeFile: new File([f.edges], "w1120-edges.csv"),
                };
                const draft = await s.data.prepare({ config, name: "w1120-edges.csv" }, { guess: "values" });
                await draft.load({
                    mapping: {
                        nodes: { rowsAre: "nodes", key: "id" },
                        edges: { rowsAre: "edges", source: "source", target: "target", weight: "weight" },
                    },
                    unmatched: "leave-out",
                    directed: false,
                    mode: "replace",
                });
            },
            {
                nodes: readFileSync(fixturePath("w1120-nodes.csv"), "utf8"),
                edges: readFileSync(fixturePath("w1120-edges.csv"), "utf8"),
            },
        );
        await bindStyle(p, "node.color", "component");
        await bindStyle(p, "node.size", "score");
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Score >= 0.5",
                rule: { kind: "range", attribute: "data.score", min: 0.5 },
            }),
        );
    },

    async walk() {},

    checks: {
        "the import report reads 400 edge rows, 3 left out for unknown ends": async (g) => {
            const report = await g.session((s) => {
                const r = s.data.lastImport();
                return { edgeRecords: r.counts.edgeRecords, edges: r.counts.edges, unmatched: r.unmatched.rows };
            });
            assert.deepEqual(report, { edgeRecords: 400, edges: 397, unmatched: 3 });
        },
        "the graph is the 200 nodes of the node table": async (g) =>
            assert.equal(await g.session((s) => s.data.nodes({ scope: "graph" }).length), 200),
        "the visible nodes are those with score 0.5 or more, under their own ids": async (g) => {
            const shown = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .sort(),
            );
            assert.deepEqual(
                shown,
                NODES.filter((r) => r.score >= 0.5)
                    .map((r) => r.id)
                    .sort(),
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Drop the Parquet or Arrow edge and node tables",
            reason: "columnar-table-import (pending: missing; shared step open-an-unsupported-format): no Parquet, Arrow or Feather reader; the same tables written as CSV load instead",
        },
        {
            step: 2,
            action: "Pan and zoom a large graph",
            reason: "a runner limit, not a plan gap: the plan walks this step in its own short test from the start page, and the runner gives a workflow test one case with one base open (tracked as bug workflow-test-has-one-case, #11728); in this page staff-50k.graphml would replace the tables the checks read",
        },
        {
            step: 3,
            action: "Pass DataFrames from a notebook widget and get selections back",
            reason: "notebook-widget (missing): no notebook widget",
        },
    ],
    knownBugs: [],
};
