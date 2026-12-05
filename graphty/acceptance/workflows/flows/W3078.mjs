/**
 * W3078 Find Code Only One Person Knows Before They Leave: developers linked to the files they
 * changed (weighted by changes), the two old identities d7 and d8 merged into d1 and d2, kept to the
 * files only a leaving developer has touched and that developer, colored by team. Every step of
 * the workflow's own (importing git history, ownership and truck-factor metrics, rolling files up to
 * components) is pending, so the walk is empty and the checks read the knowledge map.
 *
 * Data: fixtures/git-developers.csv (d1-d6; d5 has left) and fixtures/git-changes.csv (60 changes;
 * f15-f18 changed only by d5; d7 and d8, the old identities in fixtures/git-aliases.csv, are added as
 * nodes from the change rows), built into fixtures/git-knowledge.graphty.json by
 * fixtures/build-law-genealogy-evidence-projects.mjs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W3078.
 */
import assert from "node:assert/strict";

import { bind } from "../fixtures/prepared-state.mjs";
import { csvRows } from "../prepare-data.mjs";

const CHANGES = csvRows("git-changes.csv");
const rowsBy = (...devs) => CHANGES.filter((r) => devs.includes(r.developer)).length;

export default {
    id: "W3078",
    name: "Find Code Only One Person Knows Before They Leave",
    data: "fixtures/git-knowledge.graphty.json: developers d1-d8 and files f01-f20, 60 change edges",

    async prepare(p) {
        await p.openProject("git-knowledge.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [28, 60]);
        await p.session(async (s) => {
            // merge-matching-nodes: each old identity into the developer its email belongs to
            await s.data.mergeNodes(["d1", "d7"], { into: "d1" });
            await s.data.mergeNodes(["d2", "d8"], { into: "d2" });
            const leavers = s.data
                .nodes()
                .filter((n) => n.left === "yes")
                .map((n) => n.id);
            await s.visibility.addCondition({
                effect: "keep",
                name: "Only a leaver knows",
                rule: {
                    kind: "any",
                    of: [
                        { kind: "categories", attribute: "data.left", values: ["yes"] },
                        {
                            kind: "all",
                            of: [
                                { kind: "degree", min: 1, max: 1 },
                                { kind: "neighborhood", seeds: leavers, depth: 1 },
                            ],
                        },
                    ],
                },
            });
        });
        await bind(p, { channel: "node.color", column: "team" });
    },

    // every step of the workflow's own is pending
    async walk() {},

    checks: {
        "d7 and d8 are gone, their changes now d1's and d2's": async (g) => {
            const r = await g.session((s) => {
                // the keep condition hides d1 and d2, so read the whole graph, not what is shown
                const ids = new Set(s.data.nodes({ scope: "graph" }).map((n) => String(n.id)));
                const edgesOf = (id) =>
                    s.data.edges({ scope: "graph" }).filter((e) => e.source === id || e.target === id).length;
                return { gone: ["d7", "d8"].filter((x) => !ids.has(x)), d1: edgesOf("d1"), d2: edgesOf("d2") };
            });
            assert.deepEqual(r, { gone: ["d7", "d8"], d1: rowsBy("d1", "d7"), d2: rowsBy("d2", "d8") });
        },
        "the shown files are exactly f15-f18, each with d5 its only neighbor": async (g) => {
            const r = await g.session((s) => {
                const shown = s.data.nodes({ scope: "visible" }).map((n) => String(n.id));
                const files = shown.filter((id) => id.startsWith("f")).sort();
                return {
                    files,
                    neighbors: files.map((f) =>
                        s.data.neighbors(f, { limit: Infinity }).records.map((x) => String(x.node.id)),
                    ),
                    shown: shown.sort(),
                };
            });
            assert.deepEqual(r.files, ["f15", "f16", "f17", "f18"]);
            for (const n of r.neighbors) assert.deepEqual(n, ["d5"]);
            assert.deepEqual(r.shown, ["d5", "f15", "f16", "f17", "f18"]);
        },
        "node color is bound to team": async (g) =>
            assert.match(
                await g.session((s) =>
                    JSON.stringify(
                        s.styles.list().find((l) => l.name === "Everything" && l.target === "node").encode[
                            "node.color"
                        ],
                    ),
                ),
                /team/,
            ),
    },

    pending: [
        {
            step: 1,
            action: "Import git history (log with per-file change counts)",
            reason: "missing capability version-control-history-import",
        },
        {
            step: 2,
            action: "Compute per-file ownership, knowledge islands and the truck factor",
            reason: "missing capability knowledge-distribution-metrics",
        },
        { step: 3, action: "Roll files up to components", reason: "missing capability containment-hierarchy-rollup" },
    ],
    knownBugs: [],
};
