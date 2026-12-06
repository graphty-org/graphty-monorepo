/**
 * W377 Exploratory Graph Analysis in Scale Development: the item network's dimensions found by
 * Louvain and drawn as node colors, opacity by predictability, then item I3 taken out with a
 * filter and the now out-of-date Louvain run rerun on the 8 items left. The walk shows the
 * legend. A square-matrix reader, Walktrap, bootstrap item stability and the before-and-after
 * comparison are missing.
 *
 * Where this differs from the plan: its deliverable check says the shown edges drop I3-I5 and
 * I4-I6, but no step filters by weight; the "Without I3" card hides I3's three edges (I1-I3,
 * I2-I3, I3-I5), so the check is that.
 *
 * Louvain runs unweighted ({ weight: null }, the run's weight choice): the item network's weights
 * are signed partial correlations, and Louvain refuses negative weights (modularity has no meaning
 * for them), so the loaded weight cannot be its input.
 *
 * Data: fixtures/symptom-edges.csv, then subscale and predictability joined from
 * fixtures/symptom-item-roles.csv (the plan's symptom-items.csv; that name holds another
 * workflow's table).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W377.
 */
import assert from "node:assert/strict";

import { bindStyle, joinOntoNodes } from "../prepare-data.mjs";
import { runFor } from "../prepare-analysis.mjs";
import { card } from "../fixtures/process-map-state.mjs";
import {
    binding,
    legendByKey,
    legendLists,
    openSymptoms,
    runValues,
    shownPairs,
} from "../fixtures/survey-flow-genetics-state.mjs";

let staleBefore = null;

export default {
    id: "W377",
    name: "Exploratory Graph Analysis in Scale Development",
    data: "fixtures/symptom-edges.csv (From source, To target, Weight weight), undirected, with subscale and predictability joined from fixtures/symptom-item-roles.csv on id",

    async prepare(p) {
        await openSymptoms(p);
        await joinOntoNodes(p, "symptom-item-roles.csv", "id", ["subscale", "predictability"]);
        const louvain = await runFor(p, "louvain", "Louvain", { weight: null });
        await bindStyle(p, "node.color", { run: louvain });
        await bindStyle(p, "node.opacity", "predictability");
        await card(p, "Without I3", "nodes", [{ op: "except", rule: { kind: "expression", where: "id == 'I3'" } }]);
        // rerun-a-stale-result: the filter made the Louvain run out of date
        staleBefore = await p.session(async (s, id) => {
            const before = s.runs.get(id).stale ?? null;
            await s.runs.get(id).rerun();
            return before;
        }, louvain);
    },

    async walk(u) {
        await u.step("5. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        "the Legend lists the Louvain groups": async (g) => legendLists(g, ["Louvain"]),
        "the filter made the Louvain run out of date before its rerun": async () => assert.ok(staleBefore),
        "the rerun Louvain is current and gives a community to each of the 8 items shown, not I3": async (g) => {
            const r = await runValues(g, "louvain");
            assert.deepEqual([r.status, r.stale], ["succeeded", null]);
            assert.deepEqual(Object.keys(r.values).sort(), ["I1", "I2", "I4", "I5", "I6", "I7", "I8", "I9"]);
        },
        "color binds the Louvain result and opacity binds predictability": async (g) => {
            assert.match(JSON.stringify((await binding(g, "node.color"))?.by), /louvain/i);
            assert.match(JSON.stringify((await binding(g, "node.opacity"))?.by), /predictability/);
        },
        "the edges of I3 (I1-I3, I2-I3, I3-I5) are not shown": async (g) => {
            const pairs = await shownPairs(g);
            assert.equal(pairs.length, 9, JSON.stringify(pairs));
            assert.ok(!pairs.some((x) => x.includes("I3")));
        },
        "the Louvain run keeps its methods record": async (g) =>
            assert.ok(await g.session((s) => s.runs.list().find((r) => r.algorithm === "louvain")?.record)),
    },

    pending: [
        {
            step: 1,
            action: "Load the EGA item network weights as a square weights matrix",
            reason: "matrix-import (partial): the app has no square-matrix reader",
        },
        {
            step: 2,
            action: "Find dimensions with Walktrap (EGA's default)",
            reason: "community-detection (missing): Walktrap and Infomap are not offered",
        },
        {
            step: 3,
            action: "Bootstrap the result to see how stable it is",
            reason: "stability-facts (missing): capability stability-facts is missing in the app",
        },
        {
            step: 4,
            action: "Show the item network before and after removing items side by side on one shared layout",
            reason: "comparison-view (missing): no side-by-side or overlaid comparison",
        },
    ],
    knownBugs: [],
};
