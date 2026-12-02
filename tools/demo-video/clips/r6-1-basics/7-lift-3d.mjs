// Round 6, basics 7: Mode > 3D lifts the drawing into 3D; then the hand drags on the empty canvas
// and orbits the camera round it, so the depth reads (Auto-rotate turned it too slowly to see).
import { BASICS_DATA, bigger, REST } from "./basics.js";

export default {
    id: "basics-lift-3d",
    ...BASICS_DATA,
    caption: "Switch between 2D and 3D",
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
        // orbit it: a left drag on empty canvas turns the camera (a drag on a node would move the node),
        // right to left and a little down, so the ball swings round and tilts and its depth shows
        h.mark("orbit");
        await h.drag({ x: 1540, y: 330, width: 30, height: 30 }, { x: 1020, y: 420, width: 30, height: 30 }, { slow: 3.2 });
        await h.move(REST);
        await h.app.settled();
        h.mark("turned");
    },
    holdMs: 1800,
};
