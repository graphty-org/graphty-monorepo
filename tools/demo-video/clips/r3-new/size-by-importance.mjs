// Style by your data: size from an algorithm's result. Les Miserables flat, every node the same size,
// the inspector on Everything's node style (setup). On camera: Analyze, PageRank, Run (the nodes take
// PageRank's color ramp), then Everything's Size bound to the PageRank result: the equal nodes become
// unequal, Valjean largest; then its Size by popover: Logarithmic, sizes 1 to 6, so most nodes
// visibly change size, not only the 3-4 hubs.
// Cosmograph is left off: with it on, 2D draws no edges (README.md, "Known app defects").
import { analyzeOnCamera, tap } from "../r2-1-fraud-ring/bank.js";
import { hideLegend } from "../r2-5b-and-more/more.js";
import { inspector, onLayer } from "../r6-2-styles/styles.js";

export default {
    id: "size-by-importance",
    chapter: 2,
    caption: "Set size based on algorithm results",
    dataset: "Les Miserables",
    featuresOff: ["file-styles", "cosmograph"],
    async setup(h) {
        await h.app.ready2D();
        await hideLegend(h.page);
        await onLayer(h, "Everything");
        await inspector(h.page).getByRole("button", { name: "Node size by attribute" }).waitFor();
        await h.park({ x: 1010, y: 830 });
    },
    leadMs: 400,
    async run(h) {
        const { page } = h;
        const insp = inspector(page);
        await analyzeOnCamera(h, "pager", "PageRank");
        await h.waitFor(page.getByRole("treeitem", { name: /^PageRank/ }).first());
        await h.press("Escape"); // the Analyze popover closes off the drawing
        await page.getByRole("dialog", { name: "Analyze" }).waitFor({ state: "hidden" });
        h.mark("ranked");
        await h.pause(700);
        const vary = insp.getByRole("button", { name: "Node size by attribute" });
        if (!(await vary.isVisible())) {
            // the run opened its own layer: back to Everything
            await tap(h, page.getByRole("treeitem", { name: /^Everything, / }).getByText("Everything", { exact: true }));
            await vary.waitFor();
        }
        await tap(h, vary);
        await tap(h, page.getByRole("dialog", { name: "Node size by attribute" }).getByRole("option", { name: /^PageRank/ }));
        const chip = insp.getByRole("button", { name: /^Node size: / });
        await h.waitFor(chip);
        // PageRank's few hubs dwarf the rest, so a straight mapping in the default narrow range grew
        // only 3-4 nodes: a logarithmic scale over sizes 1 to 6 makes most of the 77 visibly differ
        const popover = page.getByRole("dialog", { name: /^Size by / });
        if (!(await popover.isVisible())) await tap(h, chip);
        await popover.waitFor();
        h.mark("range");
        await tap(h, popover.getByLabel("Scale", { exact: true }));
        await tap(h, page.getByRole("option", { name: "Logarithmic", exact: true }));
        await tap(h, popover.getByLabel("Size from", { exact: true }));
        await h.type("1");
        await tap(h, popover.getByLabel("Size to", { exact: true }));
        await h.type("6");
        await h.press("Enter");
        h.mark("applied");
        await h.press("Escape");
        await popover.waitFor({ state: "hidden" });
        await h.move({ x: 1560, y: 880, width: 100, height: 60 }); // off the drawing so the sizes read
        await h.app.settled();
        h.mark("sized");
    },
    holdMs: 2500,
};
