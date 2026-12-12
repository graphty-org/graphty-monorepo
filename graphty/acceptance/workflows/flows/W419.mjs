/**
 * W419 Investigator in 3D on a Desktop (GraphXR): people, accounts and dated transfers with a
 * shared-phone ring (one node per phone, linked to each person who holds it). Prepared: nodes colored
 * by type, 3D, ForceAtlas2, the edges' date as the time field, the timeline window on January to
 * March 2024, and Degree and Betweenness combined into a Suspicion score. The walk follows a suspect:
 * Ann found, Neighborhood (G), two hops, Filter to neighbors. An axis or binning layout from a
 * property is missing in the app.
 *
 * Data: fixtures/investigation.graphty.json (entities.csv and relations.csv loaded with their roles,
 * then entities.csv joined again as a link on phone, one node per shared value; built by
 * fixtures/build-research-network-projects.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W419.
 */
import assert from "node:assert/strict";

import { hideRunLayers, runFor, score } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, look } from "../prepare-data.mjs";
import { filterToNeighbors, find, neighborhood, setHops } from "../steps.mjs";

const PHONE_1 = "phone:555-0101";
const PHONE_2 = "phone:555-0202";

export default {
    id: "W419",
    name: "Investigator in 3D on a Desktop (GraphXR)",
    data: "fixtures/investigation.graphty.json (5 people, 4 accounts, 2 shared phones; transfers with dates)",

    async prepare(p) {
        await p.openProject("investigation.graphty.json");
        // 9 entities and 9 relations, plus a node for each phone two people share (Ed's phone is
        // his alone, so the link join makes no node for it) and an edge from each of its 4 holders
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [11, 13]);
        await bindStyle(p, "node.color", "type");
        await p.session((s) => s.layout.setDimension("3d"));
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await p.session(async (s) => {
            await s.time.setField({ edges: { start: "data.date" } }, { asDates: true });
            await s.time.window({ from: "2024-01-01", to: "2024-03-31" });
        });
        const degree = await runFor(p, "degree", "Degree");
        const betweenness = await runFor(p, "betweenness", "Betweenness");
        await score(p, "Suspicion", [degree, betweenness]);
        // the two runs' own color layers sit above the type binding and paint each node by its
        // score: the reader switches them off to read the types
        await hideRunLayers(p, [degree, betweenness]);
    },

    async walk(u) {
        await u.step("2. Expand a suspect's neighbors", async () => {
            await find(u, "Ann");
            // Neighborhood (G) on the selected node, pressed where the Find pick leaves the keyboard:
            // Escape outside a field clears the selection G acts on (as steps.mjs neighborhood says)
            await neighborhood(u, "Ann");
            await setHops(u, 2);
            await filterToNeighbors(u);
        });
    },

    checks: {
        "the shown nodes are Ann's two-hop neighborhood over the whole graph": async (g) => {
            // selection.members is async and answers { nodes, edges }
            const facts = await g.session(async (s) => ({
                shown: [...s.visibility.nodes].map(String).sort(),
                members: (await s.selection.members({ neighborsOf: ["P1"], depth: 2 })).nodes.map(String).sort(),
            }));
            const want = ["A1", "A2", "A3", "A4", "P1", "P2", PHONE_1].sort();
            assert.deepEqual(facts, { shown: want, members: want });
        },
        "nodes are colored by type: person, account and phone each one color": async (g) => {
            const nodes = await g.session((s) => s.data.nodes());
            const colors = await look(g, "node", "node.color");
            const by = {};
            for (const n of nodes) {
                by[n.type ?? "phone"] ??= new Set();
                by[n.type ?? "phone"].add(colors[n.id]);
            }
            assert.deepEqual(Object.keys(by).sort(), ["account", "person", "phone"]);
            for (const set of Object.values(by)) assert.equal(set.size, 1, JSON.stringify(colors));
            assert.equal(new Set(Object.values(by).map((set) => [...set][0])).size, 3, JSON.stringify(colors));
        },
        "the graph is drawn in 3D": async (g) => assert.equal(await g.session((s) => s.layout.dimension), "3d"),
        "the window holds the four ring transfers and not the June one or the December ownerships": async (g) => {
            // Rows are the whole graph's, the rows outsideWindow takes. An edge the walk's neighbor
            // filter hides (P3->A3, P4->A4) is not "outside the window": that reads only edges every
            // filter keeps, so the December ownerships checked are the two Ann's neighborhood shows.
            const outside = await g.session((s) =>
                s.data
                    .edges({ scope: "graph" })
                    .map((e, row) => [`${e.source}->${e.target}`, s.visibility.outsideWindow("edge", row)])
                    .filter(([, out]) => out)
                    .map(([edge]) => edge)
                    .sort(),
            );
            for (const ring of ["A1->A2", "A2->A3", "A3->A4", "A4->A1"]) assert.ok(!outside.includes(ring), ring);
            for (const out of ["A1->A3", "P1->A1", "P2->A2"])
                assert.ok(outside.includes(out), `${out} is outside: ${JSON.stringify(outside)}`);
        },
        "the two shared phones join P1 with P2 and P3 with P4": async (g) => {
            const near = await g.session(
                (s, phones) =>
                    phones.map((phone) =>
                        s.data
                            .edges({ scope: "graph" })
                            .filter((e) => String(e.source) === phone || String(e.target) === phone)
                            .map((e) => (String(e.source) === phone ? String(e.target) : String(e.source)))
                            .sort(),
                    ),
                [PHONE_1, PHONE_2],
            );
            assert.deepEqual(near, [
                ["P1", "P2"],
                ["P3", "P4"],
            ]);
        },
        "every node has a Suspicion score": async (g) => {
            const missing = await g.session((s) =>
                s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => typeof n.Suspicion !== "number")
                    .map((n) => n.id),
            );
            assert.deepEqual(missing, []);
        },
    },

    pending: [
        {
            step: 1,
            action: "Map a property to an axis or bin nodes along an axis",
            reason: "missing (fixed-node-positions): No axis or binning layout",
        },
    ],
    knownBugs: [],
};
