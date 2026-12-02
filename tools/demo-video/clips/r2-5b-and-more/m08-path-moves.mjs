// Present and share: the Comets shader on a long path's edges only (its own layer): APOE to NDUFS1,
// 6 hops, the same route as the shortest-path clip, the whole route framed.
import {
    alzLouvain,
    ALZ_CLIP,
    frameNodes,
    labelLayer,
    LONG_FROM,
    LONG_TO,
    readPath,
    runPath,
} from "../r2-2-alzheimer/alz.js";
import { hideLegend, inspector, MORE, REST } from "./more.js";

export default {
    id: "path-moves",
    ...ALZ_CLIP,
    chapter: MORE,
    caption: "Animate paths for presentations",
    async setup(h) {
        const { page } = h;
        await alzLouvain(h);
        await hideLegend(page);
        await h.app.layerEdges("Everything", { color: "E4E4E4" }); // the rest pale, so the path stands out
        await runPath(h, LONG_FROM, LONG_TO);
        const path = await readPath(h);
        await h.app.layerEdges("Shortest path", { width: 90 });
        await labelLayer(h, "Shortest path");
        // the whole route framed, so its proteins and the comets on it read
        await frameNodes(h, path);
        await page.getByRole("treeitem", { name: /^Shortest path, / }).click(); // its layer in the inspector again
        await inspector(page).getByRole("tab", { name: "Style", exact: true }).click();
        await page.getByRole("tablist", { name: "Style for" }).getByRole("tab", { name: /^Edge/ }).click();
        await h.app.settled();
        await h.park({ x: 1250, y: 760 });
    },
    async run(h) {
        const { page } = h;
        await h.click(inspector(page).getByRole("button", { name: "Add to edge shaders" }));
        const shaders = page.getByRole("dialog", { name: "Shaders" });
        await h.click(shaders.getByRole("button", { name: "Comets", exact: true }));
        // picking a tile may close the picker itself; close it by hand only if it stays
        if (await shaders.isVisible()) await h.click(shaders.getByRole("button", { name: "Close Shaders" }));
        await h.move(REST);
        h.mark("comets");
    },
    holdMs: 2500,
};
