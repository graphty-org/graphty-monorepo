/**
 * W3056 Rate Confidence with a Risk-of-Bias Colored Network: ten treatment comparisons, each given
 * the highest risk-of-bias rank of its two studies (the study table joined onto the edges, Max
 * over grade_rank, baked into the project), colored green, yellow and red by that rank, with a note
 * recording the rule; the walk shows the legend. Pie charts of grade shares and evidence-flow paths
 * are pending.
 *
 * Data: fixtures/nma-comparisons.csv and fixtures/nma-rob.csv (20 study ratings, two per comparison,
 * disagreeing on four), built into fixtures/nma-rob.graphty.json by
 * fixtures/build-law-genealogy-evidence-projects.mjs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W3056.
 */
import assert from "node:assert/strict";

import { bindStyle, csvRows, legendShows, look } from "../prepare-data.mjs";
import { legend } from "../steps.mjs";

const COLORS = { 1: "#2CA02C", 2: "#FFD700", 3: "#D62728" };
const RULE = "Grade per comparison: highest risk of its studies";

/** Each comparison's highest study rank, and the comparisons whose studies disagree. */
const RANKS = (() => {
    const by = {};
    for (const r of csvRows("nma-rob.csv")) {
        const pair = [r.from, r.to].sort().join(" ");
        by[pair] ??= [];
        by[pair].push(r.grade_rank);
    }
    return by;
})();

export default {
    id: "W3056",
    name: "Rate Confidence with a Risk-of-Bias Colored Network",
    data: "fixtures/nma-rob.graphty.json: 10 comparisons, each with the highest grade_rank of its two studies in fixtures/nma-rob.csv",

    async prepare(p) {
        await p.openProject("nma-rob.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [6, 10]);
        await bindStyle(p, "edge.color", { column: "grade_rank", values: COLORS });
        await p.session(async (s, text) => {
            await s.notes.add({ text, targets: [{ graph: true }] });
        }, RULE);
    },

    async walk(u) {
        await u.step("3. Show the legend for the figure", () => legend(u));
    },

    checks: {
        "the key card shows the grades": (g) => legendShows(g, [["edge.color", "grade_rank"]]),
        "each comparison carries one grade_rank, the higher of its two studies' on the four that disagree": async (
            g,
        ) => {
            const edges = await g.session((s) =>
                s.data.edges().map((e) => [[String(e.source), String(e.target)].sort().join(" "), e.grade_rank]),
            );
            assert.equal(edges.length, 10);
            assert.equal(
                Object.values(RANKS).filter((r) => r[0] !== r[1]).length,
                4,
                "the fixture's four disagreements",
            );
            for (const [pair, rank] of edges) assert.equal(rank, Math.max(...RANKS[pair]), pair);
        },
        "edge color is green, yellow or red by grade_rank": async (g) => {
            const colors = await look(g, "edge", "edge.color");
            const ranks = await g.session((s) => s.data.edges().map((e) => [e.id, e.grade_rank]));
            for (const [id, rank] of ranks) assert.equal(colors[id], COLORS[rank], `${id} (rank ${rank})`);
        },
        "the rule note is kept": async (g) =>
            assert.ok((await g.session((s) => s.notes.list().map((n) => n.text))).includes(RULE)),
    },

    pending: [
        {
            step: 1,
            action: "Show the share of each grade on nodes as pies",
            reason: "pending shared step draw-node-pie-charts (experiment and open pull request)",
        },
        {
            step: 2,
            action: "Highlight the paths feeding one estimate with their shares",
            reason: "missing capability evidence-flow-paths",
        },
    ],
    knownBugs: [],
};
