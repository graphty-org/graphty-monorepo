/**
 * W224 Supply Chain Network Design - Baseline, Optimized Baseline and What-If: a network designer
 * loads the baseline lanes, joins the locations with spaces ignored (a padded id), maps the network with lanes as
 * wide as their volume and locations colored by type, finds the most flow from plant P1 to customer
 * C1, saves a regional camera and compares the alternative design (warehouse W6 closed, its lanes
 * moved to W2) before and after. There is no cost optimizer; the scenario table is the joined data.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W224.
 * The Join workspace's Before / After switch exists only under the source-steps experiment, so the
 * prepare opens the app with it on (the app reads experiments from its address, ?features=).
 * Differences from the plan, by the source: B flips the preview only in the Join workspace, so the
 * replace draft is opened there (Join +), not over the canvas.
 * Fixtures: fixtures/design-lanes.csv (40 lanes: 4 plants, 6 warehouses, 15 customers),
 * fixtures/design-lanes-alt.csv (W6's 7 lanes moved to W2, 40 lanes) and fixtures/design-locations.csv
 * (type, lat, lon, capacity, fixed cost; 'W3 ' has a trailing space). The most flow from P1 to C1 by
 * volume is 380 (worked out from the file). The load is the base open itself, not a project fixture.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { bindStyle, fixturePath, joinOntoNodes, loadTables } from "../prepare-data.mjs";
import {
    declareLocation,
    flipBeforeAfter,
    hideRunLayers,
    mapLayout,
    openCompareDraft,
    showLegend,
} from "../prepare-analysis.mjs";

/**
 * Open the app with the source-steps experiment on, beside any the run was given: the app reads its
 * experiments from the address once, as it loads, so this comes before the base open.
 * @param p the prepared state's helpers
 */
async function withSourceSteps(p) {
    const url = new URL(p.page.url());
    const on = new Set((url.searchParams.get("features") ?? "").split(",").filter(Boolean)).add("source-steps");
    url.searchParams.set("features", [...on].join(","));
    await p.page.goto(url.href);
}
const read = { join: null, w3: null, widths: null };

export default {
    id: "W224",
    name: "Supply Chain Network Design - Baseline, Optimized Baseline and What-If",
    data: "fixtures/design-lanes.csv (40 lanes), fixtures/design-locations.csv (25 locations); fixtures/design-lanes-alt.csv as the alternative",

    async prepare(p) {
        await withSourceSteps(p);
        await loadTables(p, {
            edges: "design-lanes.csv",
            roles: { edges: { source: "from", target: "to", weight: "volume" } },
            directed: true,
        });
        // 'W3 ' matches node W3 only with the Join's Ignore spaces on: the padded value is a join key,
        // which never lands on a node column, so no data issue lists it
        read.join = await joinOntoNodes(
            p,
            "design-locations.csv",
            "id",
            ["type", "lat", "lon", "capacity", "fixed_cost"],
            {
                ignoreSpaces: true,
            },
        );
        await declareLocation(p);
        await mapLayout(p);
        await bindStyle(p, "edge.width", "volume");
        await bindStyle(p, "node.color", "type");
        const flow = await p.session(async (s) => {
            // the lanes' volume was loaded as a weight with no meaning, which a capacity reader leaves
            // unread (weight.meaning-mismatch, so every lane carries 1): the run is told volume is
            // the capacity
            const run = s.runs.start(
                "max-flow",
                { source: "P1", sink: "C1", weight: { attribute: "volume", meaning: "capacity" } },
                { style: { name: "Most flow" } },
            );
            await run;
            await s.views.save([{ name: "Gulf region" }]);
            return run.id;
        });
        // the most flow's mark draws its lanes three times the default width over the volume
        // binding, so the reader switches it off to read the flow map
        await hideRunLayers(p, [flow]);
        // read before the alternative draft opens: while its After side is drawn, the graph read is
        // the draft's
        read.w3 = await p.session((s) => {
            const n = s.data.nodes({ scope: "all" }).find((x) => x.id === "W3");
            return n ? { type: n.type, lat: n.lat, lon: n.lon } : null;
        });
        // the widths are read here too: the After side draws the draft in its card colors, not the
        // styled flow map
        read.widths = await p.session((s) => {
            const edges = [...s.data.edges()].sort((a, b) => b.volume - a.volume);
            const width = (e) => s.styles.explain({ edge: e.id }).merged["edge.width"];
            return { high: width(edges[0]), low: width(edges.at(-1)), volumes: [edges[0].volume, edges.at(-1).volume] };
        });
        await openCompareDraft(p, {
            file: "design-lanes-alt.csv",
            text: readFileSync(fixturePath("design-lanes-alt.csv"), "utf8"),
            replace: true,
        });
    },

    async walk(u) {
        await u.step("1. Read the legend card the styling drew", () =>
            // the legend card is a canvas overlay, and the Join workspace the next step opens covers
            // the canvas, so the card's entries are read here, while it is on screen
            showLegend(u, ["Color: type", "Edge width: volume", "plant", "warehouse", "customer"]),
        );
        await u.step("2. Compare the baseline and an alternative design before and after", () => flipBeforeAfter(u));
    },

    checks: {
        "the legend keys the volume width": async (g) => {
            const blocks = await g.session((s) => s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b)}`));
            assert.ok(
                blocks.some((b) => b.startsWith("edge.width") && b.includes("volume")),
                JSON.stringify(blocks),
            );
        },
        "the padded id 'W3 ' matched with spaces ignored, so W3 carries its location row": () => {
            assert.deepEqual(
                { matched: read.join?.matched, notInGraph: read.join?.notInGraph },
                { matched: 25, notInGraph: 0 },
            );
            assert.deepEqual(read.w3, { type: "warehouse", lat: 30.8, lon: -92 });
        },
        "on the After side W6 has no lanes and W2 holds its own 6 and W6's 7": async (g) => {
            const lanes = await g.session((s) => {
                const count = { side: s.data.currentDraft()?.side, W2: 0, W6: 0 };
                for (const e of s.data.edges())
                    for (const end of [e.source, e.target]) if (end === "W2" || end === "W6") count[end]++;
                return count;
            });
            assert.deepEqual(lanes, { side: "after", W2: 13, W6: 0 });
        },
        "the flow map is on the map, the highest-volume lane wider than the lowest": async (g) => {
            const facts = { layout: await g.session((s) => s.layout.id), ...read.widths };
            assert.equal(facts.layout, "location-map");
            assert.ok(facts.high > facts.low, JSON.stringify(facts));
        },
        "the most flow from P1 to C1 is 380": async (g) => {
            const flow = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "max-flow");
                return s.results.get(run.id).graph.maxFlow;
            });
            assert.equal(flow, 380);
        },
        "the Gulf region camera is saved": async (g) => assert.ok(await g.session((s) => s.views.has("Gulf region"))),
    },

    pending: [],
    knownBugs: [],
};
