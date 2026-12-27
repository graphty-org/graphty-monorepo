/**
 * W221 Cross-Sector Dependency and Cascading Impact Analysis: an emergency planner loads which
 * facility depends on which, joins the facility table, folds a repeated row, maps the facilities,
 * colors edges by dependency type and facilities by lifeline, paints what depends on substation P1,
 * traces P1 to the hospital, imagines P1 lost and sets the failure time as the timeline's field.
 * The 12-hour cascade, OR-input propagation and hazard-polygon selection are missing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W221.
 * Fixtures: fixtures/lifeline-dependencies.csv (40 rows over 21 facilities, one repeated) and
 * fixtures/lifeline-facilities.csv (sector, lifeline, backup hours, lat, lon). P1 alone feeds H1,
 * W1 and C1, which alone feed H2, W2 and C2. Named for lifelines because dependencies.csv and
 * facilities.csv may belong to other tests. territories.csv is not made: the plan does not prepare
 * the territory layer. A downstream layer holds its reference as well, so the layer is P1 and its
 * six dependents. The load is the base open itself, not a project fixture.
 */
import assert from "node:assert/strict";

import { bindStyle, joinOntoNodes, loadTables } from "../prepare-data.mjs";
import {
    cutOff,
    declareLocation,
    fixEveryIssue,
    layerMembers,
    legendNames,
    mapLayout,
    relativeLayer,
    removalImpact,
    showLegend,
} from "../prepare-analysis.mjs";

const DEPENDENTS = ["C1", "C2", "H1", "H2", "W1", "W2"];

export default {
    id: "W221",
    name: "Cross-Sector Dependency and Cascading Impact Analysis",
    data: "fixtures/lifeline-dependencies.csv (40 directed rows) and fixtures/lifeline-facilities.csv (21 facilities)",

    async prepare(p) {
        await loadTables(p, {
            edges: "lifeline-dependencies.csv",
            roles: { edges: { source: "from", target: "to", kind: "dep_type", time: "fail_time" } },
            directed: true,
        });
        await joinOntoNodes(p, "lifeline-facilities.csv", "id", ["sector", "lifeline", "backup_hours", "lat", "lon"]);
        const fixed = await fixEveryIssue(p);
        assert.equal(fixed.length, 1, `the repeated row: ${fixed.join("; ")}`);
        await declareLocation(p);
        await mapLayout(p);
        await bindStyle(p, "edge.color", "dep_type");
        await bindStyle(p, "node.color", "lifeline");
        await relativeLayer(p, "Downstream of substation", [{ kind: "hops", of: { nodes: ["P1"] }, direction: "out" }]);
        await p.session(async (s) => {
            const run = s.runs.start(
                "shortest-path",
                { source: "P1", target: "H1", direction: "all" },
                { style: { name: "Shortest path" } },
            );
            await run;
        });
        await removalImpact(p, { nodes: ["P1"] });
        await p.session((s) => s.time.setField({ edges: { start: "data.fail_time" } }, { asDates: true }));
    },

    async walk(u) {
        await u.step("1. Read the legend card the styling drew", () => showLegend(u));
    },

    checks: {
        "the legend names the lifeline colors and the dependency type colors": async (g) => {
            await legendNames(g, ["energy", "water", "communications", "health"]);
            await legendNames(g, ["power", "comms"]);
        },
        "the Downstream of substation layer is P1 and its dependents, and losing P1 cuts off the same": async (g) => {
            assert.deepEqual(await layerMembers(g, "Downstream of substation"), ["P1", ...DEPENDENTS].sort());
            assert.deepEqual(await cutOff(g), DEPENDENTS);
        },
        "every facility carries lifeline and backup_hours": async (g) => {
            const missing = await g.session((s) =>
                s.data
                    .nodes()
                    .filter((n) => !n.lifeline || typeof n.backup_hours !== "number")
                    .map((n) => n.id),
            );
            assert.deepEqual(missing, []);
        },
        "the facilities are drawn on the map": async (g) =>
            assert.equal(await g.session((s) => s.layout.id), "location-map"),
        "the timeline reads fail_time": async (g) =>
            assert.match(JSON.stringify(await g.session((s) => s.time.field)), /fail_time/),
    },

    pending: [
        {
            step: 2,
            action: "Step the cascade in 12-hour increments honoring backup durations",
            reason: "simulate-a-cascade is missing everywhere",
        },
        {
            step: 3,
            action: "Propagate failure honoring alternates (OR inputs)",
            reason: "propagate-a-dependency-failure is missing everywhere",
        },
        {
            step: 4,
            action: "Select facilities inside a hazard polygon",
            reason: "select-a-map-area is element-only: graphty-element has box and lasso selection; the app never turns it on",
        },
    ],
    knownBugs: [],
};
