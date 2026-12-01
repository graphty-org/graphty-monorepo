// Over time, beat 1: Marvel films' edges carry each film's release date. The Graph overview reads
// "Time: released"; Set in Data makes it the graph's time, and the clock button opens the Timeline:
// a bar for each release, 2008 to 2026.
import { graphValues, OVER_TIME, REST, TIME_OFF } from "./time.js";

export default {
    id: "over-time-set",
    chapter: OVER_TIME,
    caption: "Make release dates a timeline",
    dataset: "Marvel films",
    featuresOff: TIME_OFF,
    async setup(h) {
        await h.app.ready2D();
        await graphValues(h);
        await h.app.settled();
        await h.park({ x: 1460, y: 560 });
    },
    async run(h) {
        const { page } = h;
        await h.click(page.getByRole("button", { name: "Set in Data" }));
        await h.waitFor(page.getByRole("button", { name: "Timeline", exact: true }));
        h.mark("set");
        await h.click(page.getByRole("button", { name: "Timeline", exact: true }));
        await h.waitFor(page.getByRole("region", { name: "Timeline" }));
        h.mark("timeline open");
        await h.move(REST);
    },
    holdMs: 2500,
};
