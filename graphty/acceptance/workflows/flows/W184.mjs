/**
 * W184 Archaeological Site Similarity Networks (Brainerd-Robinson, Thresholds, Resampling, Maps):
 * six sites linked by assemblage similarity in two periods (1100 and 1200), with the sites' places,
 * kept to ties above 0.6, measured, windowed to the 1100 period, drawn on a map and widened by
 * similarity. All of it is prepared through graphty-element. The walk reads the distribution of
 * similarity on a new edge layer's condition card, to choose the threshold, and cancels the
 * conditions with the workspace's Cancel.
 * Building the similarity network from counts, row proportions, side-by-side periods, the period
 * comparison and resampling are missing in the app.
 *
 * Differences from the plan, found in the source:
 *  - The site table is joined onto the similarity edges' nodes by id, and lat and lon are given the
 *    latitude and longitude roles with session.data.setRole, as the Fields place's role menu does.
 *  - A time window never narrows what is visible or what a run or a condition card counts
 *    (graphty-element/src/session/visibility/VisibilityApi.ts, setWindow): with the 0.6 card on, 9
 *    ties are shown in one component whatever the window, so the plan's "5 edges in 2 components in
 *    the 1100 window" is read as what lies inside the window (session.time.inside), and the card's
 *    histogram counts the 9 ties the 0.6 card shows, 0.64 to 0.82.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W184.
 */
import assert from "node:assert/strict";

import { cardHistogram, fileText } from "../prepare-data.mjs";
import { cardShows, edgeCondition, newLayer } from "../steps.mjs";

// graphty-element's histogram of the similarity of what the prepared filter shows, read at the end of
// the prepare: the condition card must draw these bars
let histogram = null;

export default {
    id: "W184",
    name: "Archaeological Site Similarity Networks (Brainerd-Robinson, Thresholds, Resampling, Maps)",
    data: "fixtures/sites-similarity.csv (13 similarity edges over two periods) with fixtures/sites.csv (6 sites with lat and lon) joined onto its nodes",

    async prepare(p) {
        await p.openFile("sites-similarity.csv");
        await p.session(async (s, sites) => {
            const palettes = s.catalog
                .palettes()
                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                .map((palette) => palette.id);
            const style = (name) => ({
                name,
                groups: "layers",
                groupName: ({ rank, taken }) => {
                    let n = rank;
                    while (taken.includes(`Group ${n}`)) n += 1;
                    return `Group ${n}`;
                },
                groupPalettes: palettes,
            });
            await s.config.set({ data: { directed: false } });
            const file = new File([sites], "sites.csv", { type: "text/csv" });
            const onto = await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" });
            await onto.load({ join: { keys: [{ file: "id", graph: "id" }] } });
            await s.data.setRole({ kind: "node", name: "lat" }, "latitude");
            await s.data.setRole({ kind: "node", name: "lon" }, "longitude");
            await s.data.setRole({ kind: "edge", name: "similarity" }, "weight");
            await s.visibility.addCondition({
                name: "Similarity above 0.6",
                effect: "keep",
                rule: { kind: "range", attribute: "data.similarity", min: 0.6 },
            });
            for (const [key, name] of [
                ["degree", "Degree"],
                ["eigenvector", "Eigenvector"],
                ["betweenness", "Betweenness"],
            ])
                await s.runs.start(key, {}, { style: style(name) });
            await s.time.setField({ edges: { start: "data.period" } }, { asDates: false });
            // whole numbers from 1000 to 2999 read as years, so each bound is the year's first
            // instant in epoch milliseconds, read the way the field reads its values
            await s.time.window({ from: s.time.parse("1100"), to: s.time.parse("1101") });
            await s.layout.set("location-map", { options: { seed: 1, mapScale: 6, flatNodeScale: 2 } });
            await s.layout.settle();
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "edge", name: "similarity" },
                channel: "edge.width",
            });
            if (!proposal.ok) throw new Error(`no width by similarity: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "edge.width"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "edge.width": proposal.binding } });
        }, fileText("sites.csv"));
        histogram = await cardHistogram(p, "data.similarity", "visible");
    },

    async walk(u) {
        await u.step("6. Read the distribution of similarity weights to choose the threshold", async () => {
            await newLayer(u);
            await edgeCondition(u, "similarity");
            await cardShows(
                u,
                "similarity",
                histogram.bins.map((bin) => bin.count),
            );
            // the layer's conditions were only opened to read the distribution: Cancel closes them
            // with no condition kept (Cancel keeps the new layer itself: only a new filter card goes)
            // the workspace closes once graphty-element has painted the restored rule
            const workspace = u.page.getByRole("dialog", { name: "Layer 1 / Which edges" });
            await workspace.getByRole("button", { name: "Cancel", exact: true }).click();
            await workspace.waitFor({ state: "detached" });
        });
    },

    checks: {
        "the card's histogram (its bars waited for in the walk) is the 9 ties above 0.6, from 0.64 to 0.82": () => {
            assert.equal(
                histogram.bins.reduce((n, bin) => n + bin.count, 0),
                9,
                JSON.stringify(histogram),
            );
            assert.ok(
                Math.abs(histogram.min - 0.64) < 1e-9 && Math.abs(histogram.max - 0.82) < 1e-9,
                JSON.stringify(histogram),
            );
        },
        "the conditions opened to read the distribution were canceled: Layer 1 keeps no similarity condition": async (
            g,
        ) => {
            assert.equal(await g.page.getByRole("dialog", { name: "Layer 1 / Which edges" }).count(), 0);
            const layer = await g.session((s) => {
                const found = s.styles.list().find((l) => l.name === "Layer 1");
                return found === undefined ? null : JSON.stringify(found.selector);
            });
            assert.ok(layer !== null, "Layer 1 is still there");
            assert.ok(!layer.includes("similarity"), layer);
        },
        "6 sites and the 9 ties above 0.6 are shown, in one component": async (g) =>
            assert.deepEqual(
                await g.session((s) => {
                    const st = s.data.statistics({ scope: "visible" });
                    return [st.nodeCount, st.edgeCount, st.components.count];
                }),
                [6, 9, 1],
            ),
        "inside the 1100 window lie the period's 5 ties above 0.6": async (g) =>
            assert.equal(await g.session((s) => s.time.inside?.edges), 5),
        "Degree, Eigenvector and Betweenness finished": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    ["degree", "eigenvector", "betweenness"].map(
                        (key) => s.runs.list().find((r) => r.algorithm === key)?.status,
                    ),
                ),
                ["succeeded", "succeeded", "succeeded"],
            ),
        "the map places each site by its lat and lon: San Lucas (S6) east of Cerro Alto (S1)": async (g) => {
            const at = await g.session((s) => ({
                layout: s.layout.id,
                s1: s.positions.get("S1"),
                s6: s.positions.get("S6"),
            }));
            assert.equal(at.layout, "location-map");
            assert.ok(at.s6.x > at.s1.x, JSON.stringify(at));
        },
        "the widest drawn tie is the most similar, S1 - S2 at 0.82": async (g) => {
            const widest = await g.session((s) => {
                const widths = s.data
                    .edges()
                    .map((e) => [Number(e.similarity), Number(s.styles.explain({ edge: e.id }).merged["edge.width"])]);
                const top = Math.max(...widths.map(([, w]) => w));
                return widths.filter(([, w]) => w === top).map(([similarity]) => similarity);
            });
            assert.deepEqual(widest, [0.82]);
        },
        // last: it moves the window, as a reader would after the walk
        "moved to the 1200 period, the window holds that period's 4 ties above 0.6": async (g) =>
            assert.equal(
                await g.session(async (s) => {
                    await s.time.window({ from: s.time.parse("1200"), to: s.time.parse("1201") });
                    return s.time.inside?.edges;
                }),
                4,
            ),
    },

    pending: [
        {
            step: 1,
            action: "Build a Brainerd-Robinson similarity network from a site-by-type count table",
            reason: "missing capability: no similarity network from a count table",
        },
        {
            step: 2,
            action: "Convert counts to row proportions per site",
            reason: "missing capability: no row-proportion transform",
        },
        {
            step: 13,
            action: "Show the period networks side by side on shared scales",
            reason: "missing capability: no side-by-side panels",
        },
        { step: 14, action: "Compare two periods' networks", reason: "missing capability: no network comparison" },
        {
            step: 15,
            action: "Resample 90 to 10 percent of sites and show each site's centrality spread",
            reason: "missing capability: no resampling",
        },
    ],
    knownBugs: [],
};
