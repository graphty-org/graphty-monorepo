// Chapter 9, advanced styling: custom shaders on nodes and edges. It follows the shader gallery
// shot: the nodes already wear the Hologram shader (set in setup, as that shot ends), and on camera
// the hand adds Comets to the edges, which are wide and dim so the comets read against them.
import { backgroundColor, everything, inspector, ready3D, REST, setNumber } from "./adv.js";

export default {
    id: "advanced-shader-layer",
    chapter: 9,
    caption: "Use custom shaders for nodes and edges",
    dataset: "Les Miserables",
    async setup(h) {
        const { page } = h;
        const insp = inspector(page);
        await ready3D(h);
        await backgroundColor(h, "111827");
        await everything(h, "Edge");
        await setNumber(h, "Edge width", 24);
        const color = insp.getByRole("textbox", { name: /^Edge color, set here/ });
        await color.fill("475569");
        await color.press("Enter");
        await page.getByRole("tablist", { name: "Style for" }).getByRole("tab", { name: /^Node/ }).click();
        await setNumber(h, "Node size", 1.6);
        await h.app.settled();
        // a looping shader keeps the drawing changing: settle first, then add it and wait on frames
        await insp.getByRole("button", { name: "Add to node shaders" }).click();
        await page.getByRole("dialog", { name: "Shaders" }).getByRole("button", { name: "Hologram", exact: true }).click();
        await insp.getByRole("button", { name: "Remove hologram" }).waitFor();
        await page.getByRole("tablist", { name: "Style for" }).getByRole("tab", { name: /^Edge/ }).click();
        await h.app.frames(20);
        await h.park({ x: 1250, y: 760 });
    },
    async run(h) {
        const { page } = h;
        const insp = inspector(page);
        await h.click(insp.getByRole("button", { name: "Add to edge shaders" }));
        await h.click(page.getByRole("dialog", { name: "Shaders" }).getByRole("button", { name: "Comets" }));
        await h.waitFor(insp.getByRole("button", { name: "Remove comets" }));
        await h.move(REST);
        await h.app.frames(20);
        h.mark("comets");
    },
    holdMs: 3500,
};
