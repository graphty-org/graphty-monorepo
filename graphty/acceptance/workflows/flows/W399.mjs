/**
 * W399 Ancestral Recombination Graph in tskit_arg_visualizer: an ancestral recombination graph
 * of 10 nodes laid out top to bottom, the recombination node r1 pinned, selected and filtered to
 * its neighborhood, each node's age as its tooltip and edges colored by where their genome
 * interval starts. Every runnable step is a shared step, so the walk is empty and the checks read
 * the deliverable. Reading tskit files, a layout with height fixed by age and edge tooltips are
 * missing.
 *
 * The hierarchical (Tree) layout is given its required start node, root: the plan passes no
 * options, which the layout refuses (common.json, apply-a-layout).
 *
 * Data: fixtures/arg-edges.csv (From parent, To child) with fixtures/arg-nodes.csv (Key id).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W399.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { looks, shown, tooltip } from "../fixtures/process-map-state.mjs";
import {
    binding,
    edgeId,
    layout,
    layoutNow,
    openTables,
    pin,
    select,
} from "../fixtures/survey-flow-genetics-state.mjs";

export default {
    id: "W399",
    name: "Ancestral Recombination Graph in tskit_arg_visualizer",
    data: "fixtures/arg-edges.csv (From parent, To child) with fixtures/arg-nodes.csv (Key id), directed: 10 nodes, 10 edges",

    async prepare(p) {
        const counts = await openTables(p, {
            edges: "arg-edges.csv",
            edge: { source: "parent", target: "child" },
            nodes: "arg-nodes.csv",
            directed: true,
        });
        assert.deepEqual(counts, { nodes: 10, edges: 10 });
        await layout(p, "hierarchical", { start: "root" });
        await pin(p, ["r1"]);
        await tooltip(p, "node", ["time"]);
        await select(p, ["r1"]);
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Around r1",
                rule: { kind: "neighborhood", seeds: ["r1"], depth: 1 },
            }),
        );
        await bindStyle(p, "edge.color", "left");
    },

    async walk() {},

    checks: {
        "the shown graph is r1 and its neighbors s3, a2 and a3": async (g) =>
            assert.deepEqual(await shown(g), ["a2", "a3", "r1", "s3"]),
        "r1 is pinned and selected": async (g) =>
            assert.deepEqual(
                await g.session((s) => [s.positions.pinned.has("r1"), [...s.selection.nodes].map(String)]),
                [true, ["r1"]],
            ),
        "edge color binds left: a3 -> r1 (400) differs from a2 -> r1 (0)": async (g) => {
            assert.match(JSON.stringify((await binding(g, "edge.color"))?.by), /left/);
            const colors = await looks(g, "edge", "edge.color");
            assert.notEqual(colors[await edgeId(g, "a3", "r1")], colors[await edgeId(g, "a2", "r1")]);
        },
        "the layout is hierarchical": async (g) => assert.equal((await layoutNow(g)).id, "hierarchical"),
    },

    pending: [
        {
            step: 1,
            action: "Load a tskit tree sequence (.trees)",
            reason: "data-import (missing): no tskit reader; a test starts from an edge table",
        },
        {
            step: 2,
            action: "Lay the graph out with node heights fixed by age, only x free",
            reason: "time-fixed-dag-layout (partial): no DAG layout with time fixed on one axis",
        },
        {
            step: 3,
            action: "Show genome interval in a tooltip when the pointer rests on a node",
            reason: "tooltip-display (in-development): edge tooltips need the file-styles experiment",
        },
    ],
    knownBugs: [],
};
