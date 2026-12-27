/**
 * W387 Migration or Commuting Flows as a Network: the flows of 3 or more between 12 places read as
 * a network: PageRank, Betweenness and HITS for the hubs, Louvain and Label propagation for the
 * groups, all run on the filtered graph; on a map, size by PageRank and color by Louvain group.
 * The walk shows the legend. Reorienting edges by the sign of a net flow is missing.
 *
 * Data: fixtures/od-flows.csv (From from, To to, Weight trips) with the design studio's
 * pantries.csv (Key id), directed; P13 left out, the repeated P03 -> P10 row merged.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W387.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { declareLocation, hideRunLayers, mapLayout, runFor } from "../prepare-analysis.mjs";
import { card } from "../fixtures/process-map-state.mjs";
import {
    binding,
    layoutNow,
    legendByKey,
    legendLists,
    openFlows,
    runValues,
    unplaced,
} from "../fixtures/survey-flow-genetics-state.mjs";

export default {
    id: "W387",
    name: "Migration or Commuting Flows as a Network",
    data: "fixtures/od-flows.csv (From from, To to, Weight trips) with design/ui/studio/tool/files/pantries.csv (Key id), directed, unknown ends left out: 12 places, 17 flows after the repeated row is merged",

    async prepare(p) {
        await openFlows(p);
        await card(p, "Flows of 3 or more", "edges", [
            { op: "keep", rule: { kind: "range", attribute: "data.trips", min: 3 } },
        ]);
        const pagerank = await runFor(p, "pagerank", "PageRank");
        const betweenness = await runFor(p, "betweenness", "Betweenness");
        const hits = await runFor(p, "hits", "HITS");
        const louvain = await runFor(p, "louvain", "Louvain");
        const labels = await runFor(p, "label-propagation", "Label propagation");
        // each run's own layer sits above the Everything layer and paints over the bindings below
        await hideRunLayers(p, [pagerank, betweenness, hits, louvain, labels]);
        await declareLocation(p);
        await mapLayout(p);
        await bindStyle(p, "node.size", { run: pagerank });
        await bindStyle(p, "node.color", { run: louvain });
    },

    async walk(u) {
        await u.step("2. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        "the Legend lists the PageRank size scale and the Louvain group colors": async (g) =>
            legendLists(g, ["PageRank", "Louvain"], ["node.size", "node.color"]),
        "all five runs finished": async (g) => {
            for (const key of ["pagerank", "betweenness", "hits", "louvain", "label-propagation"])
                assert.equal((await runValues(g, key)).status, "succeeded", key);
        },
        "P01 has the highest HITS hub score": async (g) => {
            const hubs = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "hits");
                const path = s.results.path(run.id, "hub");
                return Object.fromEntries(s.data.nodes().map((n) => [n.id, s.styles.valueAt({ node: n.id }, path)]));
            });
            const top = Object.entries(hubs).sort((a, b) => b[1] - a[1])[0][0];
            assert.equal(top, "P01", JSON.stringify(hubs));
        },
        "P01, with no incoming flow, has the lowest PageRank": async (g) => {
            const { values } = await runValues(g, "pagerank");
            const low = Math.min(...Object.values(values));
            assert.equal(values.P01, low, JSON.stringify(values));
        },
        "the top 3 by PageRank are the sinks P09, P07 and P12": async (g) => {
            const { values } = await runValues(g, "pagerank");
            const top = Object.entries(values)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 3)
                .map(([id]) => id)
                .sort();
            assert.deepEqual(top, ["P07", "P09", "P12"], JSON.stringify(values));
        },
        "size binds PageRank, color binds Louvain, and the map placed every place": async (g) => {
            assert.match(JSON.stringify((await binding(g, "node.size"))?.by), /pagerank/i);
            assert.match(JSON.stringify((await binding(g, "node.color"))?.by), /louvain/i);
            assert.equal((await layoutNow(g)).id, "location-map");
            assert.deepEqual(await unplaced(g), []);
        },
    },

    pending: [
        {
            step: 1,
            action: "Reverse negative-valued edges and use absolute values as weights",
            reason: "flow-arithmetic (missing): no edge reorientation by sign in the app",
        },
    ],
    knownBugs: [],
};
