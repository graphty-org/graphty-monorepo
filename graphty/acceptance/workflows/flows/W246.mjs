/**
 * W246 Scripted Reproducible Network Build and Publication: a people table and its links loaded
 * with their roles, a saved style (fixtures/team.style.json, one layer "By team") applied, and
 * Markov clustering run; the saved project must carry all of it. Every runnable step of this
 * workflow is a shared step, so the walk is empty and the checks read the reproducible state.
 *
 * Against the plan: reopening the saved text "in a fresh page" needs a second page, which a
 * workflow test does not get; the check reads the saved project text instead (its counts, the
 * "By team" layer and the Markov run's settings), which is what that reopen would load, and the
 * reopen itself is listed as pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W246.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { hideRunLayers } from "../prepare-analysis.mjs";
import { fixturePath, loadTables, look, runAlgorithm } from "../prepare-data.mjs";

export default {
    id: "W246",
    name: "Scripted Reproducible Network Build and Publication",
    data: "people.csv (12 people: id, name, team), fixtures/people-links.csv (15 links) and fixtures/team.style.json",

    async prepare(p) {
        await loadTables(p, {
            nodes: "people.csv",
            edges: "people-links.csv",
            roles: { nodes: { key: "id" }, edges: { source: "source", target: "target", weight: "weight" } },
            directed: false,
        });
        // export-and-reuse-styles: the saved style document applied as the Style tab's import does
        await p.session(
            async (s, doc) => {
                await s.styles.applyTemplate(doc);
            },
            JSON.parse(readFileSync(fixturePath("team.style.json"), "utf8")),
        );
        const markov = await runAlgorithm(p, "markov-clustering", "Markov clustering", { inflation: 2 });
        // the run's group layers sit above the By team layer and paint every node its cluster's
        // color, so the analyst switches them off to keep the figure colored by team (the clusters
        // stay in the results and the saved project)
        await hideRunLayers(p, [markov]);
    },

    async walk() {},

    checks: {
        "the graph is the 12 people and their 15 links": async (g) =>
            assert.deepEqual(await g.session((s) => [s.data.nodes().length, s.data.edges().length]), [12, 15]),
        "the By team layer gives each team one color of its own": async (g) => {
            assert.ok((await g.session((s) => s.styles.list().map((l) => l.name))).includes("By team"));
            const [nodes, colors] = [await g.session((s) => s.data.nodes()), await look(g, "node", "node.color")];
            const per = new Map();
            for (const n of nodes) per.set(n.team, (per.get(n.team) ?? new Set()).add(colors[n.id]));
            for (const [team, c] of per) assert.equal(c.size, 1, `every ${team} member shares one color`);
            assert.equal(new Set([...per.values()].map((c) => [...c][0])).size, per.size, "each team its own color");
        },
        "the Markov clustering run records inflation 2": async (g) => {
            const run = await g.session((s) => {
                const r = s.runs.list().find((x) => x.algorithm === "markov-clustering");
                return { status: r?.status, inflation: r?.params?.inflation ?? r?.record?.params?.inflation };
            });
            assert.deepEqual(run, { status: "succeeded", inflation: 2 });
        },
        "the saved project carries the 12 people, 15 links, the By team layer and the Markov run": async (g) => {
            const saved = JSON.parse(await g.session(async (s) => (await s.project.save({ format: 1 })).text));
            const graph = saved.members.find((m) => m.kind === "graphty-data").graph;
            assert.deepEqual([graph.nodes.length, graph.links.length], [12, 15]);
            const ids = new Set(graph.nodes.map((n) => String(n.id)));
            for (const id of ["p01", "p12"]) assert.ok(ids.has(id), `${id} is saved`);
            const layers = JSON.stringify(saved.members.find((m) => m.layers)?.layers);
            assert.match(layers, /"By team"/);
            const runs = saved.members.find((m) => m.runs)?.runs ?? [];
            assert.ok(JSON.stringify(runs).includes("markov-clustering"), "the Markov clustering run is saved");
            assert.match(JSON.stringify(runs), /"inflation":2\b/, "with inflation 2");
        },
    },

    pending: [
        {
            step: 4,
            action: "Drive the build from a script (RCy3-style commands)",
            reason: "missing: capability analysis-history: no scripting interface to the app; the element API can be scripted but the app has no command entry",
        },
        {
            step: 9,
            action: "Publish to NDEx with a reviewer link",
            reason: "missing: capability data-export: no NDEx upload",
        },
        {
            step: "deliverable",
            action: "Open the saved project in a fresh page with Open a file and read the same counts, layer and run",
            reason: "a workflow test gets one page, so the reopen in a second page cannot be walked; the saved text is read instead",
        },
    ],
    knownBugs: [],
};
