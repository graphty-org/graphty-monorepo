// Round 2, clip 7.2: Les Miserables, Main menu > Export..., the Format list (Cytoscape, GraphML, GEXF,
// ...), Gephi CSV, Export: the file downloads.
import { flat } from "../r6-3-data/data.js";
import { exportOnCamera } from "./case.js";

export default {
    id: "back-to-gephi",
    chapter: 7,
    caption: "Export to other tools",
    dataset: "Les Miserables",
    async setup(h) {
        await flat(h);
        await h.park({ x: 170, y: 190 }); // near the Main menu, so the first move is short
    },
    leadMs: 500,
    async run(h) {
        const { page } = h;
        const dialog = await exportOnCamera(h);
        h.mark("dialog");
        // the hand drifts into the dialog (a move off the controls ends the menu's run of input, so
        // the push-in after "dialog" frames the dialog, not the menu)
        await h.move({ x: 900, y: 420, width: 200, height: 60 });
        await h.click(dialog.getByRole("combobox", { name: "Format" }));
        // the list stays open a moment: the formats other tools read are the point of the shot
        await h.hover(page.getByRole("option", { name: "Cytoscape.js JSON", exact: true }), 700);
        await h.click(page.getByRole("option", { name: "Gephi CSV", exact: true }));
        await h.pause(700);
        const download = page.waitForEvent("download");
        await h.hover(dialog.getByRole("button", { name: "Export", exact: true }), 500);
        await h.click(dialog.getByRole("button", { name: "Export", exact: true }));
        await download;
        h.mark("exported");
    },
    holdMs: 2000,
};
