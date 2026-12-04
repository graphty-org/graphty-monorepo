/**
 * W303 Multilayer and Multiplex Data Import and First Assessment: an event list with two layers
 * (advice and friendship) loaded as one graph with the layers kept apart. Prepared: the layer column
 * declared as the edges' kind, an "Advice layer" card, Connected components (on the advice layer),
 * edges colored by layer and Columns by group over the components. The walk reads the graph overview
 * with the card off (64 edges, repeated pairs), then on (one layer), then off again, and shows the
 * legend. A dedicated multilayer file format is missing in the app.
 *
 * Correction to the plan, from the source: 'Columns by group' needs a node column and events.csv has
 * none, so the layout groups by the components result (the plan's notes say so).
 *
 * Data: fixtures/events.csv (64 events between p01..p08: rows 0..31 advice, 32..63 friendship; each
 * ordered pair once per layer), opened alone.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W303.
 */
import assert from "node:assert/strict";

import { legendNames, runFor, showLegend } from "../prepare-analysis.mjs";
import { bindStyle, filterCard } from "../prepare-data.mjs";
import { graphValues, place, useFilter } from "../steps.mjs";

/**
 * One labeled value of the inspector's Overview section: "Nodes", or "Nodes showing" (as "8 of 8")
 * while a filter is on.
 * @param page the page
 * @param name the value's label
 * @returns its row, as a locator
 */
const overviewRow = (page, name) =>
    page
        .getByRole("complementary", { name: "Inspector" })
        .getByRole("group", { name: "Overview" })
        .getByRole("group", { name: new RegExp(`^${name}( showing)?$`) });

/**
 * Wait until the Overview reads these nodes and edges.
 * @param u the user's hands
 * @param nodes the node count
 * @param edges the edge count
 */
async function overviewReads(u, nodes, edges) {
    // a row's label and value are laid out as contents, with no box of their own, so the row is
    // waited for in the page, not on screen; its text joins label and value with no space ("Nodes8")
    await overviewRow(u.page, "Nodes")
        .filter({ hasText: new RegExp(String.raw`(Nodes|showing)\s*${nodes}\b`) })
        .waitFor({ state: "attached" });
    await overviewRow(u.page, "Edges")
        .filter({ hasText: new RegExp(String.raw`(Edges|showing)\s*${edges}\b`) })
        .waitFor({ state: "attached" });
}

/**
 * The Overview, opened from the Graph place: the Graph button, then Values.
 * @param u the user's hands
 */
async function readOverview(u) {
    await place(u, "Graph");
    await graphValues(u);
}

export default {
    id: "W303",
    name: "Multilayer and Multiplex Data Import and First Assessment",
    data: "fixtures/events.csv (64 events, layer advice x32 and friendship x32), opened alone",

    async prepare(p) {
        await p.openFile("events.csv");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [8, 64]);
        await p.session(async (s) => {
            await s.data.setRole({ kind: "edge", name: "layer" }, "kind");
        });
        await filterCard(p, {
            name: "Advice layer",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "categories", attribute: "data.layer", values: ["advice"] } }],
        });
        const components = await runFor(p, "components", "Connected components");
        await bindStyle(p, "edge.color", "layer");
        await p.session(async (s, run) => {
            await s.layout.set("layers", { options: { seed: 1, groupBy: s.results.path(run) } });
            await s.layout.settle();
        }, components);
    },

    async walk(u) {
        await u.step("2. Confirm parallel edges of different layers were kept separate at load", async () => {
            await place(u, "Data");
            await useFilter(u, "Advice layer", false);
            await readOverview(u);
            await overviewReads(u, 8, 64);
        });
        await u.step("6. Read graph-wide statistics per layer", async () => {
            await place(u, "Data");
            await useFilter(u, "Advice layer", true);
            await readOverview(u);
            await overviewReads(u, 8, 32);
            await place(u, "Data");
            await useFilter(u, "Advice layer", false);
            await readOverview(u);
            await overviewReads(u, 8, 64);
        });
        await u.step("9. Show the legend", () => showLegend(u));
    },

    checks: {
        "the Overview shows 64 edges and the repeated edges graphty-element counts, above 0": async (g) => {
            const repeated = await g.session((s) => s.data.statistics({ scope: "all" }).repeatedEdgeCount);
            assert.ok(repeated > 0);
            assert.match(await overviewRow(g.page, "Edges").innerText(), /\b64\b/);
            const overview = g.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("group", { name: "Overview" });
            assert.match(await overview.innerText(), new RegExp(String.raw`\b${repeated} repeated edges?\b`));
        },
        "with the card on, graphty-element's visible statistics are 8 nodes and 32 edges": async (g) => {
            const st = await g.session(async (s) => {
                const card = s.visibility.conditions.find((c) => c.name === "Advice layer");
                await s.visibility.updateCondition(card.id, { on: true });
                const v = s.data.statistics({ scope: "visible" });
                await s.visibility.updateCondition(card.id, { on: false });
                return [v.nodeCount, v.edgeCount];
            });
            assert.deepEqual(st, [8, 32]);
        },
        "the legend shows edge color by layer: advice and friendship, in two colors": async (g) => {
            const swatches = await g.session((s) =>
                (s.styles.legend().find((b) => b.channel === "edge.color")?.swatches ?? []).map((w) => [
                    String(w.value),
                    w.color,
                ]),
            );
            assert.deepEqual(swatches.map((w) => w[0]).sort(), ["advice", "friendship"]);
            assert.equal(new Set(swatches.map((w) => w[1])).size, 2);
            await legendNames(g, ["advice", "friendship"]);
        },
        "the 64 records hold layer advice x32 and friendship x32, drawn in two colors": async (g) => {
            const rows = await g.session((s) =>
                s.data.edges().map((e) => [e.layer, s.styles.explain({ edge: e.id }).merged["edge.color"]?.hex]),
            );
            assert.equal(rows.filter((r) => r[0] === "advice").length, 32);
            assert.equal(rows.filter((r) => r[0] === "friendship").length, 32);
            const byLayer = new Map(rows);
            for (const [layer, color] of rows) assert.equal(color, byLayer.get(layer), layer);
            assert.notEqual(byLayer.get("advice"), byLayer.get("friendship"));
        },
        "a finished Connected components run is listed": async (g) =>
            assert.ok(
                await g.session((s) =>
                    s.runs.list().some((r) => r.algorithm === "components" && r.status === "succeeded"),
                ),
            ),
    },

    pending: [
        {
            step: 4,
            action: "Import a dedicated multilayer format (one file per layer, multilayer GML or MuxViz)",
            reason: "multilayer-format-import (missing): no multilayer file format importer in graph-io or the app",
        },
    ],
    knownBugs: [],
};
