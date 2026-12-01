// "And more", beat 4: the bank close in on the ring's corner; the hand binds edge width to the
// transfer amount and widens the range, so the big transfers stand out. No node labels: with every
// label drawn (overlap hiding off, so none flickers) the bank's 600 names bury the edges.
import { BANK_CLIP, bankLouvain, RING_ADDRESS, tap, zoomToward } from "../r2-1-fraud-ring/bank.js";
import { hideLegend, inspector, MORE, REST } from "./more.js";

export default {
    id: "labels",
    ...BANK_CLIP,
    chapter: MORE,
    caption: "Thicker edges for bigger values",
    async setup(h) {
        const { page } = h;
        await bankLouvain(h);
        await hideLegend(page);
        await zoomToward(h, RING_ADDRESS, 4);
        await page.getByRole("treeitem", { name: /^Everything, / }).click();
        await inspector(page).getByRole("tab", { name: "Style" }).click();
        await page.getByRole("tablist", { name: "Style for" }).getByRole("tab", { name: /^Edge/ }).click();
        await h.app.settled();
        await h.park({ x: 1600, y: 600 });
    },
    async run(h) {
        const { page } = h;
        await tap(h, inspector(page).getByRole("button", { name: "Edge width by attribute" }));
        await tap(h, page.getByRole("option", { name: /^amount\b/ }));
        // the binding starts at a narrow range: widen it in its popover
        await tap(h, inspector(page).getByRole("button", { name: /^Edge width: amount/ }));
        await tap(h, page.getByRole("spinbutton", { name: "Width to" }));
        await h.press("Control+a");
        await h.type("60");
        await h.press("Enter");
        await h.press("Escape");
        await h.waitFor(inspector(page).getByRole("button", { name: /^Edge width: amount, .* to 60$/ }));
        await h.move(REST);
        h.mark("widths");
    },
    holdMs: 2000,
};
