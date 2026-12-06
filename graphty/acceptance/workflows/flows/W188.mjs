/**
 * W188 Building a Network from Passive Collaboration Metadata: four weeks of collaboration pairs
 * (meetings and messages, with a count each) among 12 staff, kept where people worked together at
 * least four times, grouped with Leiden and scored by a combination of degree and betweenness. All
 * of it is prepared through graphty-element. The walk shows the legend, then, last, the scale part:
 * back to the start page, "Open a file" with a 50,000-node graph, watching its loading card, then a
 * wheel zoom and Fit (0).
 *
 * The scale part replaces the prepared graph, so what the checks hold the prepared graph to is read
 * at the end of the prepare, and the walk waits for the legend card to list every entry
 * graphty-element's legend reports before it opens the large graph. The
 * checks read the large graph itself after the walk. The large graph is
 * design/ui/studio/tool/files/staff-50k.graphml, which git ignores: run
 * `python3 design/ui/studio/tool/files/big-50k.py` first to write it. The plan's other half of step
 * 12, that a wheel zoom carries nodes off the canvas, is checked by W208 on the same graph: a walk
 * cannot read the element between the zoom and Fit.
 *
 * Differences from the plan, found in the source: the staff list is joined onto the pairs' nodes by
 * id, and the count column is given the weight role with session.data.setRole, as the Fields place's
 * role menu does.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W188.
 */
import assert from "node:assert/strict";

import { hideRunLayers } from "../prepare-analysis.mjs";
import {
    applyLayout,
    bindStyle,
    joinOntoNodes,
    largeGraph,
    legendEntries,
    nodesOffCanvas,
    runAlgorithm,
    scoreOf,
} from "../prepare-data.mjs";
import { legendLists, openLargeFromStart, toggleLegend, wheelZoomIn } from "../steps.mjs";

// the prepared graph's facts, read at the end of the prepare, before the walk opens the large graph
let prepared = null;

export default {
    id: "W188",
    name: "Building a Network from Passive Collaboration Metadata",
    data: "fixtures/collab-log.csv (20 collaboration pairs, weight = count) with fixtures/staff.csv joined onto its nodes; the scale steps open design/ui/studio/tool/files/staff-50k.graphml",

    async prepare(p) {
        largeGraph();
        await p.openFile("collab-log.csv");
        await p.session((s) => s.data.setRole({ kind: "edge", name: "count" }, "weight"));
        await joinOntoNodes(p, "staff.csv", "id", ["name", "team"]);
        await p.session((s) =>
            s.visibility.addCondition({
                name: "At least 4 interactions",
                effect: "keep",
                rule: { kind: "range", attribute: "data.count", min: 4 },
            }),
        );
        const leiden = await runAlgorithm(p, "leiden", "Leiden", { resolution: 1, randomSeed: 1 });
        const betweenness = await runAlgorithm(p, "betweenness", "Betweenness");
        const degree = await runAlgorithm(p, "degree", "Degree");
        await p.session(
            (s, runs) =>
                s.data.deriveScore(
                    "Collaboration score",
                    [
                        { path: s.results.path(runs.degree), weight: 1 },
                        { path: s.results.path(runs.betweenness), weight: 1 },
                    ],
                    { kind: "node" },
                ),
            { degree, betweenness },
        );
        await applyLayout(p, "force", { options: { seed: 1 } });
        // each run adds its own layers above Everything, which paint over the bindings below
        await hideRunLayers(p, [leiden, betweenness, degree]);
        await bindStyle(p, "node.color", { run: leiden, field: "group" });
        await bindStyle(p, "edge.width", "count");
        await p.session((s) => s.time.setField({ edges: { start: "data.date" } }, { asDates: true }));
        prepared = await p.session(
            (s, runs) => {
                const leidenResult = s.results.get(runs.leiden);
                const groups = {};
                for (const id of s.visibility.nodes) {
                    const key = leidenResult.node(id)?.group;
                    if (key === undefined) continue;
                    groups[key] ??= [];
                    groups[key].push(JSON.stringify(s.styles.explain({ node: id }).merged["node.color"]));
                }
                const degreeResult = s.results.get(runs.degree);
                const betweennessResult = s.results.get(runs.betweenness);
                return {
                    shownCounts: s.data
                        .edges()
                        .filter((e) => s.visibility.edges.has(e.id))
                        .map((e) => Number(e.count)),
                    scoreColumn: s.data.derivedColumns().some((c) => c.name === "Collaboration score"),
                    rows: s.data.nodes().map((n) => ({
                        id: n.id,
                        d: degreeResult.node(n.id)?.value,
                        b: betweennessResult.node(n.id)?.value,
                        score: n["Collaboration score"],
                    })),
                    groupColors: Object.values(groups).map((colors) => [...new Set(colors)]),
                    timeField: s.time.field?.edges?.start,
                };
            },
            { leiden, degree, betweenness },
        );
        prepared.legend = await legendEntries(p);
        prepared.blocks = await p.session((s) =>
            s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
        );
    },

    async walk(u) {
        await u.step("16. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
            await legendLists(u, prepared.legend);
        });
        await u.step("2. Watch the large load progress", () => openLargeFromStart(u, "staff-50k.graphml"));
        await u.step("12. Pan and zoom a 50,000-node network interactively", async () => {
            // Fit frames the nodes where they are when it runs, so the reader zooms and fits once the
            // large graph has stopped moving; the check's retry waits out Fit's animated camera.
            // Fails on a known bug (#11552: the 50,000-node force layout never settles, so the
            // drawing never holds still; a Fit while it runs frames a layout that keeps spreading,
            // and the earlier run without this wait found 49,885 of 50,000 nodes off the canvas)
            await u.still();
            await wheelZoomIn(u);
            await u.key("0");
        });
    },

    checks: {
        "the legend the walk found listed has node color by Leiden group and edge width by count": () => {
            assert.ok(prepared.legend.length > 0, "graphty-element's legend lists no entry");
            assert.ok(
                prepared.blocks.some((b) => b.channel === "node.color" && b.path.includes("leiden")),
                JSON.stringify(prepared.blocks),
            );
            assert.ok(
                prepared.blocks.some((b) => b.channel === "edge.width" && b.path.includes("count")),
                JSON.stringify(prepared.blocks),
            );
        },
        "only the 7 pairs with a count of 4 or more are shown": () => {
            assert.equal(prepared.shownCounts.length, 7);
            assert.ok(
                prepared.shownCounts.every((count) => count >= 4),
                JSON.stringify(prepared.shownCounts),
            );
        },
        "each node's Collaboration score is its rescaled Degree plus its rescaled Betweenness": () => {
            assert.equal(prepared.scoreColumn, true);
            const measured = prepared.rows.filter((r) => typeof r.d === "number" && typeof r.b === "number");
            assert.ok(measured.length > 0);
            const want = scoreOf([measured.map((r) => r.d), measured.map((r) => r.b)], [1, 1]);
            measured.forEach((r, at) =>
                assert.ok(Math.abs(r.score - want[at]) < 1e-9, `${r.id}: score ${r.score}, expected ${want[at]}`),
            );
        },
        "each Leiden group is drawn in its own color": () => {
            const groups = prepared.groupColors;
            assert.ok(groups.length > 1, "more than one group");
            for (const colors of groups) assert.equal(colors.length, 1);
            assert.equal(new Set(groups.map((c) => c[0])).size, groups.length);
        },
        "the time field is the edge date": () => assert.match(String(prepared.timeField), /(^|\.)date$/),
        "the large graph has 50,000 nodes and 100,000 edges": async (g) =>
            assert.deepEqual(
                await g.session((s) => [
                    s.data.nodes({ scope: "graph" }).length,
                    s.data.edges({ scope: "graph" }).length,
                ]),
                [50_000, 100_000],
            ),
        "after Fit (0) every node of the large graph is drawn inside the canvas": async (g) =>
            assert.deepEqual(await nodesOffCanvas(g), { nodes: 50_000, outside: 0 }),
    },

    pending: [
        {
            step: 7,
            action: "Save the edge rule (reciprocity, participant cap, minimum count, window) and reapply it next month",
            reason: "missing capability: no saved edge-building rule",
        },
        {
            step: 22,
            action: "Collapse people into workgroups",
            reason: "missing capability: no grouping into one node",
        },
        {
            step: 23,
            action: "Aggregate to workgroup level and suppress groups below a minimum size",
            reason: "missing capability: no aggregation with a minimum group size",
        },
    ],
    knownBugs: [{ step: "12. Pan and zoom a 50,000-node network interactively", bug: 11552 }],
};
