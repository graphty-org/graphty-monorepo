/**
 * W438 Check a Network Pharmacology Result for Robustness and Provenance: a compound-target network
 * with a second database's targets merged in and frequent hitters flagged; predicted edges are
 * dropped and Degree is run at three STRING score cutoffs, each run recording the filters it ran
 * under. Every runnable step is a shared step, so the test is the prepared state and the
 * deliverable check; identifier mapping and a side-by-side hub comparison are pending.
 *
 * w438-edges.csv: 60 compound-target rows, 25 predicted and 35 experimental; 40, 28 and 12 rows
 * score at least 0.4, 0.7 and 0.9; two rows name the compound 'c1' where the node table has 'C1'.
 *
 * Differences from the plan, from the source:
 *  - the tables are loaded through graphty-element after "Open a file" (load-tables-with-column-roles'
 *    own call), not from a saved project; 'c1' is an end no node row gives, so the load adds it
 *    as a node of its own;
 *  - the db2 targets are joined onto the nodes by id as Node values with Unmatched rows "Add" (the
 *    join screen's choices): matching ids are the same nodes and take the db2 name, and the 4 ids
 *    no node has become new nodes. Adding the file as rows (mode "merge") would leave the matched
 *    nodes as they were, without the db2 name;
 *  - starting the same algorithm again on a changed graph is a new run, so the three Degree runs
 *    are started one per cutoff (rerun-a-stale-result reruns one run in place).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W438.
 */
import assert from "node:assert/strict";

import { joinOntoNodes, loadTables } from "../prepare-data.mjs";
import { runFor } from "../prepare-analysis.mjs";

/**
 * add-a-filter-card: a Keep card on the edges' score.
 * @param p the prepared-state helpers
 * @param min the lowest score kept
 * @returns the card's id
 */
const scoreCard = (p, min) =>
    p.session(
        async (s, m) =>
            (
                await s.visibility.addCondition({
                    effect: "keep",
                    name: `STRING ${m}`,
                    rule: { kind: "range", attribute: "data.score", min: m },
                })
            ).id,
        min,
    );

/**
 * One card on or off.
 * @param p the prepared-state helpers
 * @param id the card
 * @param on whether it is on
 * @returns when it is written
 */
const turn = (p, id, on) => p.session((s, o) => s.visibility.updateCondition(o.id, { on: o.on }), { id, on });

export default {
    id: "W438",
    name: "Check a Network Pharmacology Result for Robustness and Provenance",
    data: "fixtures/w438-nodes.csv (26 nodes), w438-edges.csv (60 edges), w438-db2-targets.csv and w438-frequent-hitters.csv",

    async prepare(p) {
        await loadTables(p, {
            nodes: "w438-nodes.csv",
            edges: "w438-edges.csv",
            roles: { nodes: { key: "id", kind: "kind" }, edges: { source: "from", target: "to", weight: "score" } },
            directed: false,
        });
        await joinOntoNodes(p, "w438-db2-targets.csv", "id", ["name"], { unmatchedRows: "add" });
        await joinOntoNodes(p, "w438-frequent-hitters.csv", "compound", ["frequentHitter"]);
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "exclude",
                name: "No predicted edges",
                rule: { kind: "categories", attribute: "data.evidence", values: ["predicted"] },
            }),
        );
        const c04 = await scoreCard(p, 0.4);
        await runFor(p, "degree", "Degree");
        const c07 = await scoreCard(p, 0.7);
        await turn(p, c07, false);
        const c09 = await scoreCard(p, 0.9);
        await turn(p, c09, false);
        await turn(p, c04, false);
        await turn(p, c07, true);
        await runFor(p, "degree", "Degree");
        await turn(p, c07, false);
        await turn(p, c09, true);
        await runFor(p, "degree", "Degree");
        // back to the first cutoff, the state the deliverable is read in
        await turn(p, c09, false);
        await turn(p, c04, true);
    },

    async walk() {},

    checks: {
        "'C1' and 'c1' are two nodes, and no case variant is reported for them (a recorded gap)": async (g) => {
            const { ids, variants } = await g.session((s) => ({
                ids: ["C1", "c1"].filter((id) => s.data.node(id)),
                variants: s.data.issues().filter((i) => i.code === "case-variant").length,
            }));
            assert.deepEqual(ids, ["C1", "c1"]);
            assert.equal(variants, 0);
        },
        "the db2 targets added 4 new nodes and matched 11, with no duplicates": async (g) => {
            const { targets, unique, named } = await g.session((s) => {
                const ids = s.data
                    .nodes({ scope: "graph" })
                    .map((n) => String(n.id))
                    .filter((id) => /^T\d+$/.test(id));
                return {
                    targets: ids.length,
                    unique: new Set(ids).size,
                    named: ids.filter((id) => s.data.node(id).name !== undefined).length,
                };
            });
            assert.equal(targets, 24);
            assert.equal(unique, 24);
            assert.equal(named, 15);
        },
        "the 2 frequent hitters carry frequentHitter = true": async (g) => {
            const hits = await g.session((s) =>
                s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => n.frequentHitter === true || n.frequentHitter === "true")
                    .map((n) => String(n.id))
                    .sort(),
            );
            assert.deepEqual(hits, ["C2", "C3"]);
        },
        "with only 'No predicted edges' on, the 35 experimental edges show": async (g) => {
            const n = await g.session(async (s) => {
                const was = s.visibility.conditions.map((c) => [c.id, c.on !== false, c.name]);
                for (const [id, , name] of was)
                    await s.visibility.updateCondition(id, { on: name === "No predicted edges" });
                const shown = s.visibility.summary.visibleEdges;
                for (const [id, on] of was) await s.visibility.updateCondition(id, { on });
                return shown;
            });
            assert.equal(n, 35);
        },
        "three Degree runs exist, each recording the score card it ran under": async (g) => {
            const records = await g.session((s) =>
                s.runs
                    .list()
                    .filter((r) => r.algorithm === "degree")
                    .map((r) => JSON.stringify(s.runs.get(r.id).record)),
            );
            assert.equal(records.length, 3);
            for (const [i, cut] of ["0.4", "0.7", "0.9"].entries())
                assert.ok(records[i].includes(`STRING ${cut}`) || records[i].includes(`"min":${cut}`), records[i]);
        },
        "every edge carries its source and evidence columns": async (g) => {
            const values = await g.session((s) =>
                s.data
                    .edges({ scope: "graph" })
                    .map((e) => [
                        s.styles.valueAt({ edge: e.id }, "data.source"),
                        s.styles.valueAt({ edge: e.id }, "data.evidence"),
                    ]),
            );
            assert.equal(values.length, 60);
            for (const [source, evidence] of values) {
                assert.ok(["STRING", "ChEMBL", "BindingDB"].includes(source), JSON.stringify(values.slice(0, 3)));
                assert.ok(["predicted", "experimental"].includes(evidence), evidence);
            }
        },
    },

    pending: [
        {
            step: 1,
            action: "Map identifiers across databases (symbols, UniProt, Entrez) with unmatched ids listed",
            reason: "identifier-mapping (pending: missing; shared step map-identifiers): no identifier mapping step; it would also fold id case variants such as 'C1' and 'c1', which graphty-element's issue check skips (id and edge-end columns are never checked for case variants)",
        },
        {
            step: 2,
            action: "Compare hub lists at three cutoffs side by side",
            reason: "comparison-view (pending: missing; shared step compare-networks-side-by-side): no side-by-side comparison of runs",
        },
    ],
    knownBugs: [],
};
