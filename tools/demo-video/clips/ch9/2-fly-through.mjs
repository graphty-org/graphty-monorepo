// Present and share: a video tour of saved cameras on College football in 3D, colored by community.
// Setup saves three views that differ a lot (the whole graph, close on one community, round to the
// far side; the community view is zoomed toward it from the far side) and builds a tour of them. On camera: Play, so the camera flies the tour on the open
// canvas; then More > Export video..., Record: the dialog's bar and "Stop n of 3" show the video
// being made while the camera flies again behind it, and the file is saved (a cut shows it playing
// after this clip, from ~/ch9/). Marks: "play" (the click), "glided" (the tour ends), "record" (the
// Record click), "exported" (the notice).
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { OUT } from "../../lib/env.mjs";
import { FOOTBALL, football } from "../r6-5-hotkeys/hot.js";

// the tour's stops: [camera, fly in s, stay s]
const STOPS = [
    ["Whole graph", 0, 0.4],
    ["One community", 2.4, 0.6],
    ["Far side", 2.6, 0.6],
];

/**
 * Views, Save camera, renamed, its card folded (setup only).
 * @param page - the Playwright page
 * @param name - the camera's name
 */
async function saveCamera(page, name) {
    await page.getByRole("button", { name: "Save camera" }).click();
    const rename = page.getByRole("textbox", { name: /^Rename Camera \d+$/ });
    await rename.fill(name);
    await rename.press("Enter");
    await page.getByRole("button", { name: `Collapse ${name}` }).click();
    await page.getByRole("button", { name: `More for ${name}` }).waitFor();
}

/**
 * The Views place open (setup only); its button toggles, so it is clicked only when closed.
 * @param page - the Playwright page
 */
async function openViews(page) {
    const save = page.getByRole("button", { name: "Save camera" });
    if (!(await save.isVisible())) await page.getByRole("button", { name: "Views", exact: true }).click();
    await save.waitFor();
}

/** Where the light blue community sits in the far side view (px), and the wheel notches toward it. */
const COMMUNITY_AT = { x: 1330, y: 880 };
const COMMUNITY_ZOOM = 4;
/** How far (px) the drag that turns the whole graph round to its far side goes. */
const FAR_DRAG = 600;

/**
 * A still of a saved camera, to check the tour's stops differ (setup only).
 * @param page - the Playwright page
 * @param name - the file's name
 */
async function shot(page, name) {
    mkdirSync(join(OUT, "r10"), { recursive: true });
    await page.screenshot({ path: join(OUT, "r10", `fly-${name}.png`) });
}

export default {
    id: "fly-through",
    chapter: 9,
    caption: "Fly camera tours, export video",
    dataset: FOOTBALL,
    async setup(h) {
        const { page } = h;
        await h.app.mode("3D");
        await football(h); // Louvain colors, legend off, Fit
        await openViews(page);
        await saveCamera(page, STOPS[0][0]);
        // round to the far side: a long drag on the empty canvas turns the whole graph
        await page.mouse.move(400, 300);
        await page.mouse.down();
        await page.mouse.move(400 + FAR_DRAG, 340, { steps: 60 });
        await page.mouse.up();
        await h.app.settled();
        await saveCamera(page, STOPS[2][0]);
        await shot(page, "far-side");
        // close on one community: from the far side, the wheel zooms toward the pointer on the light
        // blue community (Louvain's groups mix on screen from the front, and Frame selection on a
        // group framed several others with it)
        await page.mouse.move(COMMUNITY_AT.x, COMMUNITY_AT.y);
        for (let i = 0; i < COMMUNITY_ZOOM; i++) await page.mouse.wheel(0, -100);
        await h.app.settled();
        await saveCamera(page, STOPS[1][0]);
        await shot(page, "one-community");
        // the tour
        await page.getByRole("button", { name: "New tour" }).click();
        await page.getByRole("textbox", { name: "Rename Tour 1" }).fill("Fly-through");
        await page.keyboard.press("Enter");
        for (const [i, [camera, fly, stay]] of STOPS.entries()) {
            await page.getByRole("button", { name: "Add camera to Fly-through" }).click();
            await page.getByRole("menuitem", { name: camera, exact: true }).click();
            const stop = page.getByRole("region", { name: `Stop ${i + 1}`, exact: true });
            await stop.getByRole("spinbutton", { name: "Fly in" }).fill(String(fly));
            await stop.getByRole("spinbutton", { name: "Stay" }).fill(String(stay));
            await stop.getByRole("spinbutton", { name: "Stay" }).press("Tab");
        }
        await page.getByRole("button", { name: "Collapse Fly-through" }).click();
        await page.getByRole("button", { name: `Go to ${STOPS[0][0]}` }).click();
        await h.app.settled();
        // keep the video the app makes, so a cut can show it after this clip
        mkdirSync(join(OUT, "ch9"), { recursive: true });
        page.once("download", (d) => void d.saveAs(join(OUT, "ch9", d.suggestedFilename())));
        await h.park({ x: 250, y: 470 });
    },
    async run(h) {
        const { page } = h;
        // the tour plays on screen: the camera flies whole graph > one community > far side
        await h.click(page.getByRole("button", { name: "Play Fly-through" }));
        h.mark("play");
        await h.move({ x: 1460, y: 900, width: 120, height: 60 }); // hand off the canvas's middle
        await h.waitFor(page.getByRole("button", { name: "Play Fly-through" }));
        h.mark("glided");
        await h.pause(500);
        await h.click(page.getByRole("button", { name: "More for Fly-through" }));
        await h.click(page.getByRole("menuitem", { name: "Export video..." }));
        const dialog = page.getByRole("dialog", { name: "Export video" });
        await h.click(dialog.getByRole("button", { name: "Record", exact: true }));
        h.mark("record");
        // the hand waits by the bar while the camera flies; the notice says the file is made
        await h.waitFor(
            page
                .getByRole("status")
                .filter({ hasText: /^Exported / })
                .first(),
        );
        h.mark("exported");
    },
    leadMs: 500,
    holdMs: 1500,
};
