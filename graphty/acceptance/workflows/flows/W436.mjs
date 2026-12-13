/**
 * W436 Quality-Marker Selection from a Layered Formula Network: a formula, its herbs, compounds,
 * targets and pathways in five columns; the 10 compounds of highest degree are filtered and
 * selected as candidate quality markers. The walk tries to rank compounds on Degree and measured
 * content together in the score dialog (which offers result columns only, a recorded gap) and
 * falls back to sorting the Table by Degree.
 *
 * w436-edges.csv gives compounds C07, C03, C10, C01, C05, C09, C02, C08, C04 and C06 12 down to 3
 * targets, and C11 to C16 2 each (plus one herb each), so the 10 compounds of highest degree are C01
 * to C10, with no ties, in an order unlike their id order: a Table left unsorted fails the check.
 *
 * Differences from the plan, from the source: the tables are loaded through graphty-element after
 * "Open a file" (load-tables-with-column-roles' own call), not from a saved project; the card's
 * "top 10" ranks the compounds the step before it kept (a step computed on what the branch holds so
 * far), as the card editor's By position step does after a category step.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W436.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, loadTables, look } from "../prepare-data.mjs";
import { hideRunLayers, runFor, selectNodes } from "../prepare-analysis.mjs";
import { resultAction, table, tableSort } from "../steps.mjs";

const TOP = ["C01", "C02", "C03", "C04", "C05", "C06", "C07", "C08", "C09", "C10"];

// each node's x as Columns by group placed it, before the card: with Shown nodes only on (the
// default), the card lays out the 10 compounds it leaves again and the hidden ones keep their place
let laidOut = null;

export default {
    id: "W436",
    name: "Quality-Marker Selection from a Layered Formula Network",
    data: "fixtures/w436-nodes.csv (61 nodes) and w436-edges.csv (150 edges)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "w436-nodes.csv",
            edges: "w436-edges.csv",
            roles: { nodes: { key: "id", kind: "layer" }, edges: { source: "from", target: "to" } },
            directed: true,
        });
        await applyLayout(p, "layers", { options: { groupBy: "layer" } });
        laidOut = await p.session((s) =>
            Object.fromEntries(
                s.data.nodes({ scope: "graph" }).map((n) => [String(n.id), Math.round(s.positions.get(n.id).x)]),
            ),
        );
        await bindStyle(p, "node.color", "layer");
        const degree = await runFor(p, "degree", "Degree");
        // the reader switches the Degree run's own layer off, so the color by layer shows
        await hideRunLayers(p, [degree]);
        await p.session(async (s, run) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Top 10 compounds",
                rule: {
                    kind: "union",
                    side: "nodes",
                    within: "graph",
                    branches: [
                        {
                            start: "all",
                            steps: [
                                {
                                    op: "keep",
                                    rule: { kind: "categories", attribute: "data.layer", values: ["compound"] },
                                },
                                {
                                    op: "keep",
                                    computedOn: "so-far",
                                    rule: { kind: "threshold", path: s.results.path(run), top: 10 },
                                },
                            ],
                        },
                    ],
                },
            });
        }, degree);
        await selectNodes(p, TOP);
    },

    async walk(u) {
        await u.step("1. Rank compounds on degree and measured content together", async () => {
            await resultAction(u, "Degree", "Combine into a score");
            const dialog = u.page.getByRole("dialog", { name: "Custom score" });
            // the score dialog offers results only (graphty/src/workspace/data-place/ScoreDialog.tsx
            // metricOptions): with Degree the one result, Add metric is disabled, and the measured
            // content column is not in Metric 1's list (a recorded gap)
            await dialog.getByRole("combobox", { name: "Metric 1" }).click();
            const options = u.page.getByRole("listbox").last().getByRole("option");
            await options.first().waitFor();
            const metrics = await options.allInnerTexts();
            if (metrics.some((m) => /content/i.test(m))) throw new Error(`the Metric list offers content: ${metrics}`);
            await u.key("Escape");
            await u.key("Escape");
            await dialog.waitFor({ state: "hidden" });
            await table(u, "Nodes");
            await tableSort(u, "Degree", "descending");
        });
    },

    checks: {
        "the Table lists the shown compounds in descending Degree order": async (g) => {
            const order = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                const r = s.results.get(run.id);
                return s.data
                    .nodes({ scope: "visible" })
                    .sort((a, b) => r.node(b.id).value - r.node(a.id).value)
                    .map((n) => String(n.id));
            });
            const text = await g.page.getByRole("region", { name: "Table" }).innerText();
            const at = order.map((id) => text.indexOf(id));
            assert.ok(
                at.every((i) => i >= 0),
                `every compound is listed: ${JSON.stringify(order)}`,
            );
            assert.deepEqual(
                at,
                [...at].sort((a, b) => a - b),
                `rows follow ${JSON.stringify(order)}`,
            );
        },
        "10 compounds show, and they are the selection": async (g) => {
            const { shown, selected } = await g.session((s) => ({
                shown: s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .sort(),
                selected: s.selection.nodes.map(String).sort(),
            }));
            assert.deepEqual(shown, TOP);
            assert.deepEqual(selected, TOP);
        },
        "every selected compound carries degree, content, detectionRate and herb": async (g) => {
            const rows = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                const r = s.results.get(run.id);
                return s.selection.nodes.map((id) => {
                    const n = s.data.node(id);
                    return [r.node(id)?.value, n.content, n.detectionRate, n.herb];
                });
            });
            assert.equal(rows.length, 10);
            for (const row of rows)
                assert.ok(
                    row.every((v) => v !== undefined && v !== ""),
                    JSON.stringify(row),
                );
        },
        "one color per layer, and one x band per layer as Columns by group laid them out": async (g) => {
            // over the whole graph: the Top 10 compounds card shows only compounds
            const colors = await look(g, "node", "node.color", "graph");
            const nodes = (
                await g.session((s) => s.data.nodes({ scope: "graph" }).map((n) => ({ id: n.id, layer: n.layer })))
            ).map((n) => ({ ...n, x: laidOut[String(n.id)] }));
            const by = {};
            for (const n of nodes) {
                by[n.layer] ??= { colors: new Set(), xs: new Set() };
                by[n.layer].colors.add(colors[n.id]);
                by[n.layer].xs.add(n.x);
            }
            assert.equal(Object.keys(by).length, 5);
            for (const [layer, v] of Object.entries(by)) {
                assert.equal(v.colors.size, 1, `${layer} colors`);
                assert.equal(v.xs.size, 1, `${layer} x positions`);
            }
            assert.equal(new Set(Object.values(by).map((v) => [...v.colors][0])).size, 5);
            assert.equal(new Set(Object.values(by).map((v) => [...v.xs][0])).size, 5);
        },
        "the 10 shown compounds stand in one column": async (g) =>
            assert.equal(
                await g.session(async (s) => {
                    // the card's new layout of the shown compounds, settled
                    await s.layout.settle();
                    return new Set(s.data.nodes({ scope: "visible" }).map((n) => Math.round(s.positions.get(n.id).x)))
                        .size;
                }),
                1,
            ),
    },

    pending: [],
    knownBugs: [],
};
