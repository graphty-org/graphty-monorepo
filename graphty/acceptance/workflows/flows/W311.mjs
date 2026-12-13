/**
 * W311 Positions to Association Networks per Period (Animal Social Networks): eight animals seen
 * together at places over four days, as an association network on a map. Prepared: the animal table
 * and the associations loaded, the association date as the edges' time (in days), Degree, the Map
 * layout at the animals' lat / lon and nodes colored by sex. The walk shows the legend. Rerunning
 * Degree per period and comparing against randomized movement are missing in the app.
 *
 * Correction to the plan: the projection itself (project-shared-value-edges) is proven in its own
 * test and needs the source-steps experiment; this workflow only consumes it, so it loads the
 * plan's alternative, a fixture of the projected edges with their date
 * (fixtures/sighting-associations.csv: one edge per pair of animals per shared visit, written from
 * fixtures/sightings.csv).
 *
 * Data: fixtures/event-actors.csv (the plan's actors.csv: that name holds another table in
 * fixtures/; p01..p08 with lat, lon, sex, age_class), fixtures/sightings.csv (32 sightings: animal,
 * place, date, visit) and fixtures/sighting-associations.csv (32 associations).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W311.
 */
import assert from "node:assert/strict";

import { declareLocation, hideRunLayers, legendNames, mapLayout, runFor, showLegend } from "../prepare-analysis.mjs";
import { bindStyle, csvRows, loadTables } from "../prepare-data.mjs";

// visit to the animals seen there
const VISITS = new Map();
for (const row of csvRows("sightings.csv")) VISITS.set(row.visit, [...(VISITS.get(row.visit) ?? []), row.animal]);

export default {
    id: "W311",
    name: "Positions to Association Networks per Period (Animal Social Networks)",
    data: "fixtures/event-actors.csv (8 animals) with fixtures/sighting-associations.csv (the projection of fixtures/sightings.csv)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "event-actors.csv",
            edges: "sighting-associations.csv",
            roles: { nodes: { key: "id", label: "name" }, edges: { source: "source", target: "target" } },
            directed: false,
        });
        await declareLocation(p);
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [8, 32]);
        await p.session(async (s) => {
            await s.time.setField({ edges: { start: "data.date" } }, { asDates: true });
        });
        const degree = await runFor(p, "degree", "Degree");
        await mapLayout(p);
        await bindStyle(p, "node.color", "sex");
        // Degree's own color layer sits above the Everything layer and would paint over the colors
        // by sex; the reader switches it off to read the map by sex.
        await hideRunLayers(p, [degree]);
    },

    async walk(u) {
        await u.step("9. Show the legend", () => showLegend(u));
    },

    checks: {
        "the legend shows two node entries, F and M": async (g) => {
            const values = await g.session((s) =>
                (s.styles.legend().find((b) => b.channel === "node.color")?.swatches ?? [])
                    .map((w) => String(w.value))
                    .sort(),
            );
            assert.deepEqual(values, ["F", "M"]);
            await legendNames(g, values);
        },
        "every association joins two animals seen at the same visit": async (g) => {
            const edges = await g.session((s) =>
                s.data.edges().map((e) => [String(e.source), String(e.target), e.visit]),
            );
            for (const [a, b, visit] of edges) {
                const seen = VISITS.get(visit) ?? [];
                assert.ok(seen.includes(a) && seen.includes(b), `${a}-${b} at ${visit}`);
            }
        },
        "the nodes sit on the map in the order of their lat / lon": async (g) => {
            const facts = await g.session((s) => ({
                layout: s.layout.id,
                at: s.data
                    .nodes()
                    .map((n) => [Number(n.lon), Number(n.lat), s.positions.get(n.id).x, s.positions.get(n.id).y]),
            }));
            assert.equal(facts.layout, "location-map");
            const byLon = [...facts.at].sort((a, b) => a[0] - b[0]);
            for (let i = 1; i < byLon.length; i++) assert.ok(byLon[i][2] > byLon[i - 1][2], "x grows with longitude");
            const byLat = [...facts.at].sort((a, b) => a[1] - b[1]);
            const ys = byLat.map((r) => r[3]);
            const rising = ys.every((y, i) => i === 0 || y > ys[i - 1]);
            const falling = ys.every((y, i) => i === 0 || y < ys[i - 1]);
            assert.ok(rising || falling, "y follows latitude");
        },
        "nodes are colored by sex, in two colors": async (g) => {
            const rows = await g.session((s) =>
                s.data.nodes().map((n) => [n.sex, s.styles.explain({ node: n.id }).merged["node.color"]?.hex]),
            );
            const bySex = new Map(rows);
            for (const [sex, color] of rows) assert.equal(color, bySex.get(sex), sex);
            assert.equal(new Set(bySex.values()).size, 2);
        },
    },

    pending: [
        {
            step: 5,
            action: "Make Degree rerun for every period",
            reason: "projected shared-value edges carry no date column, so no per-period time field exists (file a bug if confirmed when the test is written); unblocked sooner by a fixture of the projected edges with a date column",
        },
        {
            step: 6,
            action: "Compare against randomized movement (null models)",
            reason: "comparison-view (partial): no randomization or null-model comparison in the app",
        },
    ],
    knownBugs: [],
};
