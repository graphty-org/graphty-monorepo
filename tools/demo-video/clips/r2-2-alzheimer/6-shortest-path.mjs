// Round 2, clip 2.6: P, APOE, NDUFS1, Find path: a long route across the Alzheimer network (6 hops:
// APOE, PICALM, CLTC, EEF2, BTF3, UQCRB, NDUFS1, or another of the same length). Key moment: held 5 s.
//
// The path must read at a glance (owner, 2026-12-01: the 2-hop path was too short), so it draws
// thick and near-black with its proteins named, over pale edges, and the camera is framed on the
// route in setup. A re-run of Shortest path reuses the "Shortest path" layer and its style, so setup
// styles the layer on this very path, frames it, then re-runs it from APOE to APOE: the clip opens
// with only APOE marked, and Find path on camera draws the bold, named route in one step.
import { hideLegend } from "../r2-5b-and-more/more.js";
import { ALZ_CLIP, alzLouvain, alzPathBold, frameNodes, LONG_FROM, LONG_TO, runPath } from "./alz.js";

export default {
    id: "shortest-path",
    ...ALZ_CLIP,
    caption: "Find the shortest path between two nodes",
    async setup(h) {
        const { page } = h;
        await alzLouvain(h);
        await hideLegend(page); // the legend card covered the drawing's top left
        await h.app.layerEdges("Everything", { color: "E4E4E4" }); // the rest pale, so the path stands out
        const path = await alzPathBold(h, { width: 100, from: LONG_FROM, to: LONG_TO });
        await frameNodes(h, path);
        await runPath(h, LONG_FROM, LONG_FROM);
        await page.getByRole("treeitem", { name: /^Everything, / }).click();
        await page.mouse.click(700, 20); // keys back to the app, so P opens the path form
        await h.app.settled();
        await h.park({ x: 1250, y: 900 });
    },
    leadMs: 500,
    async run(h) {
        const { page } = h;
        await h.shortcut("P", { near: page.getByRole("button", { name: "Analyze", exact: true }), label: "Path" });
        await h.type(LONG_FROM);
        await h.press("Enter");
        await h.type(LONG_TO);
        await h.press("Enter");
        await h.press("Enter");
        await h.waitFor(page.getByText("7 nodes, 6 edges").first());
        await h.move({ x: 1560, y: 960, width: 80, height: 50 }); // off the path while it holds
        h.mark("path drawn");
    },
    holdMs: 5000,
};
