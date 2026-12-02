// Chapter 2, Styles, beat 6: edge labels. Les Miserables flat with every node named (setup), closed in
// on Myriel's corner, where about ten straight edges fan out from him; the hand adds a Label from
// shared_chapters (how many chapters the two share) to Everything's edges, so each edge shows its value
// beside the names on the nodes.
import { closeIn, inspector, noLegend, onLayer, REST, STYLES_CLIP, tap, withLabels } from "./styles.js";

export default {
    id: "styles-edge-labels",
    ...STYLES_CLIP,
    featuresOff: ["file-styles", "cosmograph"], // cosmograph on: 2D may draw no edges (README.md)
    caption: "Add labels to nodes and edges",
    async setup(h) {
        await withLabels(h);
        await noLegend(h);
        await onLayer(h, "Everything", "Edge");
        await closeIn(h, "Myriel", 3);
        await h.park({ x: 1600, y: 760 });
    },
    leadMs: 600,
    async run(h) {
        const { page } = h;
        await tap(h, inspector(page).getByRole("button", { name: "Add to edge text" }));
        await tap(h, page.getByRole("menuitem", { name: "Label", exact: true }));
        await tap(h, page.getByRole("dialog", { name: "Label" }).getByRole("option", { name: /^shared_chapters/ }));
        await h.waitFor(
            inspector(page)
                .getByRole("group", { name: "Text" })
                .getByText(/^share/)
                .first(),
        );
        await h.move(REST);
        h.mark("values");
    },
    holdMs: 2500,
};
