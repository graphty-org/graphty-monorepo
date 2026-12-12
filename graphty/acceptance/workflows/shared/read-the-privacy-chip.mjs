/**
 * Read the privacy chip: the status bar's chip says whether anything leaves the machine ("Local
 * only" with usage data off and no AI provider), its tooltip says what is sent, and a click opens
 * Settings > Privacy (design/user-research/app-coverage/acceptance/common-functionality.md, "Read
 * the privacy chip").
 */
import assert from "node:assert/strict";

import { openSample } from "../steps.mjs";

/**
 * The chip, by the words it shows.
 * @param page the page
 * @param words the chip's words
 * @returns the chip, as a locator
 */
const chip = (page, words) => page.getByRole("button", { name: words, exact: true });

/**
 * The tooltip a user reads while hovering the chip.
 * @param g the readers
 * @returns its text, or "" when none is shown
 */
async function tooltip(g) {
    const tips = g.page.getByRole("tooltip");
    return (await tips.count()) === 0 ? "" : (await tips.allInnerTexts()).join(" | ");
}

/**
 * Settings, open on its Privacy section.
 * @param g the readers
 */
async function settingsOnPrivacy(g) {
    const settings = g.page.getByRole("dialog", { name: "Settings" });
    assert.ok(await settings.isVisible(), "Settings is open");
    assert.ok(
        await settings.getByRole("switch", { name: "Share usage data" }).isVisible(),
        "the Privacy section's Share usage data switch is shown",
    );
}

export default {
    id: "read-the-privacy-chip",
    name: "Read the privacy chip",
    cases: [
        {
            name: "usage data off, no AI provider: Local only",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("hover the privacy chip", () => chip(u.page, "Local only").hover());
            },
            checks: {
                "the chip reads Local only": async (g) => assert.ok(await chip(g.page, "Local only").isVisible()),
                "its tooltip says nothing is sent and that it opens Settings > Privacy": async (g) =>
                    assert.match(await tooltip(g), /Nothing is sent\. Opens Settings > Privacy/),
            },
        },
        {
            name: "a click opens Settings > Privacy",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("click the privacy chip", () => u.click(chip(u.page, "Local only")));
            },
            checks: {
                "Settings opens on its Privacy section": settingsOnPrivacy,
            },
        },
        {
            name: "usage data on: content masked",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("click the privacy chip, then turn on Share usage data", async () => {
                    await u.click(chip(u.page, "Local only"));
                    await u.page
                        .getByRole("dialog", { name: "Settings" })
                        .getByRole("switch", { name: "Share usage data" })
                        .click();
                });
                await u.step("close Settings and hover the chip", async () => {
                    await u.key("Escape");
                    await u.page.getByRole("dialog", { name: "Settings" }).waitFor({ state: "hidden" });
                    await chip(u.page, "Usage data on, content masked").hover();
                });
            },
            checks: {
                "the chip reads Usage data on, content masked": async (g) =>
                    assert.ok(await chip(g.page, "Usage data on, content masked").isVisible()),
                "its tooltip says usage data is sent with content masked": async (g) =>
                    assert.match(await tooltip(g), /Usage data is sent, content masked\. Opens Settings > Privacy/),
            },
            // Closing Settings puts focus back on the chip, which opens its tooltip hidden (focus a
            // script returned); the pointer then moving onto the chip never shows it.
            knownBugs: [
                {
                    check: "its tooltip says usage data is sent with content masked",
                    bug: 11260,
                },
            ],
        },
    ],
};
