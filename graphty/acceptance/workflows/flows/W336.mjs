/**
 * W336 Ranked Case List from Detection Rules or Seeded Scores: the parts of a fraud case list the
 * app can make. Prepared: customers, accounts, devices and phones with their shared identifiers and
 * transfers loaded; a "Common identifiers" card taking out any device or phone with more than 50
 * links (d-shared, on 120 customers), made before the runs so they read the discounted graph;
 * Degree and PageRank combined into a Risk score (PageRank weighted 2); confirmed fraud painted
 * red; node shape by type; the canvas filtered to the top-Risk customer's 2-hop neighborhood; and
 * a decision note on that customer. The pattern query, the seeded score from confirmed entities
 * (personalized PageRank is graphty-element only) and the sortable, assignable case list are
 * missing.
 *
 * Data: fixtures/fraud-entities-nodes.csv (400 nodes, 6 confirmed) and
 * fixtures/fraud-entities-edges.csv (900 edges, shares and transfer). c001 shares 12 identifiers,
 * more than any other customer, and is not on d-shared.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W336.
 */
import assert from "node:assert/strict";

import { runFor } from "../prepare-analysis.mjs";
import { bindStyle, oneNoteOn } from "../prepare-data.mjs";
import { card, conditionLayer, layerCount, loadWithRoles } from "../fixtures/process-map-state.mjs";

let top = null;

export default {
    id: "W336",
    name: "Ranked Case List from Detection Rules or Seeded Scores",
    data: "fixtures/fraud-entities-nodes.csv (400 nodes; Key id) and fixtures/fraud-entities-edges.csv (900 edges; From from, To to, Kind kind), directed",

    async prepare(p) {
        await p.openFile("fraud-entities-edges.csv");
        await loadWithRoles(p, {
            nodes: "fraud-entities-nodes.csv",
            edges: "fraud-entities-edges.csv",
            node: { key: "id" },
            edge: { source: "from", target: "to", kind: "kind" },
            directed: true,
        });
        assert.deepEqual(await p.session((s) => s.data.count()), { nodes: 400, edges: 900 });
        await card(p, "Common identifiers", "nodes", [
            {
                op: "except",
                rule: {
                    kind: "all",
                    of: [
                        { kind: "categories", attribute: "data.type", values: ["device", "phone"] },
                        { kind: "degree", min: 51 },
                    ],
                },
            },
        ]);
        const degree = await runFor(p, "degree", "Degree");
        const pagerank = await runFor(p, "pagerank", "PageRank");
        // combine-results-into-a-score
        await p.session(
            (s, r) =>
                s.data.deriveScore(
                    "Risk",
                    [
                        { path: s.results.path(r.degree), weight: 1 },
                        { path: s.results.path(r.pagerank), weight: 2 },
                    ],
                    { kind: "node" },
                ),
            { degree, pagerank },
        );
        await conditionLayer(p, "Confirmed", "node", "data.label == 'confirmed'", { "node.color": "#D62728" });
        await bindStyle(p, "node.shape", "type");
        top = await p.session((s) => {
            const customers = s.data.nodes().filter((n) => n.type === "customer");
            return String(customers.sort((a, b) => Number(b.Risk) - Number(a.Risk))[0].id);
        });
        await p.session(async (s, id) => {
            // filter-to-a-neighborhood: the top-Risk customer, two hops
            await s.visibility.addCondition({
                effect: "keep",
                name: `Case ${id}`,
                rule: { kind: "neighborhood", seeds: [id], depth: 2 },
            });
            // add-a-note: the decision
            await s.notes.add({
                text: "Confirmed: shares two devices with confirmed fraud",
                tags: ["confirmed"],
                targets: [{ node: id }],
            });
        }, top);
    },

    async walk() {},

    checks: {
        "every node has a Risk score and the case is on the top-Risk customer, c001": async (g) => {
            const missing = await g.session((s) => s.data.nodes().filter((n) => typeof n.Risk !== "number").length);
            assert.equal(missing, 0);
            assert.equal(top, "c001");
        },
        "the shown nodes are c001's 2-hop neighborhood, without d-shared": async (g) => {
            const r = await g.session(async (s) => ({
                shown: s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .sort(),
                around: (await s.selection.members({ neighborsOf: ["c001"], depth: 2 })).nodes.map(String),
            }));
            assert.ok(!r.shown.includes("d-shared"));
            assert.deepEqual(r.shown, r.around.filter((id) => id !== "d-shared").sort());
        },
        "Confirmed paints the confirmed nodes in view": async (g) => {
            const inView = await g.session(
                (s) => s.data.nodes({ scope: "visible" }).filter((n) => n.label === "confirmed").length,
            );
            assert.ok(inView > 0);
            assert.equal(await layerCount(g, "Confirmed", "visible"), inView);
        },
        "the decision note is on c001, tagged confirmed": async (g) =>
            oneNoteOn(g, "c001", ["confirmed"], "Confirmed: shares two devices with confirmed fraud"),
    },

    pending: [
        {
            step: 1,
            action: "Define a detection pattern query (shared card plus a transfer) grouped by target",
            reason: "shared step search-for-a-pattern is pending: no pattern search; only Every route between two selected nodes",
        },
        {
            step: 2,
            action: "Rank entities by a seeded score from confirmed bad entities",
            reason: "anomaly-detection element-only: personalized PageRank exists in graphty-element (programmatic only); the Analyze form does not offer seeds",
        },
        { step: 4, action: "Sort the case list and assign cases", reason: "case-list-triage missing: no case list" },
    ],
    knownBugs: [],
};
