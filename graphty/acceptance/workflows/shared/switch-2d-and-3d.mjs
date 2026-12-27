/**
 * Switch between 2D and 3D: the toolbar's Mode dialog, or the 5 key
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Switch between 2D and 3D").
 */
import assert from "node:assert/strict";

import { canvasTool, openSample } from "../steps.mjs";

/**
 * Mode on the canvas toolbar, then a choice in its Mode dialog, then Escape to close it.
 * @param u the user's hands
 * @param choice "2D" or "3D"
 */
async function mode(u, choice) {
    await u.click(canvasTool(u, "Mode"));
    // the segmented control's radio input is drawn under its label: a user clicks the label
    await u.page.getByRole("dialog", { name: /^Mode/ }).getByText(choice, { exact: true }).click();
    await u.key("Escape");
}

/**
 * What a user sees after the switch: the element's dimension and the Mode button's name.
 * @param dimension "2d" or "3d"
 * @returns the checks
 */
const shows = (dimension) => ({
    [`the graph is drawn in ${dimension.toUpperCase()}`]: async (g) =>
        assert.equal(await g.session((s) => s.layout.dimension), dimension),
    [`the Mode button reads ${dimension.toUpperCase()}`]: async (g) =>
        assert.equal(await g.page.getByRole("button", { name: `Mode, ${dimension.toUpperCase()}` }).count(), 1),
});

export default {
    id: "switch-2d-and-3d",
    name: "Switch between 2D and 3D",
    cases: [
        {
            name: "to 2D",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("Mode, then 2D", () => mode(u, "2D"));
            },
            checks: shows("2d"),
        },
        {
            name: "to 3D",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("Mode, then 2D", () => mode(u, "2D"));
                await u.step("Mode, then 3D", () => mode(u, "3D"));
            },
            checks: shows("3d"),
        },
        {
            name: "with the 5 key",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("press 5", () => u.key("5"));
            },
            checks: shows("2d"),
        },
    ],
};
