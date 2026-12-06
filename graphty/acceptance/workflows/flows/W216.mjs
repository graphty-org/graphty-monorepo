/**
 * W216 Event-at-Location Supply Exposure Response: after an event near Houston, a supply analyst
 * maps supplier sites, selects the four inside the area, paints everything downstream of them,
 * traces one route to a product, colors sites by status and notes the supplier's answer. Selecting
 * by radius and propagating with alternates are missing, so the four sites are selected by id.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W216.
 * Fixtures: fixtures/site-flows.csv (40 directed rows: sites ST01-ST12 to parts K1-K8 to products
 * P1-P6 to customers C1-C4) and fixtures/supplier-sites.csv (12 sites; ST01-ST04 lie within 50 miles
 * of 29.76,-95.37). ST01-ST04 alone feed K1-K3, which reach P1, P2 and C1. Named supplier-sites.csv
 * because sites.csv may belong to another test. A downstream layer holds the selection itself as
 * well as what it feeds (a hops step includes its reference), so the layer is the four sites plus
 * the six they feed. The load is the base open itself, not a project fixture.
 */
import assert from "node:assert/strict";

import { bindStyle, loadTables } from "../prepare-data.mjs";
import {
    declareLocation,
    layerMembers,
    legendNames,
    mapLayout,
    noteOn,
    relativeLayer,
    selectNodes,
    showLegend,
} from "../prepare-analysis.mjs";

const EXPOSED = ["ST01", "ST02", "ST03", "ST04"];
const FED = ["C1", "K1", "K2", "K3", "P1", "P2"];

export default {
    id: "W216",
    name: "Event-at-Location Supply Exposure Response",
    data: "fixtures/site-flows.csv (40 directed rows over 30 nodes) with fixtures/supplier-sites.csv (12 sites) as its node table",

    async prepare(p) {
        await loadTables(p, {
            edges: "site-flows.csv",
            nodes: "supplier-sites.csv",
            roles: { nodes: { key: "id", label: "name" }, edges: { source: "from", target: "to", weight: "revenue" } },
            directed: true,
        });
        await declareLocation(p);
        await mapLayout(p);
        await selectNodes(p, EXPOSED);
        await relativeLayer(p, "Downstream of exposed", [{ kind: "hops", of: "selection", direction: "out" }]);
        await p.session(async (s) => {
            const run = s.runs.start(
                "shortest-path",
                { source: "ST01", target: "P1", direction: "all" },
                { style: { name: "Shortest path" } },
            );
            await run;
        });
        await bindStyle(p, "node.color", "status");
        await noteOn(p, "Supplier confirms 2-week outage", "ST01");
    },

    async walk(u) {
        await u.step("3. Read the legend card the styling drew", () => showLegend(u));
    },

    checks: {
        "the legend names the status colors and the Downstream of exposed layer": (g) =>
            legendNames(g, ["active", "at-risk", "Downstream of exposed"]),
        "the footprint is drawn on the map": async (g) =>
            assert.equal(await g.session((s) => s.layout.id), "location-map"),
        "the selection is the four exposed sites": async (g) =>
            assert.deepEqual(await g.session((s) => s.selection.nodes.map(String).sort()), EXPOSED),
        "the Downstream of exposed layer holds the four sites and exactly what they feed": async (g) =>
            assert.deepEqual(await layerMembers(g, "Downstream of exposed"), [...FED, ...EXPOSED].sort()),
        "one note, on ST01": async (g) => {
            const notes = await g.session((s) => s.notes.list().map((n) => ({ text: n.text, targets: n.targets })));
            assert.deepEqual(notes, [{ text: "Supplier confirms 2-week outage", targets: [{ node: "ST01" }] }]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Select every site within 50 or 100 miles of the event, or inside the hazard polygon",
            reason: "select-a-map-area is element-only: graphty-element has box and lasso selection; the app never turns it on",
        },
        {
            step: 2,
            action: "Propagate the outage honoring alternates and inventory",
            reason: "propagate-a-dependency-failure is missing everywhere",
        },
    ],
    knownBugs: [],
};
