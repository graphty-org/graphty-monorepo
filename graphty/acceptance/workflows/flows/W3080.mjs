/**
 * W3080 Map Who Collaborates with Whom in a Project's History: developers linked when they changed
 * the same file (a projection of the change log, each edge's "shared" the number of files the two
 * share), the old identities d7 and d8 merged into d1 and d2, grouped with Leiden (seed 1), ranked
 * by Degree, laid out with a seeded ForceAtlas2 and colored by organization.
 *
 * Correction to the plan, from the source (graphty-element/src/session/join.ts linkOf): a link
 * join's edges carry only the shared count, not the change dates, so there is no time field to
 * window. As the plan's note says, the timeline window is left out of the prepare and the per-window
 * step (set results to rerun, step forward) is pending; the importing and core-periphery steps are
 * pending too, so the walk is empty.
 *
 * Data: fixtures/git-developers.csv (d1-d6 with organization), fixtures/git-aliases.csv (d7 and d8,
 * added as nodes of their own) and fixtures/git-changes.csv, built into fixtures/git-collab.graphty.json
 * by fixtures/build-law-genealogy-evidence-projects.mjs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W3080.
 */
import assert from "node:assert/strict";

import { bind, run } from "../fixtures/prepared-state.mjs";

/** The runs' ids, set in the prepare. */
const RUNS = {};

export default {
    id: "W3080",
    name: "Map Who Collaborates with Whom in a Project's History",
    data: "fixtures/git-collab.graphty.json: developers d1-d8 linked by the files they share in fixtures/git-changes.csv",

    async prepare(p) {
        await p.openProject("git-collab.graphty.json");
        assert.equal(await p.session((s) => s.data.nodes().length), 8);
        await p.session(async (s) => {
            await s.data.mergeNodes(["d1", "d7"], { into: "d1" });
            await s.data.mergeNodes(["d2", "d8"], { into: "d2" });
        });
        RUNS.leiden = await run(p, "leiden", "Leiden", {}, { seed: 1 });
        RUNS.degree = await run(p, "degree", "Degree");
        await p.session(async (s) => {
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
        });
        await bind(p, { channel: "node.color", column: "organization" });
    },

    // every step of the workflow's own is pending
    async walk() {},

    checks: {
        "six developers after the merge, linked developer to developer by the files they share": async (g) => {
            const r = await g.session((s) => ({
                nodes: s.data
                    .nodes()
                    .map((n) => String(n.id))
                    .sort(),
                edges: s.data.edges().map((e) => [String(e.source), String(e.target), e.shared]),
            }));
            assert.deepEqual(r.nodes, ["d1", "d2", "d3", "d4", "d5", "d6"]);
            assert.ok(r.edges.length > 0);
            for (const [a, b, shared] of r.edges) {
                assert.ok(/^d\d$/.test(a) && /^d\d$/.test(b), `${a}-${b}`);
                assert.ok(shared >= 1, `${a}-${b} shares ${shared}`);
            }
        },
        "a Leiden and a Degree result over the graph, each finished": async (g) =>
            assert.deepEqual(
                await g.session((s, ids) => [s.runs.get(ids.leiden).status, s.runs.get(ids.degree).status], RUNS),
                ["succeeded", "succeeded"],
            ),
        "node color is bound to organization": async (g) =>
            assert.match(
                await g.session((s) =>
                    JSON.stringify(
                        s.styles.list().find((l) => l.name === "Everything" && l.target === "node").encode[
                            "node.color"
                        ],
                    ),
                ),
                /organization/,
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
            action: "Set results to rerun and step to the next window",
            reason: "the projected developer-developer edges carry no date (a link join keeps only the shared count), so there is no time field to window; per-window networks need dated projected edges",
        },
        {
            step: 3,
            action: "Compute core-periphery and knowledge spread",
            reason: "missing capability knowledge-distribution-metrics",
        },
    ],
    knownBugs: [],
};
