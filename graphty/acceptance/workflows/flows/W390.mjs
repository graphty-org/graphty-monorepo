/**
 * W390 Haplotype Network with Population Pies in PopART: a haplotype network of 8 haplotypes (one
 * an inferred median vector) sized by frequency, edges labeled with their mutation counts, the
 * inferred node drawn small and black, H1 pinned, then placed on a map at each haplotype's main
 * sampling site. The walk reads H2's frequency and population counts in the inspector (H2 is
 * selected) and shows the legend. Haplotype inference, population pies and SVG export are missing.
 *
 * Data: fixtures/hap-edges.csv (8 edges) with fixtures/hap-nodes.csv (8 haplotypes).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W390.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { declareLocation, mapLayout } from "../prepare-analysis.mjs";
import { conditionLayer, layerCount, looks } from "../fixtures/process-map-state.mjs";
import {
    binding,
    inspectorRows,
    layout,
    layoutNow,
    legendByKey,
    legendLists,
    openHaplotypes,
    pin,
    select,
    unplaced,
} from "../fixtures/survey-flow-genetics-state.mjs";

export default {
    id: "W390",
    name: "Haplotype Network with Population Pies in PopART",
    data: "fixtures/hap-edges.csv (From source, To target) with fixtures/hap-nodes.csv (Key id), undirected: 8 haplotypes (1 inferred), 8 edges",

    async prepare(p) {
        await openHaplotypes(p);
        await bindStyle(p, "node.size", "frequency");
        await bindStyle(p, "edge.label", "mutations");
        await conditionLayer(p, "Inferred", "node", "data.inferred == `true` || data.inferred == 'true'", {
            "node.color": "#000000",
            "node.size": 0.3,
        });
        await layout(p, "force", { seed: 1 });
        await pin(p, ["H1"]);
        await select(p, ["H2"]);
        await declareLocation(p);
        await mapLayout(p);
    },

    async walk(u) {
        await u.step("3. Read haplotype H2's frequency and population counts in the inspector", async () => {
            const inspector = u.page.getByRole("complementary", { name: "Inspector" });
            await inspector.getByRole("heading", { name: "H2", level: 2 }).waitFor();
            await u.click(inspector.getByRole("tab", { name: "Values", exact: true }));
        });
        await u.step("4. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        "the inspector shows H2's frequency 9 and pops '1 7 1'": async (g) => {
            const record = await g.session((s) => s.data.nodes().find((n) => String(n.id) === "H2"));
            assert.deepEqual([Number(record.frequency), String(record.pops)], [9, "1 7 1"]);
            await inspectorRows(g, { frequency: "9", pops: "1 7 1" });
        },
        "the Legend lists the frequency size scale and the Inferred layer": async (g) =>
            legendLists(g, ["Inferred"], [["node.size", "frequency"]]),
        "size binds frequency and every edge label reads its mutation count": async (g) => {
            assert.match(JSON.stringify((await binding(g, "node.size"))?.by), /frequency/);
            const labels = await looks(g, "edge", "edge.label");
            const records = await g.session((s) => s.data.edges().map((e) => [String(e.id), String(e.mutations)]));
            for (const [id, m] of records) assert.equal(String(labels[id]), m, id);
        },
        "the Inferred layer holds mv1 only, and H1 is pinned": async (g) => {
            assert.equal(await layerCount(g, "Inferred"), 1);
            assert.equal((await looks(g, "node", "node.color")).mv1, "#000000");
            assert.equal(await g.session((s) => s.positions.pinned.has("H1")), true);
        },
        "8 haplotypes and 8 edges, every one placed on the map": async (g) => {
            const st = await g.session((s) => s.data.statistics());
            assert.deepEqual([st.nodeCount, st.edgeCount], [8, 8]);
            assert.equal((await layoutNow(g)).id, "location-map");
            assert.deepEqual(await unplaced(g), []);
        },
    },

    pending: [
        {
            step: 1,
            action: "Load the aligned sequences and population traits and infer a haplotype network (TCS, MSN or MJN)",
            reason: "haplotype-network-inference (missing): capability haplotype-network-inference is missing in the app",
        },
        {
            step: 2,
            action: "Draw each node as a pie of population counts",
            reason: "node-glyph-charts (in-development): needs the file-styles experiment and an open pull request",
        },
        {
            step: 5,
            action: "Export the figure as SVG or PDF for the manuscript",
            reason: "export-image (element-only): graphty-element can write SVG and PDF, the app exports PNG only",
        },
    ],
    knownBugs: [],
};
