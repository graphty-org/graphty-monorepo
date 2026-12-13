/**
 * Rename a style layer: its row in the Style layers tree, F2, the new name and Enter; the legend
 * then uses the new name (design/user-research/app-coverage/acceptance/common-functionality.md,
 * "Rename a style layer").
 */
import assert from "node:assert/strict";

import { analyze, canvasTool, fill, newLayer, openSample } from "../steps.mjs";

/**
 * A row of the Style layers tree, F2, the name typed over the old one and Enter.
 * @param u the user's hands
 * @param row the row's name now
 * @param name the new name
 */
async function rename(u, row, name) {
    await u.page.getByRole("treeitem", { name: new RegExp(`^${row},`) }).click();
    await u.key("F2");
    await u.page.getByRole("textbox", { name: "Layer name" }).waitFor();
    await u.key("Control+a");
    await u.type(name);
    await u.key("Enter");
}

/**
 * The canvas toolbar's Legend, unless the legend is shown already.
 * @param u the user's hands
 */
async function showLegend(u) {
    const legend = canvasTool(u, "Legend");
    if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
}

/**
 * The checks of a layer renamed: the element holds the name, the tree shows it, the legend uses it.
 * @param from the old name
 * @param to the new name
 * @returns the checks
 */
const renamed = (from, to) => ({
    [`the element's layer is named ${to}, none ${from}`]: async (g) => {
        const names = await g.session((s) => s.styles.list().map((l) => l.name));
        assert.ok(names.includes(to), JSON.stringify(names));
        assert.ok(!names.includes(from), JSON.stringify(names));
    },
    [`the Style layers tree shows ${to}`]: async (g) =>
        assert.equal(await g.page.getByRole("treeitem", { name: new RegExp(`^${to},`) }).count(), 1),
    [`a legend block belongs to ${to}`]: async (g) => {
        const owners = await g.session((s) => {
            const byId = new Map(s.styles.list().map((l) => [l.id, l.name]));
            const ids = s.styles.legend().flatMap((b) => [b.layerId, ...(b.layers ?? [])]);
            return ids.map((id) => byId.get(id));
        });
        assert.ok(owners.includes(to), JSON.stringify(owners));
    },
    [`the Legend shows ${to}`]: async (g) =>
        assert.match(await g.page.getByRole("region", { name: "Legend" }).innerText(), new RegExp(to)),
});

export default {
    id: "rename-a-style-layer",
    name: "Rename a style layer",
    cases: [
        {
            name: "a hand-made layer",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("new layer, fill orange", async () => {
                    await newLayer(u);
                    await fill(u, "orange");
                });
                await u.step("Layer 1, F2, Highlighted", () => rename(u, "Layer 1", "Highlighted"));
                await u.step("show the legend", () => showLegend(u));
            },
            checks: renamed("Layer 1", "Highlighted"),
        },
        {
            name: "a group layer",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("Analyze, Louvain, Run", () => analyze(u, "Louvain"));
                await u.step("open the Louvain folder", async () => {
                    await u.page.getByRole("treeitem", { name: /^Louvain, folder/ }).click();
                    await u.key("ArrowRight");
                    await u.page.getByRole("treeitem", { name: /^Group 1,/ }).waitFor();
                });
                await u.step("Group 1, F2, Core", () => rename(u, "Group 1", "Core"));
                await u.step("show the legend", () => showLegend(u));
            },
            checks: renamed("Group 1", "Core"),
        },
    ],
};
