// Chapter 6, clip 3: the globe (Natural Earth) with the Sydney to Keflavik route drawn bold, turned so the route faces
// the camera; the key 5 (Mode > 2D) unrolls it into a flat world map with the route kept.
import { inspector, sydneyToKeflavik } from "../r2-4-show-found/flights.js";
import { FLIGHTS, onMap, still } from "./map.js";

export default {
    id: "flat-map",
    chapter: 6,
    caption: "Switch between globe and flat map",
    dataset: FLIGHTS,
    async setup(h) {
        const { page } = h;
        await onMap(h, { map: "Natural Earth" }); // the globe on the bundled color map: land reads, and no tiles stream in
        await h.app.layerEdges("Everything", { color: "E4E4E4" }); // every route pale, so the found one stands out
        await sydneyToKeflavik(h);
        // the found route bold, as fewest-flights leaves it
        const insp = inspector(page);
        await insp.getByRole("tab", { name: "Style" }).click();
        await page.getByRole("tablist", { name: "Style for" }).getByRole("tab", { name: /^Edge/ }).click();
        const width = insp.getByRole("spinbutton", { name: "Edge width" });
        await width.fill("240");
        await width.press("Enter");
        // turn the globe from Africa toward Asia, so the route faces the camera
        const box = await page.getByRole("region", { name: "Graph drawing" }).boundingBox();
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        await page.mouse.move(cx + 350, cy - 200);
        await page.mouse.down();
        await page.mouse.move(cx - 350, cy + 200, { steps: 40 });
        await page.mouse.up();
        await h.app.settled();
        await still(page);
        await h.park({ x: 1130, y: 870 }); // near the toolbar: the clip is about the result, not the trip
    },
    async run(h) {
        const { page } = h;
        h.mark("globe");
        await h.pause(1200);
        h.mark("pressed");
        // 5 is Mode > 2D's key; the badge shows it beside the Mode button
        await h.shortcut("5", { near: page.getByRole("button", { name: /^Mode, / }), label: "2D" });
        await page.getByRole("button", { name: "Mode, 2D" }).waitFor();
        await h.move({ x: 1520, y: 880, width: 100, height: 60 });
        h.mark("flat");
        await still(page); // the flat map has finished drawing
        h.mark("tiles in");
    },
    holdMs: 2000,
};
