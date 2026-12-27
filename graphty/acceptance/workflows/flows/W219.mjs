/**
 * W219 Trace, Isolate and Rank Criticality on a Utility Network: a water utility engineer loads
 * pipes and junctions, folds a repeated pipe, paints what lies downstream of the failed junction
 * J12 and the valves that feed it, traces the route from the source, imagines the two valves
 * closed, finds cut vertices and bridges, lays the network out and colors it by valve state with
 * pipes as wide as their diameter. EPANET import and the close-each-pipe sweep are missing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W219.
 * Fixtures: fixtures/water-pipes.csv (34 pipes by flow from the source S, one repeated) and
 * fixtures/water-junctions.csv (28 rows: kind, valve state, customers, lat, lon). J12 is fed only
 * through the valves V3 and V7; closing both cuts off J9, J10 and J12-J16 (214 customers); J5 is a
 * cut vertex and J5-J6 a bridge. Named for the water network because pipes.csv and junctions.csv
 * may belong to other tests. The load is the base open itself, not a project fixture.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, loadTables } from "../prepare-data.mjs";
import {
    cutOff,
    declareLocation,
    fixEveryIssue,
    hideRunLayers,
    layerMembers,
    legendNames,
    mapLayout,
    relativeLayer,
    removalImpact,
    runFor,
    showLegend,
} from "../prepare-analysis.mjs";

const CUT_OFF = ["J10", "J12", "J13", "J14", "J15", "J16", "J9"];
const CUT_OFF_CUSTOMERS = 214;

export default {
    id: "W219",
    name: "Trace, Isolate and Rank Criticality on a Utility Network",
    data: "fixtures/water-pipes.csv (35 rows) with fixtures/water-junctions.csv (28 nodes) as its node table",

    async prepare(p) {
        await loadTables(p, {
            edges: "water-pipes.csv",
            nodes: "water-junctions.csv",
            roles: { nodes: { key: "id" }, edges: { source: "from", target: "to", weight: "diameter_mm" } },
            directed: true,
        });
        const fixed = await fixEveryIssue(p);
        assert.equal(fixed.length, 1, `the repeated pipe: ${fixed.join("; ")}`);
        const components = await runFor(p, "components", "Connected components");
        await relativeLayer(p, "Downstream of J12", [{ kind: "hops", of: { nodes: ["J12"] }, direction: "out" }]);
        await relativeLayer(p, "Valves feeding J12", [
            { kind: "hops", of: { nodes: ["J12"] }, direction: "in" },
            { kind: "categories", attribute: "data.kind", values: ["valve"] },
        ]);
        const path = await p.session(async (s) => {
            const run = s.runs.start(
                "shortest-path",
                { source: "S", target: "J12", direction: "out" },
                { style: { name: "Shortest path" } },
            );
            await run;
            return run.id;
        });
        const removal = await removalImpact(p, { nodes: ["V3", "V7"] });
        const points = await runFor(p, "articulation-points", "Articulation points");
        await runFor(p, "bridges", "Bridges");
        await applyLayout(p, "hierarchical", { options: { start: "S" } });
        await declareLocation(p);
        await mapLayout(p);
        // the app's Run adds a node color layer above the Everything layer for each of these runs
        // (one component's Group 1 alone paints every junction), so the valve-state colors would
        // show on no node and the legend lists a category only where it shows: the engineer
        // switches those layers off. Bridges paints edges only and stays.
        await hideRunLayers(p, [components, path, removal, points]);
        await bindStyle(p, "node.color", "valve_state");
        await bindStyle(p, "edge.width", "diameter_mm");
    },

    async walk(u) {
        await u.step("3. Read the legend card the styling drew", () => showLegend(u, ["open", "closed"]));
    },

    checks: {
        "the legend names the valve states and the diameter width": async (g) => {
            await legendNames(g, ["open", "closed"]);
            const blocks = await g.session((s) => s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b)}`));
            assert.ok(
                blocks.some((b) => b.startsWith("edge.width") && b.includes("diameter_mm")),
                JSON.stringify(blocks),
            );
        },
        "the valves to close are exactly V3 and V7": async (g) =>
            assert.deepEqual(await layerMembers(g, "Valves feeding J12"), ["V3", "V7"]),
        "closing V3 and V7 cuts off the planted junctions and their 214 customers": async (g) => {
            const off = await cutOff(g);
            assert.deepEqual(off, CUT_OFF);
            const customers = await g.session(
                (s, ids) =>
                    s.data
                        .nodes()
                        .filter((n) => ids.includes(String(n.id)))
                        .reduce((sum, n) => sum + n.customers, 0),
                off,
            );
            assert.equal(customers, CUT_OFF_CUSTOMERS);
        },
        "the cut vertex J5 and the bridge pipe J5-J6 are found": async (g) => {
            const found = await g.session((s) => {
                const last = (key) => [...s.runs.list()].reverse().find((r) => r.algorithm === key);
                const points = s.results.get(last("articulation-points").id);
                const bridges = s.results.get(last("bridges").id);
                return {
                    j5: points.node("J5")?.in === true,
                    bridge: s.data
                        .edges()
                        .filter((e) => bridges.edge(e.id)?.in === true)
                        .map((e) => `${e.source}-${e.target}`),
                };
            });
            assert.ok(found.j5, "J5 is a cut vertex");
            assert.ok(found.bridge.includes("J5-J6"), JSON.stringify(found.bridge));
        },
        "the last layout applied, the map, is the current one": async (g) =>
            assert.equal(await g.session((s) => s.layout.id), "location-map"),
    },

    pending: [
        {
            step: 1,
            action: "Open an EPANET .inp or Utility Network geodatabase",
            reason: "open-an-unsupported-format is missing: no reader for these formats",
        },
        {
            step: 2,
            action: "Close each pipe in turn and rank by junctions cut off",
            reason: "run-a-removal-sweep is missing: only single Simulate removing exists; no sweep or sequence",
        },
    ],
    knownBugs: [],
};
