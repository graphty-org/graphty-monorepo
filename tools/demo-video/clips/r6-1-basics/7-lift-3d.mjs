// Round 6, basics 7: Mode > 3D lifts the drawing into 3D; 9 (Auto-rotate) turns it so the depth shows.
import { cameraButton } from "../r6-5-hotkeys/hot.js";
import { BASICS_DATA, bigger, REST } from "./basics.js";

export default {
    id: "basics-lift-3d",
    ...BASICS_DATA,
    caption: "One click lifts it into 3D",
    async setup(h) {
        await bigger(h);
        await h.park({ x: 1300, y: 760 });
    },
    leadMs: 400,
    async run(h) {
        const { page } = h;
        await h.click(page.getByRole("button", { name: /^Mode, / }));
        // the pop-over's 2D / 3D buttons: a radio hidden under each label, so the label takes the click
        await h.click(page.getByRole("radiogroup", { name: "Mode" }).locator("label").filter({ hasText: /^3D$/ }));
        await h.waitFor(page.getByRole("button", { name: "Mode, 3D" }));
        h.mark("3D");
        await h.move({ x: 1450, y: 620, width: 40, height: 40 });
        await h.app.settled();
        h.mark("lifted");
        // turn it: the depth shows (Auto-rotate keeps drawing, so wait on frames, not settled)
        await h.shortcut("9", { near: cameraButton(page), label: "Auto-rotate" });
        await h.move(REST);
        await h.app.frames(75);
        h.mark("turned");
    },
    holdMs: 1800,
};
