// Over time, beat 3: Graph researchers (co-authors in the Journal of Graph Algorithms and
// Applications since 1997), in Grow mode a year at a step. Setup steps on to 2004; the hand clicks
// Step forward five times and each click adds a year of papers to the co-author network.
// (Dragging the window's end handle moves the dates but redraws the graph only on release, so a
// drag shows nothing growing: reported as an app defect.)
import { growByYear, OVER_TIME, REST, TIME_OFF, timeline } from "./time.js";

export default {
    id: "over-time-grow",
    chapter: OVER_TIME,
    caption: "Step through the years as it grows",
    dataset: "Graph researchers",
    featuresOff: TIME_OFF,
    async setup(h) {
        const { page } = h;
        await h.app.ready2D();
        await timeline(h);
        await growByYear(h);
        const forward = page.getByRole("region", { name: "Timeline" }).getByRole("button", { name: "Step forward" });
        for (let i = 0; i < 7; i++) await forward.click();
        await h.app.settled();
        await h.park({ x: 700, y: 820 });
    },
    async run(h) {
        const { page } = h;
        const forward = page.getByRole("region", { name: "Timeline" }).getByRole("button", { name: "Step forward" });
        for (let i = 0; i < 5; i++) {
            await h.click(forward);
            await h.pause(450);
        }
        await h.app.settled();
        h.mark("stepped");
        await h.move(REST);
        await h.app.settled();
        h.mark("settled");
    },
    holdMs: 2500,
};
