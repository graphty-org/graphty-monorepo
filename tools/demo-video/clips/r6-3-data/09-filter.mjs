// Chapter 8, Data management: the Les Miserables network in its settled force drawing, every edge
// dark and wide. On camera the hand opens a new filter from the Data place, picks Edges, Value,
// shared_chapters and types 5: the editor's preview keeps the 51 strong ties and fades the rest; Done,
// and the weak edges are gone from the canvas.
//
// An edge filter, not a node one: a node filter (Degree 4+, "44 of 77") is listed as on but every node
// stays drawn and the title bar says "77 of 77 nodes" (app defect, reported). The layout runs again
// after Done and moves the nodes even after Layout > Keep positions (app defect, reported); the
// full-screen filter editor hides that move.
import { dataPlace, flat, REST } from "./data.js";

export default {
    id: "data-filter",
    chapter: 8,
    caption: "Filter nodes and edges by value",
    dataset: "Les Miserables",
    async setup(h) {
        await flat(h);
        // the edges dark and wide enough to read
        await h.app.layerEdges("Everything", { color: "4B5563", width: 32 });
        await h.app.settled();
        await dataPlace(h);
        await h.park({ x: 1180, y: 900 });
    },
    leadMs: 500,
    async run(h) {
        const { page } = h;
        await h.click(page.getByRole("button", { name: "Add filter" }).first());
        const editor = page.getByRole("dialog", { name: /^Filters \// });
        await h.waitFor(editor);
        h.mark("editor");
        await h.click(editor.locator("label").filter({ hasText: /^Edges$/ }).first());
        await h.click(editor.getByRole("button", { name: "Value", exact: true }));
        await h.click(page.getByRole("listbox", { name: "Attributes" }).getByRole("option", { name: /^shared_chapters/ }));
        const from = editor.getByRole("textbox", { name: /from, number$/ });
        await h.waitFor(from);
        await h.click(from);
        await h.type("5");
        await h.press("Enter");
        await h.waitFor(editor.getByText("51 of 254").first());
        h.mark("matches");
        await h.pause(1400);
        await h.click(editor.getByRole("button", { name: "Done" }));
        await h.waitFor(page.getByRole("button", { name: /^Filter: .*51 of 254 edges/ }));
        h.mark("filtered");
        await h.move(REST);
        await h.app.settled();
        h.mark("settled");
    },
    holdMs: 2000,
};
