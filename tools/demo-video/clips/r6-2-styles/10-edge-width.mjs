// Style by your data: edge width from a value. Les Miserables flat, colored by Louvain community, every
// edge the same width and a darker gray (setup); the hand binds Everything's edge Width to
// shared_chapters, so the edges between characters who share many chapters grow thick.
import {
    fitWide,
    inspector,
    lesMis,
    noLegend,
    onLayer,
    REST,
    STYLES_CLIP,
    tap,
} from "./styles.js";

export default {
    id: "styles-edge-width",
    ...STYLES_CLIP,
    caption: "Set edge width by value",
    featuresOff: ["file-styles", "cosmograph"], // cosmograph on: 2D may draw no edges (README.md)
    async setup(h) {
        const { page } = h;
        await lesMis(h);
        await inspector(page).getByRole("button", { name: "Node color by attribute" }).click();
        await page
            .getByRole("dialog", { name: "Node color by attribute" })
            .getByRole("option", { name: /^Louvain, / })
            .click();
        await inspector(page).getByRole("button", { name: /^Node color: Louvain/ }).waitFor();
        const popover = page.getByRole("dialog", { name: /^Color by / });
        if (await popover.isVisible()) await page.keyboard.press("Escape");
        await noLegend(h);
        await h.app.layerEdges("Everything", { color: "6B7280", width: 1 });
        await onLayer(h, "Everything", "Edge");
        await inspector(page).getByRole("button", { name: "Edge width by attribute" }).waitFor();
        await fitWide(h);
        await h.park({ x: 1600, y: 760 });
    },
    leadMs: 600,
    async run(h) {
        const { page } = h;
        const insp = inspector(page);
        await tap(h, insp.getByRole("button", { name: "Edge width by attribute" }));
        await tap(
            h,
            page.getByRole("dialog", { name: "Edge width by attribute" }).getByRole("option", { name: /^shared_chapters/ }),
        );
        await h.waitFor(insp.getByRole("button", { name: /^Edge width: / }));
        const popover = page.getByRole("dialog", { name: /^Width by / });
        if (await popover.isVisible()) await h.press("Escape");
        await h.move(REST);
        h.mark("widths");
    },
    holdMs: 2500,
};
