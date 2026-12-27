/**
 * W391 Haplotype Network in R with pegas: a hand-arranged haplotype network, sized by frequency,
 * edges labeled with their mutation counts, H1 pinned and H3 selected. The walk saves the
 * figure's camera as the view "Figure 1" (the hand-tuned figure, in place of a coordinate table),
 * then shows the legend. Inference, pies, exporting node positions and PDF output are missing.
 *
 * Data: fixtures/hap-edges.csv (8 edges) with fixtures/hap-nodes.csv (8 haplotypes).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W391.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { saveCamera } from "../steps.mjs";
import { looks } from "../fixtures/process-map-state.mjs";
import {
    binding,
    layout,
    legendByKey,
    legendLists,
    openHaplotypes,
    pin,
    select,
} from "../fixtures/survey-flow-genetics-state.mjs";

export default {
    id: "W391",
    name: "Haplotype Network in R with pegas",
    data: "fixtures/hap-edges.csv (From source, To target) with fixtures/hap-nodes.csv (Key id), undirected: 8 haplotypes (1 inferred), 8 edges",

    async prepare(p) {
        await openHaplotypes(p);
        await bindStyle(p, "node.size", "frequency");
        await bindStyle(p, "edge.label", "mutations");
        await layout(p, "force", { seed: 1 });
        await pin(p, ["H1"]);
        await select(p, ["H3"]);
    },

    async walk(u) {
        await u.step("3. Save the hand-arranged figure as a camera view to come back to", async () => {
            await saveCamera(u, "Figure 1");
            // move away with the wheel over the drawing, then open the saved view again
            const box = await u.page.getByRole("img", { name: "Graph drawing" }).boundingBox();
            await u.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            for (let i = 0; i < 5; i++) await u.page.mouse.wheel(0, -400);
            await u.click("Go to Figure 1");
        });
        await u.step("5. Show the legend (L)", () => legendByKey(u));
    },

    checks: {
        "the view 'Figure 1' is saved, and opening it after a zoom brings the camera back to it": async (g) => {
            const r = await g.element((e) => {
                const pick = (c) => c && { position: c.position, target: c.target };
                return {
                    has: e.session.views.has("Figure 1"),
                    saved: pick(e.session.views.get("Figure 1")?.camera),
                    now: pick(e.getCameraState()),
                };
            });
            assert.equal(r.has, true);
            const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
            const reach = Math.max(d(r.now.position, r.now.target), 1e-6);
            assert.ok(d(r.saved.position, r.now.position) <= reach * 0.01, JSON.stringify(r));
            assert.ok(d(r.saved.target, r.now.target) <= reach * 0.01, JSON.stringify(r));
        },
        "the Legend lists the frequency size scale": async (g) => legendLists(g, [], [["node.size", "frequency"]]),
        "size binds frequency, edge labels read mutations, H1 is pinned": async (g) => {
            assert.match(JSON.stringify((await binding(g, "node.size"))?.by), /frequency/);
            const labels = await looks(g, "edge", "edge.label");
            const records = await g.session((s) => s.data.edges().map((e) => [String(e.id), String(e.mutations)]));
            for (const [id, m] of records) assert.equal(String(labels[id]), m, id);
            assert.equal(await g.session((s) => s.positions.pinned.has("H1")), true);
        },
    },

    pending: [
        {
            step: 1,
            action: "Read the alignment, collapse haplotypes and build the network (TCS, MST, MSN, RMN)",
            reason: "haplotype-network-inference (missing): capability haplotype-network-inference is missing in the app",
        },
        {
            step: 2,
            action: "Draw each node as a pie of region counts",
            reason: "node-glyph-charts (in-development): needs the file-styles experiment and an open pull request",
        },
        {
            step: 4,
            action: "Save the dragged coordinates to reuse them",
            reason: "view-bookmarks (missing): no export of node positions as columns",
        },
        {
            step: 6,
            action: "Export the figure as SVG or PDF for the manuscript",
            reason: "export-image (element-only): graphty-element can write SVG and PDF, the app exports PNG only",
        },
    ],
    knownBugs: [],
};
