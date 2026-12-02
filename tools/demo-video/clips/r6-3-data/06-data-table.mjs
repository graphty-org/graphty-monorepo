// Chapter 8, Data management: the Les Miserables network; the hand opens the Table (every node a row)
// and clicks Myriel's row: the node is selected and lit on the canvas above the table.
import { flat, REST } from "./data.js";

export default {
    id: "data-table",
    chapter: 8,
    caption: "Browse every node and edge",
    dataset: "Les Miserables",
    async setup(h) {
        await flat(h);
        await h.park({ x: 1180, y: 900 });
    },
    leadMs: 500,
    async run(h) {
        const { page } = h;
        await h.click("Table");
        const grid = page.getByRole("grid", { name: "Nodes" });
        await h.waitFor(grid);
        h.mark("table");
        await h.pause(500);
        await h.click(grid.getByText("Myriel", { exact: true }).last());
        await h.waitFor(page.getByRole("treeitem", { name: /^Selected, .*\b1 node\b/ }));
        h.mark("selected");
        await h.move(REST);
        await h.app.settled();
    },
    holdMs: 2200,
};
