// Round 2, clip 2.6: P, APOE, NDUFS1, Find path: a long route across the Alzheimer network (6 hops:
// APOE, PICALM, CLTC, EEF2, BTF3, UQCRB, NDUFS1, or another of the same length). Key moment: held 5 s.
//
// The path must read at a glance (owner, 2026-12-01: the 2-hop path was too short), so it draws
// thick and near-black with its proteins named, over pale edges, and the camera is framed on the
// route in setup. A re-run of Shortest path reuses the "Shortest path" layer and its style, so setup
// styles the layer on this very path, frames it, then re-runs it from APOE to APOE: the clip opens
// with only APOE marked, and Find path on camera draws the bold, named route in one step.
//
// The rest of the network is pale gray (no community colors), and the path's names sit on a white
// box drawn over the graph, so the thick line never strikes through them. The app draws a path's
// layer in one frame: it has no way to fade a style layer in, so the path cannot appear over 0.5 s.
import { hideLegend } from "../r2-5b-and-more/more.js";
import { alz2D, ALZ_CLIP, alzPathBold, everythingNodes, frameNodes, LONG_FROM, LONG_TO, runPath } from "./alz.js";

/** The rest of the network, paled: light gray nodes under the path's orange ones. */
const PALE_NODES = "CDD2D9";

/**
 * Everything's nodes filled one pale color (setup only).
 * @param h - the hand
 */
async function paleNodes(h) {
    const { page } = h;
    const insp = page.getByRole("complementary", { name: "Inspector" });
    await everythingNodes(h);
    const fill = insp.getByRole("textbox", { name: /^Node color, / });
    if ((await fill.count()) === 0) {
        await insp.getByRole("button", { name: "Add to node fill" }).click();
        await page.getByRole("menuitem", { name: "Color", exact: true }).click();
    }
    await fill.fill(PALE_NODES);
    await fill.press("Enter");
}

/**
 * The path's names on a white box drawn over the graph, a little off their nodes (setup only, the
 * Shortest path layer's Node tab showing).
 * @param page - the Playwright page
 */
async function haloLabels(page) {
    await page.getByRole("button", { name: "Node label settings" }).click();
    const settings = page.getByRole("dialog", { name: "Label settings" });
    const bg = settings.getByRole("textbox", { name: /^Background color\b/ });
    await bg.fill("FFFFFF");
    await bg.press("Enter");
    const pad = settings.getByRole("spinbutton", { name: /^Padding\b/ });
    await pad.fill("6");
    await pad.press("Enter");
    const offset = settings.getByRole("spinbutton", { name: /^Offset(,|$)/ });
    await offset.fill("1");
    await offset.press("Enter");
    await settings.getByLabel("Draw over the graph").first().click();
    await page.getByRole("option", { name: "On", exact: true }).click();
    const close = page.getByRole("button", { name: "Close Label settings" });
    if (await close.isVisible()) await close.click();
    else await page.keyboard.press("Escape");
    await settings.waitFor({ state: "hidden" });
}

export default {
    id: "shortest-path",
    ...ALZ_CLIP,
    caption: "Find the shortest path between two nodes",
    async setup(h) {
        const { page } = h;
        await alz2D(h);
        await hideLegend(page); // the legend card covered the drawing's top left
        await h.app.layerEdges("Everything", { color: "E4E4E4" }); // the rest pale, so the path stands out
        await paleNodes(h);
        const path = await alzPathBold(h, { width: 100, from: LONG_FROM, to: LONG_TO });
        await page.getByRole("treeitem", { name: /^Shortest path, / }).click();
        await page.getByRole("tablist", { name: "Style for" }).getByRole("tab", { name: /^Node/ }).click();
        await haloLabels(page);
        await frameNodes(h, path);
        await runPath(h, LONG_FROM, LONG_FROM);
        await page.getByRole("treeitem", { name: /^Everything, / }).click();
        await hideLegend(page); // the path's own legend card opened over the drawing's top left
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
