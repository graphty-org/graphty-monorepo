// Round 2, clip 6.3: les-miserables-links.csv (character, linked_to, shared_chapters) opened from the
// drawn Open dialog: graphty reads the first two columns as each edge's ends by itself and draws the
// network. The data table opens with a new file and takes the lower half of the canvas, so the hand
// closes it and the network fills the canvas. A long still lead-in: the chapter's name sits over the
// first two seconds.
import { FILES_CLIP, FROM_START, openFromStart, REST } from "./files.js";

/** The folder the drawn Open dialog shows: the Les Miserables files, in several formats. */
const LES_MIS_FILES = {
    folder: "Les Miserables",
    files: [
        "les-miserables-links.csv",
        "les-miserables-characters.csv",
        "les-miserables.graphml",
        "les-miserables.gexf",
        "les-miserables.dot",
    ],
};

export default {
    id: "spreadsheet",
    ...FILES_CLIP,
    ...FROM_START,
    leadMs: 2400,
    caption: "Load spreadsheets as networks",
    async run(h) {
        const { page } = h;
        await openFromStart(h, h.file("les-miserables-links.csv"), LES_MIS_FILES);
        await h.waitFor(page.getByRole("treeitem", { name: /^Everything, .*\b77 nodes\b/ }));
        h.mark("drawn");
        const table = page.getByRole("button", { name: "Table", exact: true, pressed: true });
        if (await table.isVisible()) {
            await h.click(table);
            await h.waitFor(page.getByRole("button", { name: "Table", exact: true, pressed: false }));
        }
        h.mark("full");
        await h.move(REST);
        await h.app.settled();
        h.mark("settled");
    },
    holdMs: 2000,
};
