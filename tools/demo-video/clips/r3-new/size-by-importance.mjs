// Style by your data: size from an algorithm's result. Les Miserables flat, every node the same size,
// the inspector on Everything's node style (setup). On camera: Analyze, PageRank, Run (the nodes take
// PageRank's color ramp), then Everything's Size bound to the PageRank result: the equal nodes become
// unequal, Valjean largest.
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
        await h.waitFor(insp.getByRole("button", { name: /^Node size: / }));
        const popover = page.getByRole("dialog", { name: /^Size by / });
        if (await popover.isVisible()) await h.press("Escape");
        await h.move({ x: 1560, y: 880, width: 100, height: 60 }); // off the drawing so the sizes read
        h.mark("sized");
    },
    holdMs: 2500,
};
