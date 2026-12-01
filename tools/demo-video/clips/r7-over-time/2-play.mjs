// Over time, beat 2: Play, a year at a step in Grow mode: from 2008 on, each film's cast joins the
// drawing in release order, until all 210 nodes and 582 edges are in.
import { growByYear, OVER_TIME, REST, TIME_OFF, timeline } from "./time.js";

export default {
    id: "over-time-play",
    chapter: OVER_TIME,
    caption: "Press play: edges appear in date order",
    dataset: "Marvel films",
    featuresOff: TIME_OFF,
    async setup(h) {
        await h.app.ready2D();
        await timeline(h);
        await growByYear(h);
        await h.park({ x: 560, y: 820 }); // above Play
    },
    leadMs: 500,
    async run(h) {
        const dock = h.page.getByRole("region", { name: "Timeline" });
        await h.click(dock.getByRole("button", { name: "Play" }));
        h.mark("play");
        await h.move(REST);
        await h.waitFor(dock.getByRole("button", { name: "Play" })); // play stops by itself at the end
        h.mark("end");
    },
    holdMs: 2000,
};
