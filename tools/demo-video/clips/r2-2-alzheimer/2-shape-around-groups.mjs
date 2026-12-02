// Style by your data: the Hull shader in its Outline look, grouped by Louvain: a line around each
// community, in its color. Filmed on Les Miserables' force drawing, whose six or so communities sit
// apart, not on the Alzheimer network (17 communities in one tangled multicolor blob). Setup runs
// Louvain, adds the Hull and picks Outline, so the clip opens on one thin line around the whole
// graph; the one action on camera is Group by > Louvain, which splits it into one outline per
// community.
import { runAnalysis, tap } from "../r2-1-fraud-ring/bank.js";
import { hideLegend } from "../r2-5b-and-more/more.js";
import { flat } from "../r6-1-basics/basics.js";
import { hullOutline } from "./alz.js";

export default {
    id: "shape-around-groups",
    chapter: 2,
    // cosmograph off: with it on, 2D draws no edges (README.md, "Known app defects")
    featuresOff: ["file-styles", "cosmograph"],
    dataset: "Les Miserables",
    caption: "Outline groups of nodes",
    async setup(h) {
        const { page } = h;
        await flat(h);
        await runAnalysis(h, "louv", "Louvain");
        await hideLegend(page); // the legend card covered the drawing's top left
        await hullOutline(h);
        await page.getByRole("button", { name: "Group by None" }).waitFor();
        await h.app.settled();
        await h.park({ x: 1500, y: 760 });
    },
    leadMs: 600,
    async run(h) {
        const { page } = h;
        await h.click("Group by None");
        await tap(h, page.getByRole("option", { name: /^Louvain, / }));
        await h.waitFor(page.getByRole("button", { name: "Group by Louvain" }));
        await h.move({ x: 1560, y: 880, width: 80, height: 60 });
        h.mark("communities outlined");
    },
    holdMs: 3000,
};
