/**
 * W3079 Find Files and Teams That Keep Changing Together: ten files linked when they change in the
 * same commit (a projection of 40 commit rows, each edge's "shared" the number of commits the two
 * files share), kept to pairs changing together at least 3 times, edge width by that count, drawn
 * top to bottom (Layered, Graphviz). Every step of the workflow's own (importing git history,
 * rolling up to components and teams, comparing with the import graph, socio-technical congruence,
 * a coupling matrix) is pending, so the walk is empty and the checks read the coupling graph.
 *
 * Correction to the plan, from the source (graphty-element/src/session/join.ts linkOf): a link
 * join's edges carry only the shared count, not the commit date, so the timeline window the plan
 * prepares on them is left out, as the plan's note says to.
 *
 * Data: fixtures/git-files.csv (f01-f10 in components core, ui, data) and fixtures/git-commits.csv
 * (c01-c15; f02 and f07 change together in six commits), built into fixtures/git-coupling.graphty.json
 * by fixtures/build-law-genealogy-evidence-projects.mjs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W3079.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";

export default {
    id: "W3079",
    name: "Find Files and Teams That Keep Changing Together",
    data: "fixtures/git-coupling.graphty.json: 10 files linked by the commits of fixtures/git-commits.csv",

    async prepare(p) {
        await p.openProject("git-coupling.graphty.json");
        assert.equal(await p.session((s) => s.data.nodes().length), 10);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Changed together 3 or more times",
                rule: { kind: "range", attribute: "data.shared", min: 3 },
            });
            await s.layout.set("graphviz-dot", { options: { rankdir: "TB" } });
            await s.layout.settle();
        });
        await bindStyle(p, "edge.width", "shared");
    },

    // every step of the workflow's own is pending
    async walk() {},

    checks: {
        "every shown edge's files changed together at least 3 times": async (g) => {
            const shared = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => e.shared));
            assert.ok(shared.length > 0);
            for (const n of shared) assert.ok(n >= 3, String(n));
        },
        "f02-f07 is shown with 6 shared commits and joins two components: a hidden dependency": async (g) => {
            const r = await g.session((s) => {
                const e = s.data
                    .edges({ scope: "visible" })
                    .find((x) => [x.source, x.target].sort().join(" ") === "f02 f07");
                return e
                    ? { shared: e.shared, components: [s.data.node("f02").component, s.data.node("f07").component] }
                    : null;
            });
            assert.ok(r, "the f02-f07 edge is shown");
            assert.equal(r.shared, 6);
            assert.notEqual(r.components[0], r.components[1]);
        },
        "edge width is bound to the shared count": async (g) =>
            assert.match(
                await g.session((s) =>
                    JSON.stringify(
                        s.styles.list().find((l) => l.name === "Everything" && l.target === "edge").encode[
                            "edge.width"
                        ],
                    ),
                ),
                /shared/,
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
            action: "Roll files up to components and teams",
            reason: "missing capability containment-hierarchy-rollup",
        },
        {
            step: 3,
            action: "Compare coupling with the static import graph",
            reason: "pending shared step diff-two-graph-versions (element-only)",
        },
        {
            step: 4,
            action: "Compare team communication with coordination needs",
            reason: "missing capability socio-technical-congruence",
        },
        { step: 5, action: "Show a coupling matrix", reason: "pending shared step show-an-adjacency-matrix (missing)" },
    ],
    knownBugs: [],
};
