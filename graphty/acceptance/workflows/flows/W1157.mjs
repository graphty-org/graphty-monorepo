/**
 * W1157 Locate a Gene on an Assembly Graph by Sequence Hit and Extract Its Path: 20 assembly
 * segments in 2 components with 4 sequence hits joined on; a layer paints the 3 good hits, they are
 * selected, a card keeps what lies within 2 hops of them, the shortest path from the first good hit
 * to the last is found and everything off it is dimmed. Every runnable step is a shared step, so the
 * test is the prepared state and the deliverable check; GFA reading, painting a hit on part of a
 * segment and extracting the path's sequence are pending.
 *
 * w1157-links.csv: segments g01 to g12 are a chain with shortcuts that skip none of g02 to g09
 * (g01-g03, g09-g11, g10-g12, g09-g12), so the only shortest path from g02 to g09 runs through g06;
 * g13 to g20 are the second component.
 *
 * Difference from the plan, from the source: the tables are loaded through graphty-element after
 * "Open a file" (load-tables-with-column-roles' own call), not from a saved project.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1157.
 */
import assert from "node:assert/strict";

import { csvRows, joinOntoNodes, latestPath, loadTables } from "../prepare-data.mjs";
import { layerMembers, runFor, selectNodes } from "../prepare-analysis.mjs";

const GOOD = ["g02", "g06", "g09"];
const LINKS = csvRows("w1157-links.csv");

export default {
    id: "W1157",
    name: "Locate a Gene on an Assembly Graph by Sequence Hit and Extract Its Path",
    data: "fixtures/w1157-segments.csv (20 segments), w1157-links.csv (24 links) and w1157-hits.csv (4 hits)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "w1157-segments.csv",
            edges: "w1157-links.csv",
            roles: { nodes: { key: "id" }, edges: { source: "a", target: "b" } },
            directed: false,
        });
        await joinOntoNodes(p, "w1157-hits.csv", "segment", ["identity", "coverage", "start", "end"]);
        await p.session((s) =>
            s.styles.add({
                name: "Good hits",
                target: "node",
                selector: {
                    match: "rule",
                    where: {
                        kind: "union",
                        side: "nodes",
                        within: "graph",
                        branches: [
                            {
                                start: "none",
                                steps: [
                                    { op: "add", rule: { kind: "range", attribute: "data.identity", min: 95 } },
                                    { op: "keep", rule: { kind: "range", attribute: "data.coverage", min: 80 } },
                                ],
                            },
                        ],
                    },
                },
                set: { "node.color": "#D62728" },
            }),
        );
        const good = await layerMembers(p, "Good hits");
        await selectNodes(p, good);
        // filter-to-a-neighborhood: within 2 hops of the selection
        await p.session(
            (s, seeds) =>
                s.visibility.addCondition({
                    effect: "keep",
                    name: "Within 2 hops",
                    rule: { kind: "neighborhood", seeds, depth: 2 },
                }),
            good,
        );
        await p.session(async (s) => {
            const run = s.runs.start(
                "shortest-path",
                { source: "g02", target: "g09" },
                { style: { name: "Shortest path" } },
            );
            await run;
            await s.styles.add({
                name: "Off the path",
                target: "node",
                selector: { match: "expression", where: `!(${s.results.path(run.id, "onPath")} == \`true\`)` },
                set: { "node.opacity": 0.2 },
            });
        });
        await runFor(p, "components", "Connected components");
    },

    async walk() {},

    checks: {
        "the 'Good hits' layer paints the 3 good hits": async (g) =>
            assert.deepEqual(await layerMembers(g, "Good hits"), GOOD),
        "the visible segments are those within 2 hops of the good hits": async (g) => {
            let reach = new Set(GOOD);
            for (let hop = 0; hop < 2; hop++) {
                const next = new Set(reach);
                for (const { a, b } of LINKS) {
                    if (reach.has(a)) next.add(b);
                    if (reach.has(b)) next.add(a);
                }
                reach = next;
            }
            const shown = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .sort(),
            );
            assert.deepEqual(shown, [...reach].sort());
        },
        "the path runs from g02 through g06 to g09, and only off-path segments are dimmed": async (g) => {
            const { nodes } = await latestPath(g);
            assert.deepEqual(nodes, ["g02", "g03", "g04", "g05", "g06", "g07", "g08", "g09"]);
            // every segment, the ones the 2-hop card hides included
            const dimmed = await g.session((s) =>
                s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => s.styles.explain({ node: n.id }).merged["node.opacity"] === 0.2)
                    .map((n) => String(n.id)),
            );
            assert.equal(dimmed.length, 20 - nodes.length);
            assert.ok(!dimmed.some((id) => nodes.includes(id)));
        },
        "every hit segment carries its component and its hit columns": async (g) => {
            const rows = await g.session((s) => {
                const r = s.results.get(s.runs.list().find((x) => x.algorithm === "components").id);
                return s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => n.identity !== undefined)
                    .map((n) => [String(n.id), typeof r.node(n.id)?.group, n.identity, n.coverage, n.start, n.end]);
            });
            assert.equal(rows.length, 4);
            for (const row of rows)
                assert.ok(row[1] === "number" && row.slice(2).every((v) => typeof v === "number"), JSON.stringify(row));
        },
    },

    pending: [
        {
            step: 1,
            action: "Open the GFA assembly graph (segments, oriented links, paths)",
            reason: "gfa-sequence-graph-import (pending: missing; shared step open-an-unsupported-format): no GFA or FASTG reader; segments and links written as two CSVs load instead",
        },
        {
            step: 2,
            action: "Paint each hit on the covered part of its segment",
            reason: "sequence-hit-overlay (missing): no partial-node coloring by position",
        },
        {
            step: 3,
            action: "Extract the oriented sequence along the path as FASTA",
            reason: "path-sequence-extraction (missing): no path sequence extraction",
        },
    ],
    knownBugs: [],
};
