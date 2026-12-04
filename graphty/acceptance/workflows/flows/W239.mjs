/**
 * W239 Instructor Lab Preparation That Survives the First Session: an instructor tries the start
 * page's guided chips, then prepares the karate club with a projector camera and the shortest path
 * between the club's two leaders, and saves the project for the course site.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W239.
 * The guided chips are walked first, on the start page, before the base open: the runner walks
 * after the prepare, so the chips are a named step inside the prepare, through the user's hands.
 * The deliverable is read from the saved project's text (session.project.save({ format: 1 })),
 * what a reopen would read.
 * The plan says each chip reads pressed after its click; Communities starts on
 * (HeroGraph.tsx: shown.communities is true at first), so it is read, not clicked, and Key players
 * and Shortest path are clicked.
 */
import assert from "node:assert/strict";

import { guidedChips } from "../prepare-analysis.mjs";

// what the reader saw on the start page, for the checks
const read = { chips: null };

export default {
    id: "W239",
    name: "Instructor Lab Preparation That Survives the First Session",
    data: "Sample 'Zachary's karate club' (34 nodes, 78 edges)",

    async prepare(p) {
        await p.u.step("1. Start students from the guided chips", async () => {
            read.chips = await guidedChips(p.u);
        });
        await p.openSample("Zachary's karate club");
        await p.session(async (s) => {
            await s.views.save([{ name: "Projector view" }]);
            // the club's two leaders: the instructor (node 1) and the administrator (node 34); karate.gml
            // numbers its members 1 to 34
            const id = (n) => s.data.nodes().find((x) => String(x.id) === n).id;
            await s.runs.start(
                "shortest-path",
                { source: id("1"), target: id("34") },
                { style: { name: "Shortest path" } },
            );
        });
    },

    // the plan's one runnable step, the guided chips, is walked in the prepare (above)
    async walk() {},

    checks: {
        "each guided chip turned on and added its caption line, with no project open": () => {
            assert.deepEqual(read.chips.pressed, ["Communities", "Key players", "Shortest path"]);
            assert.equal(read.chips.lines.length, 3, JSON.stringify(read.chips.lines));
            assert.equal(read.chips.workspaces, 0, "the chips act on the start page's demo graph only");
        },
        "the saved project holds 34 nodes, 78 edges, the Projector view and the 1 to 34 path": async (g) => {
            const text = await g.session(async (s) => (await s.project.save({ format: 1 })).text);
            const members = JSON.parse(text).members;
            const data = members.find((m) => m.kind === "graphty-data").graph;
            assert.equal(data.nodes.length, 34);
            assert.equal((data.links ?? data.edges).length, 78);
            const views = members.find((m) => m.kind === "graphty-session").views.map((v) => v.name);
            assert.ok(views.includes("Projector view"), JSON.stringify(views));
            // the run as the file keeps it: what a reopen starts it again from
            const saved = (members.find((m) => m.kind === "graphty-results")?.runs ?? []).filter(
                (r) => r.algorithm === "shortest-path",
            );
            assert.deepEqual(
                saved.map((r) => [String(r.params?.source), String(r.params?.target)]),
                [["1", "34"]],
                JSON.stringify(saved),
            );
            // the record is the live run's: a version 1 file keeps the run's command, not its result
            const record = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                return { status: run.status, recorded: Boolean(run.record) };
            });
            assert.deepEqual(record, { status: "succeeded", recorded: true });
        },
    },

    pending: [
        {
            step: 2,
            action: "Step through an algorithm on the projector",
            reason: "step-through-an-algorithm is missing",
        },
        {
            step: 3,
            action: "Build the demo graph by hand on the canvas",
            reason: "draw-a-graph-by-hand is missing: only the Assistant or Paste add nodes and edges; no canvas authoring",
        },
        {
            step: 4,
            action: "Give students a private link to the prepared project",
            reason: "share-a-link is missing in the app",
        },
    ],
    knownBugs: [],
};
