/**
 * W240 Non-Student Newcomer First Session - Hand-Built Table to a Shared Picture: a newcomer tries
 * the start page's guided chips, then opens a hand-built friends table, joins each person's team,
 * colors by team, runs three measures, replaces the table with a revised copy and notes who links
 * the Red and Blue teams. The walk reads the legend and what Betweenness means.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W240.
 * Differences from the plan, by the files: friends-v2.csv changes 33 of the 41 weights, not 4, so the
 * check compares every edge's weight with the revised file. The guided chips are walked first, on
 * the start page, before the base open: the runner walks after the prepare, so the chips are a
 * named step inside the prepare, through the user's hands.
 * The plan says each chip reads pressed after its click; Communities starts on
 * (HeroGraph.tsx: shown.communities is true at first), so it is read, not clicked, and Key players
 * and Shortest path are clicked.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { applyLayout, bindStyle, fixturePath, joinOntoNodes, loadTables } from "../prepare-data.mjs";
import {
    guidedChips,
    hideRunLayers,
    legendNames,
    noteOn,
    readMeaning,
    resultValues,
    runFor,
    showLegend,
} from "../prepare-analysis.mjs";

const BETWEENNESS_MEANS = "Which nodes sit on the most shortest paths between others.";
// what the reader saw on the start page and in Analyze, for the checks
const read = { chips: null, runsBefore: null };
// the revised weights, by the pair they join
const revised = Object.fromEntries(
    readFileSync(fixturePath("friends-v2.csv"), "utf8")
        .trim()
        .split("\n")
        .slice(1)
        .map((line) => line.split(","))
        .map(([a, b, w]) => [[a, b].sort().join(" "), Number(w)]),
);

export default {
    id: "W240",
    name: "Non-Student Newcomer First Session - Hand-Built Table to a Shared Picture",
    data: "friends.csv (20 people, 41 rows) and friends-v2.csv from design/ui/studio/tool/files/, fixtures/friends-teams.csv (id, team)",

    async prepare(p) {
        await p.u.step("1. Start from the guided chips", async () => {
            read.chips = await guidedChips(p.u);
        });
        await loadTables(p, { edges: "friends.csv", directed: false });
        await joinOntoNodes(p, "friends-teams.csv", "id", ["team"]);
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await bindStyle(p, "node.color", "team");
        const runs = [
            await runFor(p, "degree", "Degree"),
            await runFor(p, "betweenness", "Betweenness"),
            await runFor(p, "louvain", "Louvain"),
        ];
        // the three runs' color layers sit above the Everything layer and paint over the team colors,
        // so the newcomer switches them off to keep the picture colored by team
        await hideRunLayers(p, runs);
        // replace-a-source-with-a-file: the source's replace, as Replace with file... does it
        await p.session(
            async (s, text) => {
                const key = s.data.sources()[0].key;
                await s.data.replaceSource(key, {
                    config: { file: new File([text], "friends-v2.csv") },
                    name: "friends-v2.csv",
                });
            },
            readFileSync(fixturePath("friends-v2.csv"), "utf8"),
        );
        await noteOn(p, "Ava connects the Red and Blue teams", "Ava");
        read.runsBefore = await p.session((s) => s.runs.list().length);
    },

    async walk(u) {
        await u.step("2. Read the legend card the styling drew", () => showLegend(u, ["Red", "Blue", "Green"]));
        await u.step("3. Read what a measure means", async () => {
            await readMeaning(u, "Betweenness", BETWEENNESS_MEANS);
        });
    },

    checks: {
        "each guided chip turned on and added its caption line, with no project open": () => {
            assert.deepEqual(read.chips.pressed, ["Communities", "Key players", "Shortest path"]);
            assert.equal(read.chips.lines.length, 3, JSON.stringify(read.chips.lines));
            assert.equal(read.chips.workspaces, 0, "the chips act on the start page's demo graph only");
        },
        "the legend names the team colors Red, Blue and Green": (g) => legendNames(g, ["Red", "Blue", "Green"]),
        "the Analyses list is closed": async (g) =>
            assert.equal(await g.page.getByRole("listbox", { name: "Analyses" }).count(), 0),
        "closing Analyze ran nothing": async (g) =>
            assert.equal(await g.session((s) => s.runs.list().length), read.runsBefore),
        "after the replace every weight reads its friends-v2.csv value": async (g) => {
            const edges = await g.session((s) =>
                s.data.edges().map((e) => [[String(e.source), String(e.target)].sort().join(" "), Number(e.weight)]),
            );
            assert.equal(edges.length, Object.keys(revised).length);
            for (const [pair, weight] of edges) assert.equal(weight, revised[pair], pair);
        },
        "the team color binding is still on the Everything layer and Red and Blue differ": async (g) => {
            const { bound, ava, ben } = await g.session((s) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const color = (id) => JSON.stringify(s.styles.explain({ node: id }).merged["node.color"]);
                return {
                    bound: JSON.stringify(own.encode?.["node.color"] ?? null),
                    ava: color("Ava"),
                    ben: color("Ben"),
                };
            });
            assert.match(bound, /team/);
            assert.notEqual(ava, ben, "Ava (Red) and Ben (Blue) differ in color");
        },
        "the note on Ava is kept": async (g) => {
            const notes = await g.session((s) => s.notes.list().map((n) => ({ text: n.text, targets: n.targets })));
            assert.deepEqual(notes, [{ text: "Ava connects the Red and Blue teams", targets: [{ node: "Ava" }] }]);
        },
        "Degree, Betweenness and Louvain results exist": async (g) => {
            for (const key of ["degree", "betweenness", "louvain"]) {
                const values = await resultValues(g, key);
                assert.notEqual(values.Ava, undefined, `${key} on Ava`);
            }
        },
    },

    pending: [{ step: 4, action: "Share a private link or embed", reason: "share-a-link is missing in the app" }],
    knownBugs: [],
};
