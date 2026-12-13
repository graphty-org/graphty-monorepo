/**
 * W378 Bayesian Network (DAG) from Cross-Sectional Symptoms: a bootstrapped Bayesian network of 8
 * symptoms with arcs below strength 0.5 filtered out, laid out top to bottom, width by arc
 * strength, opacity and arrowhead size by direction probability, and the shortest path S1 to S8.
 * Every step but the legend is a shared step, so the walk shows the legend.
 *
 * The hierarchical (Tree) layout is given its required start node, S1: the plan passes no
 * options, which the layout refuses (common.json, apply-a-layout).
 *
 * The Tree layout is set before the filter, and the filter then lays the shown graph out again
 * (the app reads the working graph): the two arcs the filter hides (S5-S6, S6-S8) are S6's only
 * ones, and graphty-element's Tree refuses a graph with a node its start does not reach
 * (E_NOT_CONNECTED), so the plan's order (filter, then layout) threw in the prepare. The relayout's
 * refusal reaches graphty-element's "error" event instead; a check asks for none, marked with the
 * known bug.
 *
 * Data: fixtures/dag-arcs.csv (From from, To to, Weight strength), directed: 8 nodes, 10 arcs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W378.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { card, tooltip } from "../fixtures/process-map-state.mjs";
import {
    binding,
    layout,
    layoutNow,
    legendByKey,
    legendLists,
    openTables,
    select,
    shownPairs,
} from "../fixtures/survey-flow-genetics-state.mjs";
import { latestPath } from "../prepare-data.mjs";

const STRONG = ["S1>S2", "S1>S3", "S2>S4", "S2>S7", "S3>S4", "S4>S5", "S5>S7", "S7>S8"];

export default {
    id: "W378",
    name: "Bayesian Network (DAG) from Cross-Sectional Symptoms",
    data: "fixtures/dag-arcs.csv (From from, To to, Weight strength), directed: 8 nodes, 10 arcs",

    async prepare(p) {
        const counts = await openTables(p, {
            edges: "dag-arcs.csv",
            edge: { source: "from", target: "to", weight: "strength" },
            directed: true,
        });
        assert.deepEqual(counts, { nodes: 8, edges: 10 });
        await layout(p, "hierarchical", { start: "S1" });
        await p.element((element) => {
            globalThis.layoutErrors = [];
            element.addEventListener("error", (e) => {
                if (e.detail?.context === "layout") globalThis.layoutErrors.push(String(e.detail.error?.message));
            });
        });
        await card(p, "Strong arcs", "edges", [
            { op: "keep", rule: { kind: "range", attribute: "data.strength", min: 0.5 } },
        ]);
        await p.session((s) => s.layout.settle());
        await bindStyle(p, "edge.width", "strength");
        await bindStyle(p, "edge.opacity", "direction");
        await bindStyle(p, "edge.arrowHeadSize", "direction");
        await tooltip(p, "node", ["id"]);
        await p.session(async (s) => {
            await s.runs.start("shortest-path", { source: "S1", target: "S8" }, { style: { name: "Shortest path" } });
        });
        await select(p, ["S5"]);
    },

    async walk(u) {
        await u.step("1. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        "the Legend lists the strength width scale and the direction opacity scale": async (g) =>
            legendLists(
                g,
                [],
                [
                    ["edge.width", "strength"],
                    ["edge.opacity", "direction"],
                ],
            ),
        "the shown arcs are the 8 with strength 0.5 or more": async (g) =>
            assert.deepEqual(await shownPairs(g), STRONG),
        "width binds strength, opacity and arrowhead size bind direction": async (g) => {
            assert.match(JSON.stringify((await binding(g, "edge.width"))?.by), /strength/);
            assert.match(JSON.stringify((await binding(g, "edge.opacity"))?.by), /direction/);
            assert.match(JSON.stringify((await binding(g, "edge.arrowHeadSize"))?.by), /direction/);
        },
        "the layout is hierarchical": async (g) => assert.equal((await layoutNow(g)).id, "hierarchical"),
        "the Tree lays out the strong arcs with no layout error (S6 is left with no arc)": async (g) =>
            assert.deepEqual(await g.session(() => globalThis.layoutErrors), []),
        "the shortest path runs S1, S2, S7, S8": async (g) =>
            assert.deepEqual((await latestPath(g)).nodes, ["S1", "S2", "S7", "S8"]),
    },

    pending: [],
    knownBugs: [
        {
            check: "the Tree lays out the strong arcs with no layout error (S6 is left with no arc)",
            bug: 11482,
        },
    ],
};
