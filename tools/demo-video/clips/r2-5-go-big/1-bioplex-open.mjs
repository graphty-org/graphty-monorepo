// Round 2, clip 5.1: BioPlex 3.0 drawn whole on the dark canvas; the hand opens the Graph overview
// (10,251 nodes, 75,346 edges), then wheels in toward one community (the green one at the left) so
// the drawing moves and its detail opens up. (Auto-rotate, key 9, does nothing in 2D.)
import { BIG_CLIP, bioplex, inspector } from "./big.js";

/** The green community at the left of the drawing, in page pixels. */
const GREEN = { x: 690, y: 370, width: 40, height: 40 };

export default {
    id: "bioplex-open",
    ...BIG_CLIP,
    caption: "Explore networks with thousands of nodes",
    async setup(h) {
        await bioplex(h);
        await h.park({ x: 1150, y: 860 });
    },
    leadMs: 600,
    async run(h) {
        const { page } = h;
        await h.click(page.getByRole("button", { name: /^Graph bioplex/i }));
        await h.click(inspector(page).getByRole("tab", { name: "Values" }));
        await h.waitFor(inspector(page).getByText("10,251", { exact: true }));
        h.mark("counts shown");
        await h.pause(800);
        await h.move(GREEN, { slow: 1.3 });
        h.mark("zooming");
        await h.scroll(GREEN, -400, { ms: 1800 });
        await h.scroll(GREEN, -400, { ms: 1800 });
        await h.app.frames(30);
        h.mark("zoomed");
    },
    holdMs: 2500,
};
