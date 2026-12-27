/**
 * W3114 Cohesive Subgroups and Positions -- Cliques, k-cores, Equivalence and Blockmodels: the
 * Florentine families with weighted marriage ties, kept to the ties of weight 2 or more, their core
 * numbers computed (k-core) and drawn as node color. Every step of the workflow's own (cliques and
 * factions, the triad census, equivalence positions, the blockmodel image) is pending, so the walk
 * is empty and the checks read the memberships a reader would export.
 *
 * Data: fixtures/florentine-weighted.gml (design/ui/studio/tool/files/florentine.gml with weight 3
 * on the 6 Medici ties, 2 on the 4 Strozzi ties and 1 on the other 10; from
 * fixtures/make-law-genealogy-evidence-files.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W3114.
 */
import assert from "node:assert/strict";

import { bind, run } from "../fixtures/prepared-state.mjs";

/** The k-core run's id, set in the prepare. */
let core;

export default {
    id: "W3114",
    name: "Cohesive Subgroups and Positions -- Cliques, k-cores, Equivalence and Blockmodels",
    data: "fixtures/florentine-weighted.gml: 15 families, 20 marriage ties weighted 3 (Medici), 2 (Strozzi) or 1",

    async prepare(p) {
        await p.openFile("florentine-weighted.gml");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [15, 20]);
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Weight 2 or more",
                rule: { kind: "range", attribute: "data.weight", min: 2 },
            }),
        );
        core = await run(p, "k-core", "Core number");
        await bind(p, { channel: "node.color", run: core, field: "value" });
    },

    // every step of the workflow's own is pending
    async walk() {},

    checks: {
        "the 10 ties of weight 2 or more are the ones shown": async (g) => {
            const weights = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => e.weight));
            assert.equal(weights.length, 10);
            for (const w of weights) assert.ok(w >= 2, String(w));
        },
        "every shown family has a core number": async (g) => {
            const missing = await g.session((s, id) => {
                const path = s.results.path(id);
                return s.data
                    .nodes({ scope: "visible" })
                    .filter((n) => typeof s.styles.valueAt({ node: n.id }, path) !== "number")
                    .map((n) => n.id);
            }, core);
            assert.deepEqual(missing, []);
        },
        "node color is bound to the core number, and the run record names k-core": async (g) => {
            const r = await g.session((s, id) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                return {
                    color: JSON.stringify(own.encode["node.color"]),
                    algorithm: s.runs.get(id).record.algorithm,
                    status: s.runs.get(id).status,
                };
            }, core);
            assert.ok(r.color.includes(core), r.color);
            assert.deepEqual([r.algorithm, r.status], ["k-core", "succeeded"]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Find maximal cliques, n-cliques, k-plexes and factions",
            reason: "missing: no clique, n-clique, k-plex or faction algorithm (positional-subgroup-analysis partial)",
        },
        {
            step: 2,
            action: "Run the triad census",
            reason: "missing: no triad census (statistics-panel partial); the graph is also undirected",
        },
        {
            step: 3,
            action: "Find structural and regular equivalence positions",
            reason: "missing: no equivalence clustering",
        },
        {
            step: 4,
            action: "Permute the matrix into a blockmodel and draw the image",
            reason: "pending shared step show-an-adjacency-matrix (missing)",
        },
    ],
    knownBugs: [],
};
