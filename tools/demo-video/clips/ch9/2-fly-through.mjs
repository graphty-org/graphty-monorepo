// Present and share: a video tour of saved cameras on College football in 3D, colored by community.
// Setup saves three views that differ a lot (the whole graph, close on one community, round to the
// far side; the community view is aimed from the far side at the light blue community until it
// fills the frame) and builds a tour of them. On camera: Play, so the camera flies the tour on the open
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

/** The light blue community's color as drawn (lit spheres vary about it), and how near counts. */
const COMMUNITY_RGB = [157, 197, 235];
const COMMUNITY_TOLERANCE = 32;
/** How tall (px) the middle 80% of the community should stand at its stop: it fills the frame. */
const COMMUNITY_HEIGHT = 480;
/** How far (px) the drag that turns the whole graph round to its far side goes. */
const FAR_DRAG = 600;
/** The turns tried to bring the community to the front, and how far (px) each turn's drag goes. */
const TURNS = 8;
const TURN_DRAG = 150;

/**
 * Where the light blue community is drawn now: the middle and height of its pixels on the canvas
 * (setup only).
 * @param page - the Playwright page
 * @param box - the canvas's box
 * @returns `{ x, y, height, n }` in page pixels (height: of the middle 80% of its pixels, top to
 *   bottom; n: how many sampled pixels are its color, more when it is nearer and less hidden)
 */
async function communityOnScreen(page, box) {
    const { PNG } = await import("pngjs");
    const png = PNG.sync.read(await page.screenshot());
    let n = 0;
    let sx = 0;
    let sy = 0;
    const ys = [];
    for (let y = Math.round(box.y); y < box.y + box.height; y += 2) {
        for (let x = Math.round(box.x); x < box.x + box.width; x += 2) {
            const i = (y * png.width + x) * 4;
            const near = COMMUNITY_RGB.every((c, k) => Math.abs(png.data[i + k] - c) < COMMUNITY_TOLERANCE);
            if (!near) continue;
            n++;
            sx += x;
            sy += y;
            ys.push(y);
        }
    }
    if (n < 50) throw new Error("fly-through: the light blue community is not on the canvas");
    // the middle 80% of its pixels, so a stray node far off does not count as the group's size
    return { x: sx / n, y: sy / n, height: ys[Math.floor(n * 0.9)] - ys[Math.floor(n * 0.1)], n };
}

/**
 * Turn the graph round until the light blue community is in front (setup only): drags of TURN_DRAG
 * px across the empty canvas, each scored by how many of the community's pixels show (in front,
 * it is nearer and nothing hides it), then the drags back to the best turn. Turned first and
 * zoomed after, so the zoom closes in on the community and not on the groups in front of it.
 * @param h - the hand
 */
async function turnCommunityToFront(h) {
    const { page } = h;
    const box = await page.getByRole("region", { name: "Graph drawing" }).boundingBox();
    const drag = async (dx) => {
        const x0 = dx > 0 ? 400 : 400 - dx; // the drag stays on the canvas either way
        await page.mouse.move(x0, 300);
        await page.mouse.down();
        await page.mouse.move(x0 + dx, 300, { steps: 30 });
        await page.mouse.up();
        await h.app.settled();
    };
    const scores = [(await communityOnScreen(page, box)).n];
    for (let i = 1; i < TURNS; i++) {
        await drag(TURN_DRAG);
        scores.push((await communityOnScreen(page, box)).n);
    }
    const best = scores.indexOf(Math.max(...scores));
    console.log(`fly-through: community pixels by turn ${scores.join(", ")}; best turn ${best}`);
    for (let i = TURNS - 1; i > best; i--) await drag(-TURN_DRAG);
}

/**
 * Aim the camera at the light blue community: a middle-button drag (the 3D pan) brings its middle to the
 * canvas's middle, then the wheel zooms in on it, until it stands COMMUNITY_HEIGHT tall (setup only).
 * Louvain's groups mix on screen from the front, and Frame selection on a group framed several
 * others with it, so the camera is aimed by what is drawn.
 * @param h - the hand
 */
async function aimAtCommunity(h) {
    const { page } = h;
    const box = await page.getByRole("region", { name: "Graph drawing" }).boundingBox();
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 - 40 };
    for (let step = 0; step < 12; step++) {
        const seen = await communityOnScreen(page, box);
        const dx = middle.x - seen.x;
        const dy = middle.y - seen.y;
        if (Math.hypot(dx, dy) > 30) {
            // a middle-button drag (no context menu, unlike the right) from an empty corner of the
            // canvas, on the side the drag moves away from
            const from = {
                x: dx < 0 ? box.x + box.width - 80 : box.x + 80,
                y: dy < 0 ? box.y + box.height - 140 : box.y + 80,
            };
            await page.mouse.move(from.x, from.y);
            await page.mouse.down({ button: "middle" });
            await page.mouse.move(from.x + dx, from.y + dy, { steps: 30 });
            await page.mouse.up({ button: "middle" });
            await h.app.settled();
            const after = await communityOnScreen(page, box);
            if (Math.hypot(after.x - seen.x, after.y - seen.y) < 5)
                throw new Error("fly-through: the pan did not move");
            continue;
        }
        if (seen.height >= COMMUNITY_HEIGHT) return;
        await page.mouse.move(middle.x, middle.y);
        await page.mouse.wheel(0, -100);
        await h.app.settled();
    }
}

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
        // close on one community: turned until the light blue community is in front, then the
        // camera aimed at it until it fills most of the frame
        await turnCommunityToFront(h);
        await aimAtCommunity(h);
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
