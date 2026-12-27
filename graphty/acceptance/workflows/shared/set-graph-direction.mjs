/**
 * Set the graph's direction: the Direction choice of a source in Data place > Sources switches the graph
 * between directed and undirected, and what the element computes follows
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Set the graph's direction").
 */
import assert from "node:assert/strict";

import { openFile, place } from "../steps.mjs";

/**
 * One direction chosen on a file the app first reads the other way.
 * @param choice "Directed" or "Undirected"
 * @param file a file the app reads as the opposite direction
 * @param before what the element reads the file as before the choice ("directed" or "undirected")
 * @returns the case
 */
const direction = (choice, file, before) => ({
    name: choice,
    async walk(u) {
        await u.step(`open ${file}`, () => openFile(u, file));
        await u.step(`Data place > Direction: ${choice}`, async () => {
            await place(u, "Data");
            await u.page.getByRole("radiogroup", { name: "Direction" }).getByText(choice, { exact: true }).click();
        });
    },
    checks: {
        [`the graph's direction setting is ${choice}`]: async (g) =>
            assert.equal(await g.session((s) => s.config.data.directed), choice === "Directed"),
        [`the graph is read as ${choice.toLowerCase()}, not ${before}`]: async (g) =>
            assert.equal(await g.session((s) => s.data.statistics().directedness), choice.toLowerCase()),
        [`the Direction choice shows ${choice}`]: async (g) =>
            assert.ok(
                await g.page
                    .getByRole("radiogroup", { name: "Direction" })
                    .getByRole("radio", { name: choice, exact: true })
                    .isChecked(),
            ),
    },
});

export default {
    id: "set-graph-direction",
    name: "Set the graph's direction",
    cases: [
        // a GraphML file that declares its edges undirected
        direction("Directed", "depot-roles.graphml", "undirected"),
        // a from,to CSV the app reads as directed
        direction("Undirected", "messages.csv", "directed"),
    ],
};
