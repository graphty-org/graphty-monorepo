// Round 2, clip 3.2: Layout > Map (flat: the graph is already in 2D), with Arc move: the accounts fly once to their nine cities
// and the transfers that cross the world show where the money goes: into Riga.
import { layoutPanel, mapOnCamera, setTransition } from "../ch6/map.js";
import { MONEY_CLIP, moneyCase } from "./money.js";

export default {
    id: "money-map",
    ...MONEY_CLIP,
    caption: "The money lands in Riga",
    async setup(h) {
        const { page } = h;
        await moneyCase(h);
        // the transition is a graph setting (Layout settings), written when picked: set it here so
        // the shot is short. The Map form's own choices are filmed at their defaults.
        await setTransition(page, "Arc move");
        await h.park({ x: 1120, y: 880 });
    },
    leadMs: 500,
    async run(h) {
        const form = await mapOnCamera(h);
        await h.click(form.getByRole("button", { name: "Apply" }));
        await layoutPanel(h.page).waitFor({ state: "hidden" });
        await h.move({ x: 1540, y: 900, width: 100, height: 60 }); // off the map while they fly
        h.mark("flying");
        await h.app.settled();
        h.mark("landed");
    },
    holdMs: 3000,
};
