/**
 * W229 Space Syntax Segment Angular Analysis and Visibility Graph Analysis: an urban designer loads
 * a small town's street segments with their locations, folds a repeated segment, measures closeness
 * (integration) and betweenness (choice), combines them, maps the town colored by integration and
 * compares design scheme B before and after. Shapefile import, the angular dual graph and
 * radius-limited measures are missing, so the measures are topological stand-ins.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W229.
 * The Join workspace's Before / After switch exists only under the source-steps experiment, so the
 * prepare opens the app with it on (the app reads experiments from its address, ?features=).
 * Differences from the plan, by the source: the edge width "by the Betweenness of the segment ends"
 * is not prepared, because graphty-element binds an edge channel to an edge column or an edge result
 * and Betweenness is a node result; the deliverable reads only the integration colors. The
 * repeated segment is not folded: graphty-element refuses fixing a data issue while the
 * source-steps experiment is on (graphty-element/src/session/data.ts send, refuseUnderSteps), and
 * the comparison needs that experiment, so the prepare only checks that the issue is reported; the
 * deliverable's measures and comparison do not depend on the fold.
 * Fixtures: fixtures/segments.csv (60 segments of a 6 x 6 grid town plus one repeated row),
 * fixtures/segment-nodes.csv (36 rows: lat, lon, gate_count) and fixtures/segments-scheme-b.csv (the
 * 60 segments and 2 new diagonals, without the repeated row). Scheme B replaces the segments table in
 * a draft (staging it beside the first would draw both tables' segments, 123), so the After side draws
 * scheme B's 62 segments; the draft is left open for the walk. The load is the base open itself.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { bindStyle, csvRows, fixturePath, loadTables } from "../prepare-data.mjs";
import {
    declareLocation,
    flipBeforeAfter,
    hideRunLayers,
    mapLayout,
    openCompareDraft,
    resultValues,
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
// a segment is undirected, so its ends are compared sorted
const segment = (a, b) => [String(a), String(b)].sort().join(" - ");
// scheme B's segments, as the After side should draw them
const SCHEME_B = csvRows("segments-scheme-b.csv")
    .map((r) => segment(r.from, r.to))
    .sort();
/** What the prepare read of the drawing before scheme B's draft opened. */
const read = { missing: null, colors: null };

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

export default {
    id: "W229",
    name: "Space Syntax Segment Angular Analysis and Visibility Graph Analysis",
    data: "fixtures/segments.csv (61 rows) with fixtures/segment-nodes.csv (36 nodes); fixtures/segments-scheme-b.csv as scheme B",

    async prepare(p) {
        await withSourceSteps(p);
        await loadTables(p, {
            edges: "segments.csv",
            nodes: "segment-nodes.csv",
            roles: { nodes: { key: "id" }, edges: { source: "from", target: "to", weight: "length_m" } },
            directed: false,
        });
        // the repeated segment is reported, but fixing it is refused under the source-steps
        // experiment (see the header), so it stays two edges
        const fixable = await p.session((s) =>
            s.data
                .issues()
                .filter((issue) => issue.fixes.length > 0)
                .map((issue) => issue.code),
        );
        assert.deepEqual(fixable, ["repeated-edge"], "the repeated segment is the one fixable issue");
        const components = await runFor(p, "components", "Connected components");
        const closeness = await runFor(p, "closeness", "Closeness");
        const betweenness = await runFor(p, "betweenness", "Betweenness");
        await score(p, "Normalized choice", [betweenness, closeness]);
        await declareLocation(p);
        await mapLayout(p);
        await bindStyle(p, "node.color", { run: closeness, field: "value" });
        // the runs' color layers sit above the Everything layer and paint over the Closeness binding
        // (the legend then keys Betweenness instead), so the reader switches them off
        await hideRunLayers(p, [components, closeness, betweenness]);
        // read before scheme B's draft opens: its After side is drawn in the draft's card colors
        read.missing = {};
        for (const key of ["closeness", "betweenness"]) {
            const values = await resultValues(p, key);
            read.missing[key] = Object.entries(values).filter(([, v]) => typeof v !== "number");
        }
        read.missing.choice = await p.session((s) =>
            s.data
                .nodes()
                .filter((n) => typeof n["Normalized choice"] !== "number")
                .map((n) => n.id),
        );
        const integration = Object.entries(await resultValues(p, "closeness")).sort((a, b) => b[1] - a[1]);
        assert.equal(integration.length, 36, "every segment end has a Closeness value");
        read.colors = await p.session(
            (s, ids) => ids.map((id) => JSON.stringify(s.styles.explain({ node: id }).merged["node.color"])),
            [integration[0][0], integration.at(-1)[0]],
        );
        await openCompareDraft(p, {
            file: "segments-scheme-b.csv",
            text: readFileSync(fixturePath("segments-scheme-b.csv"), "utf8"),
            replace: true,
        });
    },

    async walk(u) {
        await u.step("4. Read the legend card the styling drew", () =>
            // the legend card is a canvas overlay, and the Join workspace the next step opens covers
            // the canvas, so the card's entries are read here, while it is on screen
            showLegend(u, ["Color: Closeness"]),
        );
        await u.step("5. Compare two design schemes before and after", () => flipBeforeAfter(u));
    },

    checks: {
        "the legend keys the integration (Closeness) color scale": async (g) => {
            const blocks = await g.session((s) => s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b)}`));
            assert.ok(
                blocks.some((b) => b.startsWith("node.color") && /closeness/i.test(b)),
                JSON.stringify(blocks),
            );
        },
        "the After side draws scheme B's segments, with its 2 new diagonals": async (g) => {
            const st = await drawnSide(g);
            assert.equal(st.side, "after");
            // the first table's 61 rows hold one repeated segment, so scheme B's 62 is one more
            assert.deepEqual({ before: st.before, after: st.after }, { before: 61, after: 62 });
            assert.deepEqual(st.drawn.map((e) => segment(e.source, e.target)).sort(), SCHEME_B);
        },
        "every segment end carries Closeness, Betweenness and Normalized choice": () =>
            assert.deepEqual(read.missing, { closeness: [], betweenness: [], choice: [] }),
        "the most and least integrated segments get different colors": () =>
            assert.notEqual(read.colors[0], read.colors[1]),
    },

    pending: [
        {
            step: 1,
            action: "Open shapefile or DXF axial maps",
            reason: "open-an-unsupported-format is missing: no reader for these formats",
        },
        {
            step: 2,
            action: "Build the segment (dual) graph with turn-angle weights",
            reason: "dual-graph-analysis is missing: no dual-graph construction",
        },
        {
            step: 3,
            action: "Run choice and integration at several metric radii",
            reason: "run-radius-limited-centrality is missing",
        },
    ],
    knownBugs: [],
};
