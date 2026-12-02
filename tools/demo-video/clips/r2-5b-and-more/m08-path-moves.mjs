// Present and share: the Comets shader on a long path's edges only (its own layer): APOE to NDUFS1,
// 6 hops, the same route as the shortest-path clip, the whole route framed. The rest of the network
// is pale gray (no community colors) and the path is thick and near-black, so the comets' white-hot
// heads and orange tails read at 1x; the path's names sit on white boxes drawn over the graph, so
// the line never strikes through them. The comets are made bigger and brighter (Tail, Spacing,
// Intensity, Bloom in Comets settings) in setup: the shot is the comets running, not the settings.
// A looping shader keeps the drawing changing, so nothing waits for settled once it is on.
import {
    alz2D,
    ALZ_CLIP,
    alzPathBold,
    everythingNodes,
    frameNodes,
    haloLabels,
    LONG_FROM,
    LONG_TO,
} from "../r2-2-alzheimer/alz.js";
import { closeToasts } from "../r2-1-fraud-ring/bank.js";
import { hideLegend, inspector, MORE } from "./more.js";

/** The rest of the network, paled: light gray nodes under the path's orange ones. */
const PALE_NODES = "DADDE2";

/** Comets settings: longer tails, wider apart, brighter, more glow. */
const COMETS = { Tail: 140, Spacing: 320, Intensity: 3, Bloom: 2.5 };

export default {
    id: "path-moves",
    ...ALZ_CLIP,
    chapter: MORE,
    caption: "Animate paths for presentations",
    async setup(h) {
        const { page } = h;
        const insp = inspector(page);
        await alz2D(h);
        await hideLegend(page);
        await h.app.layerEdges("Everything", { color: "EEEFF1" }); // the rest pale, so the path stands out
        await everythingNodes(h);
        const fill = insp.getByRole("textbox", { name: /^Node color, / });
        if ((await fill.count()) === 0) {
            await insp.getByRole("button", { name: "Add to node fill" }).click();
            await page.getByRole("menuitem", { name: "Color", exact: true }).click();
        }
        await fill.fill(PALE_NODES);
        await fill.press("Enter");
        const path = await alzPathBold(h, { width: 110, from: LONG_FROM, to: LONG_TO });
        // the proteins' names on a white box over the graph, so the thick line never strikes them
        await page.getByRole("treeitem", { name: /^Shortest path, / }).click();
        await page.getByRole("tablist", { name: "Style for" }).getByRole("tab", { name: /^Node/ }).click();
        await haloLabels(page);
        // the whole route framed, so its proteins and the comets on it read
        await frameNodes(h, path);
        // the comets on the path's edges, tuned bigger and brighter
        await page.getByRole("treeitem", { name: /^Shortest path, / }).click();
        await insp.getByRole("tab", { name: "Style", exact: true }).click();
        await page.getByRole("tablist", { name: "Style for" }).getByRole("tab", { name: /^Edge/ }).click();
        await insp.getByRole("button", { name: "Add to edge shaders" }).click();
        const shaders = page.getByRole("dialog", { name: "Shaders" });
        await shaders.getByRole("button", { name: "Comets", exact: true }).click();
        if (await shaders.isVisible()) await shaders.getByRole("button", { name: "Close Shaders" }).click();
        await page.getByRole("button", { name: "Comets settings" }).click();
        const settings = page.getByRole("dialog", { name: "Comets settings" });
        for (const [name, value] of Object.entries(COMETS)) {
            const field = settings.getByLabel(name, { exact: true });
            await field.fill(String(value));
            await field.press("Enter");
        }
        const close = page.getByRole("button", { name: "Close Comets settings" });
        if (await close.isVisible()) await close.click();
        else await page.keyboard.press("Escape");
        await closeToasts(h); // "Selection cleared" from framing the route
        await hideLegend(page); // adding the shader opened the legend card again
        await page.mouse.click(700, 20); // focus off the canvas (its focus ring framed the drawing)
        await h.app.frames(30);
        await h.park({ x: 1560, y: 960 });
    },
    async run(h) {
        h.mark("comets");
        await h.pause(600);
    },
    holdMs: 5500,
};
