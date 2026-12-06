/**
 * W220 Street-Network Centrality, Accessibility and Link Criticality: a transport planner loads a
 * street grid with its intersections, keeps the largest component, reads lengths as distances, runs
 * node and edge betweenness, the shortest and the widest route across town, imagines the flood-prone
 * link gone, scores accessibility, maps the streets as wide as their edge betweenness and compares the
 * flooded network before and after. OSM import, radius-limited centrality, the study-area buffer, the
 * link sweep and selecting a flood zone are missing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W220.
 * The Join workspace's Before / After switch exists only under the source-steps experiment, so the
 * prepare opens the app with it on (the app reads experiments from its address, ?features=).
 * Differences from the plan, by the source: B flips the preview only in the Join workspace, so the
 * replace draft is opened there (Join +), not over the canvas.
 * Fixtures: fixtures/streets.csv (link, from, to, length_m; 67 links between 40 intersections A1-E8),
 * fixtures/streets-flooded.csv (the same without link L-flood, E4-E5) and fixtures/streets-nodes.csv
 * (lat, lon, live). L-flood is the only bridge, to the four intersections E5-E8. graphty-element's
 * edge betweenness counts shortest paths in hops (its caveat paths.hop-lengths), not meters, and by
 * hops L65 (D5-E4, the street feeding the bridge) is crossed most (NetworkX: L65 0.189, L-flood
 * 0.185; weighted by length L-flood would lead). The shortest route from A1 to E8 is 982 m (worked
 * out with NetworkX). The load is the base open itself, not a project fixture.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { bindStyle, filterCard, fixturePath, loadTables } from "../prepare-data.mjs";
import {
    declareLocation,
    flipBeforeAfter,
    hideRunLayers,
    mapLayout,
    openCompareDraft,
    removalImpact,
    runFor,
    score,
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
/**
 * For checks: the side of the open draft drawn now, the edges the graph holds on that side, and the
 * draft's edge totals before and after the commit.
 * @param g the readers
 * @returns the side, the drawn edges, and the totals before and after
 */
const drawnSide = (g) =>
    g.session((s) => {
        const draft = s.data.currentDraft();
        const totals = draft?.preview();
        return {
            side: draft?.side,
            drawn: s.data.edges({ scope: "graph" }).map((e) => ({ ...e })),
            before: totals?.before.edges,
            after: totals?.after.edges,
        };
    });

/** What the prepare read of the drawing before the flooded draft opened. */
const read = { ranked: null, noIndex: null };

export default {
    id: "W220",
    name: "Street-Network Centrality, Accessibility and Link Criticality",
    data: "fixtures/streets.csv (67 links) with fixtures/streets-nodes.csv (40 intersections); fixtures/streets-flooded.csv as the flooded network",

    async prepare(p) {
        await withSourceSteps(p);
        await loadTables(p, {
            edges: "streets.csv",
            nodes: "streets-nodes.csv",
            roles: {
                nodes: { key: "id" },
                edges: { edgeId: "link", source: "from", target: "to", weight: "length_m" },
            },
            directed: false,
        });
        await runFor(p, "components", "Connected components");
        await filterCard(p, {
            name: "Largest component",
            side: "nodes",
            steps: [{ op: "keep", rule: { kind: "member", of: "largest-component" } }],
        });
        await p.session((s) => s.config.set({ data: { knownFields: { edgeWeightMeaning: "distance" } } }));
        const betweenness = await runFor(p, "betweenness", "Betweenness");
        const edgeBetweenness = await runFor(p, "edge-betweenness", "Edge betweenness");
        const shortest = await p.session(async (s) => {
            const path = s.runs.start(
                "shortest-path",
                { source: "A1", target: "E8" },
                { style: { name: "Shortest path" } },
            );
            await path;
            return path.id;
        });
        const flow = await runFor(p, "max-flow", "Most flow", { source: "A1", sink: "E8" });
        // the link column is each street's own id (its edgeId role); graphty-element names edges by
        // its own session ids, so the flooded street is found by its link
        const floodEdge = await p.session(
            (s) => s.data.edges({ scope: "graph" }).find((e) => e.link === "L-flood")?.id ?? null,
        );
        assert.notEqual(floodEdge, null, "the streets load keeps each street's link");
        const removal = await removalImpact(p, { edges: [floodEdge] });
        const closeness = await runFor(p, "closeness", "Closeness");
        await score(p, "Accessibility index", [closeness, betweenness]);
        await declareLocation(p);
        await mapLayout(p);
        await bindStyle(p, "edge.width", { run: edgeBetweenness, field: "value" });
        // the shortest path's, the most flow's and the removal's marks draw their edges three times
        // the default width over the Edge betweenness binding, so the reader switches them off
        await hideRunLayers(p, [shortest, flow, removal]);
        // read before the flooded draft opens: while its After side is drawn, the graph read is the
        // draft's, which no longer holds L-flood, and it is drawn in the draft's card colors
        read.ranked = await p.session((s, run) => {
            const path = s.results.path(run);
            const rows = s.data.edges().map((e) => ({
                link: e.link,
                value: s.styles.valueAt({ edge: e.id }, path),
                width: s.styles.explain({ edge: e.id }).merged["edge.width"],
            }));
            return {
                value: [...rows].sort((a, b) => b.value - a.value)[0].link,
                width: [...rows].sort((a, b) => b.width - a.width)[0].link,
                missing: rows.filter((r) => typeof r.value !== "number").length,
            };
        }, edgeBetweenness);
        read.noIndex = await p.session((s) => {
            const nodes = s.data.nodes();
            return {
                count: nodes.length,
                missing: nodes.filter((n) => typeof n["Accessibility index"] !== "number").map((n) => n.id),
            };
        });
        await openCompareDraft(p, {
            file: "streets-flooded.csv",
            text: readFileSync(fixturePath("streets-flooded.csv"), "utf8"),
            replace: true,
        });
    },

    async walk(u) {
        // the card is read here: step 7 opens the Join workspace, and the app hides the canvas's
        // legend card while a workspace is open (graphty/src/workspace/canvas/CanvasOverlays.tsx)
        await u.step("6. Read the legend card the styling drew", () => showLegend(u, ["Edge width: Edge betweenness"]));
        await u.step("7. Compare the network before and after the flood", () => flipBeforeAfter(u));
    },

    checks: {
        "the legend names the Edge betweenness width": async (g) => {
            // the card listed the section in step 6 (it is hidden under the Join workspace now);
            // graphty-element's legend holds the edge width block, by edge betweenness
            const blocks = await g.session((s) => s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b)}`));
            assert.ok(
                blocks.some((b) => b.startsWith("edge.width") && /betweenness/i.test(b)),
                JSON.stringify(blocks),
            );
        },
        "the After side draws one link fewer, with the flooded link gone": async (g) => {
            const st = await drawnSide(g);
            assert.equal(st.side, "after");
            assert.equal(st.drawn.length, st.before - 1, JSON.stringify({ drawn: st.drawn.length, before: st.before }));
            // every drawn street still carries its link, so the flooded one's absence is real
            assert.deepEqual(
                st.drawn.filter((e) => typeof e.link !== "string"),
                [],
            );
            assert.deepEqual(
                st.drawn.filter((e) => e.link === "L-flood"),
                [],
            );
        },
        "L65, the street feeding the bridge, has the highest edge betweenness and is drawn widest": () =>
            assert.deepEqual(read.ranked, { value: "L65", width: "L65", missing: 0 }),
        "the shortest route from A1 to E8 is 982 m": async (g) => {
            const cost = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                return s.results.get(run.id).graph.cost;
            });
            assert.equal(cost, 982);
        },
        // read in the prepare: the After side draws the flooded draft, not the scored network
        "every intersection carries the Accessibility index": () =>
            assert.deepEqual(read.noIndex, { count: 40, missing: [] }),
    },

    pending: [
        {
            step: 1,
            action: "Open an OSM extract, GeoJSON or GTFS feed",
            reason: "open-an-unsupported-format is missing: no reader for these formats",
        },
        {
            step: 2,
            action: "Compute betweenness and closeness limited to 400 m and 800 m radii, one column per radius",
            reason: "run-radius-limited-centrality is missing",
        },
        {
            step: 3,
            action: "Mark the study area so buffer nodes route but are not reported",
            reason: "study-area-buffer is partial: no live/buffer marking; the workaround is filtering after the run",
        },
        {
            step: 4,
            action: "Remove each link in turn and rank by added travel time",
            reason: "run-a-removal-sweep is missing: only single Simulate removing exists; no sweep or sequence",
        },
        {
            step: 5,
            action: "Select the flood zone on the map",
            reason: "select-a-map-area is element-only: graphty-element has box and lasso selection; the app never turns it on",
        },
    ],
    knownBugs: [],
};
