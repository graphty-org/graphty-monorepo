/**
 * Build and play a camera tour: Views, New tour, its cameras and a pause, then Play; and the tour
 * card's Export video... (design/user-research/app-coverage/acceptance/common-functionality.md,
 * "Build and play a camera tour").
 */
import assert from "node:assert/strict";

import { openSample } from "../steps.mjs";

/**
 * Views, New tour named Walk, then its stops: the Top camera, the Side camera and a pause.
 * @param u the user's hands
 */
async function buildWalk(u) {
    await u.click("Views");
    await u.click("New tour");
    await u.page.getByRole("textbox", { name: "Rename Tour 1" }).waitFor();
    await u.key("Control+a");
    await u.type("Walk");
    await u.key("Enter");
    for (const camera of ["Top", "Side"]) {
        await u.click("Add camera to Walk");
        await u.page.getByRole("menuitem", { name: new RegExp(String.raw`^${camera}\b`) }).click();
    }
    await u.click("Add pause to Walk");
}

const build = {
    "the project holds the tour Walk: Top, Side, then a pause": async (g) => {
        const stops = await g.session((s) => s.tours.get("Walk")?.stops);
        assert.equal(stops?.length, 3, JSON.stringify(stops));
        assert.equal(JSON.stringify(stops[0]).includes('"Top"'), true, "the first stop is the Top camera");
        assert.equal(JSON.stringify(stops[1]).includes('"Side"'), true, "the second stop is the Side camera");
        assert.ok(typeof stops[2].pause === "number", "the third stop is a pause");
    },
};

export default {
    id: "build-and-play-a-tour",
    name: "Build and play a camera tour",
    cases: [
        {
            name: "build and play",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("Views, New tour Walk, add Top, Side and a pause", () => buildWalk(u));
                await u.step("Play Walk: it plays, then ends", async () => {
                    await u.click("Play Walk");
                    await u.page.getByRole("button", { name: "Stop tour" }).first().waitFor();
                    await u.page.getByRole("button", { name: "Play Walk" }).waitFor();
                });
            },
            checks: build,
        },
        {
            name: "export video",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("Views, New tour Walk, add Top, Side and a pause", () => buildWalk(u));
                await u.step("More for Walk, Export video..., Record", async () => {
                    await u.click("More for Walk");
                    await u.page.getByRole("menuitem", { name: /^Export video/ }).click();
                    const saved = u.page.waitForEvent("download");
                    await u.page.getByRole("dialog").getByRole("button", { name: "Record", exact: true }).click();
                    // the step ends when the browser saves the file, and fails unless it is the right kind
                    assert.match((await saved).suggestedFilename(), /\.(webm|mp4|mkv|mov)$/i);
                });
            },
            checks: {
                ...build,
            },
        },
    ],
};
