/**
 * W3054 Draw and Describe the Evidence Network for a Network Meta-Analysis Report: eight
 * treatments linked when a study compared them (a projection of the study arms, its edges counting
 * the shared studies as "studies"), drawn with a seeded Kamada-Kawai layout in 2D, node size by
 * participants and edge width by studies. The walk reads the geometry numbers in the graph's
 * Overview and shows the legend. Summing participants per comparison, a chosen circle order,
 * multi-arm polygons and loop counts are pending.
 *
 * The plan reads the Overview by clicking the empty canvas; the walk opens the same Graph inspector
 * from the graph's title in the Graph place (the dry run's graphValues step), which never risks
 * landing on a node.
 *
 * Data: fixtures/nma-treatments.csv (8 treatments) and fixtures/nma-arms.csv (30 arms of 14 studies,
 * S03 and S09 with three arms), built into fixtures/nma-arms.graphty.json by
 * fixtures/build-law-genealogy-evidence-projects.mjs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W3054.
 */
import assert from "node:assert/strict";

import { bindStyle, csvRows, legendShows } from "../prepare-data.mjs";
import { graphValues, legend } from "../steps.mjs";

/** Each treatment pair's shared studies, worked out from the arms table. */
const STUDIES = (() => {
    const arms = {};
    for (const r of csvRows("nma-arms.csv")) {
        arms[r.study] ??= [];
        arms[r.study].push(r.treatment);
    }
    const out = {};
    for (const ts of Object.values(arms))
        for (let i = 0; i < ts.length; i++)
            for (let j = i + 1; j < ts.length; j++) {
                const pair = [ts[i], ts[j]].sort().join(" ");
                out[pair] = (out[pair] ?? 0) + 1;
            }
    return out;
})();

export default {
    id: "W3054",
    name: "Draw and Describe the Evidence Network for a Network Meta-Analysis Report",
    data: "fixtures/nma-arms.graphty.json: 8 treatments, linked by the 14 studies of fixtures/nma-arms.csv",

    async prepare(p) {
        await p.openProject("nma-arms.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [
            8,
            Object.keys(STUDIES).length,
        ]);
        await p.session(async (s) => {
            await s.layout.setDimension("2d");
            await s.layout.set("force", { engine: "kamada-kawai", options: { seed: 1 } });
            await s.layout.settle();
        });
        await bindStyle(p, "node.size", "participants");
        await bindStyle(p, "edge.width", "studies");
    },

    async walk(u) {
        await u.step("1. Read the geometry numbers for the text", async () => {
            await graphValues(u);
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("heading", { name: "Overview", level: 3 })
                .waitFor();
        });
        await u.step("6. Show the legend for the figure", () => legend(u));
    },

    checks: {
        "the Overview reads 8 nodes, one component, and the element's edge count and density": async (g) => {
            const st = await g.session((s) => {
                const all = s.data.statistics({ scope: "all" });
                const format = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 4 });
                return { edges: all.edgeCount, density: format.format(all.density), components: all.components.count };
            });
            const text = await g.page.getByRole("complementary", { name: "Inspector" }).innerText();
            assert.match(text, /Nodes\s+8\b/);
            assert.match(text, new RegExp(String.raw`Edges\s+${st.edges}\b`));
            const density = st.density.replace(".", String.raw`\.`);
            assert.match(text, new RegExp(String.raw`Density\s+${density}`));
            assert.match(text, /Components\s+1\b/);
            assert.equal(st.components, 1);
        },
        "the key card shows node size by participants and edge width by studies": (g) =>
            legendShows(g, [
                ["node.size", "participants"],
                ["edge.width", "studies"],
            ]),
        "an edge for every treatment pair sharing a study, carrying its study count": async (g) => {
            const edges = await g.session((s) =>
                s.data.edges().map((e) => [[String(e.source), String(e.target)].sort().join(" "), e.studies]),
            );
            assert.deepEqual(Object.fromEntries(edges), STUDIES);
        },
        "the layout is a seeded Kamada-Kawai in 2D": async (g) =>
            assert.deepEqual(
                await g.session((s) => [s.layout.id, s.layout.engine, s.layout.dimension, s.layout.options?.seed]),
                ["force", "kamada-kawai", "2d", 1],
            ),
    },

    pending: [
        {
            step: 2,
            action: "Sum participants per comparison edge when arm rows fold",
            reason: "missing: the projection counts shared studies but sums no other column (comparison-grade-aggregation partial)",
        },
        {
            step: 3,
            action: "Place treatments on a circle in a chosen order before untangling",
            reason: "missing: no chosen circle order seeding the stress layout",
        },
        {
            step: 4,
            action: "Draw multi-arm studies as shaded polygons",
            reason: "missing capability multi-arm-study-polygons",
        },
        {
            step: 5,
            action: "Report studies per edge and the number of loops",
            reason: "missing: evidence-network-geometry-metrics beyond the Overview",
        },
    ],
    knownBugs: [],
};
