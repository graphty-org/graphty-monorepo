/**
 * Save a camera view and go back to it: Views, Save camera, a name; then the card's Go; and the
 * card's Export image... (design/user-research/app-coverage/acceptance/common-functionality.md,
 * "Save a camera view and go back to it").
 */
import assert from "node:assert/strict";

import { openSample } from "../steps.mjs";

/**
 * Views, Save camera, then the new card's name typed over "Camera 1" and Enter.
 * @param u the user's hands
 * @param name the camera's name
 */
async function saveCamera(u, name) {
    await u.click("Views");
    await u.click("Save camera");
    await u.page.getByRole("textbox", { name: /^Rename Camera/ }).waitFor();
    await u.key("Control+a");
    await u.type(name);
    await u.key("Enter");
    await u.page.getByRole("button", { name: `Go to ${name}` }).waitFor();
}

/**
 * Scroll the wheel over the middle of the graph drawing, toward the user: the camera zooms in.
 * @param u the user's hands
 */
async function zoomIn(u) {
    const box = await u.page.getByRole("img", { name: "Graph drawing" }).boundingBox();
    await u.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 5; i++) await u.page.mouse.wheel(0, -400);
}

/**
 * The camera now and the saved view's camera, each its position and target.
 * @param g the readers
 * @param name the saved view
 * @returns an object with  now, saved
 */
const cameras = (g, name) =>
    g.element((e, view) => {
        const pick = (c) => c && { position: c.position, target: c.target };
        return { now: pick(e.getCameraState()), saved: pick(e.session.views.get(view)?.camera) };
    }, name);

/**
 * Whether two cameras stand at the same place looking at the same point, to a small part of their
 * distance from it.
 * @param a a camera's { position, target }
 * @param b another
 * @returns true when they match
 */
function sameCamera(a, b) {
    const d = (p, q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
    const reach = Math.max(d(a.position, a.target), 1e-6);
    return d(a.position, b.position) <= reach * 0.01 && d(a.target, b.target) <= reach * 0.01;
}

export default {
    id: "save-and-open-a-camera-view",
    name: "Save a camera view and go back to it",
    cases: [
        {
            name: "save",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("Views, Save camera, name it Overview", () => saveCamera(u, "Overview"));
            },
            checks: {
                "the project holds the view Overview": async (g) =>
                    assert.ok(await g.session((s) => s.views.has("Overview"))),
                "the Views place shows its card": async (g) =>
                    assert.ok(await g.page.getByRole("region", { name: "Overview" }).isVisible()),
                "the view holds a camera: where it stands and what it looks at": async (g) => {
                    const { saved } = await cameras(g, "Overview");
                    const numbers = (p) => p && [p.x, p.y, p.z].every((v) => Number.isFinite(v));
                    assert.ok(saved && numbers(saved.position) && numbers(saved.target), JSON.stringify(saved));
                },
            },
        },
        {
            name: "go",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("Views, Save camera, name it Overview", () => saveCamera(u, "Overview"));
                await u.step("zoom in with the wheel", () => zoomIn(u));
                await u.step("Save camera, name it Close", async () => {
                    // the Views place is still open from the first save
                    await u.click("Save camera");
                    await u.page.getByRole("textbox", { name: /^Rename Camera/ }).waitFor();
                    await u.key("Control+a");
                    await u.type("Close");
                    await u.key("Enter");
                    await u.page.getByRole("button", { name: "Go to Close" }).waitFor();
                });
                await u.step("Go to Overview", () => u.click("Go to Overview"));
            },
            checks: {
                "the wheel moved the camera: Close was saved somewhere other than Overview": async (g) => {
                    const [{ saved: overview }, { saved: close }] = [
                        await cameras(g, "Overview"),
                        await cameras(g, "Close"),
                    ];
                    assert.ok(!sameCamera(overview, close), JSON.stringify({ overview, close }));
                },
                "the camera is back at the saved one": async (g) => {
                    const { now, saved } = await cameras(g, "Overview");
                    assert.ok(sameCamera(now, saved), JSON.stringify({ now, saved }));
                },
            },
        },
        {
            name: "export one image per view",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("Views, Save camera, name it Overview", () => saveCamera(u, "Overview"));
                await u.step("More for Overview, Export image..., Export", async () => {
                    await u.click("More for Overview");
                    await u.page.getByRole("menuitem", { name: /^Export image/ }).click();
                    const saved = u.page.waitForEvent("download");
                    await u.page.getByRole("dialog").getByRole("button", { name: "Export", exact: true }).click();
                    // the step ends when the browser saves the file, and fails unless it is the right kind
                    assert.match((await saved).suggestedFilename(), /\.(png|jpe?g|webp)$/i);
                });
            },
            checks: {
                "the project still holds the view Overview": async (g) =>
                    assert.ok(await g.session((s) => s.views.has("Overview"))),
            },
        },
    ],
};
