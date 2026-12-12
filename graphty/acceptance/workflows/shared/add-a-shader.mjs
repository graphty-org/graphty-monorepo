/**
 * Add a shader to a layer: a layer's Style tab, Shaders "+", then a shader from the gallery: a Hull
 * around groups, grouped by a column, or an animated edge shader (Comets)
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Add a shader to a layer").
 */
import assert from "node:assert/strict";

import { everything, openFile, openSample } from "../steps.mjs";

/**
 * Shaders "+" on the open layer's Style tab (node or edge), then a shader's tile in the gallery.
 * @param u the user's hands
 * @param side "node" or "edge"
 * @param shader the shader's name, as its tile is named
 */
async function addShader(u, side, shader) {
    await u.click(`Add to ${side} shaders`);
    await u.page.getByTestId("shader-gallery").getByRole("button", { name: shader, exact: true }).click();
}

/**
 * What the Everything layer writes for a channel. Everything is one row with a node part and an edge
 * part, each listed as its own layer, so the part read is the one whose kind has the channel.
 * @param g the readers
 * @param channel "node.shaders" or "edge.shaders"
 * @returns the part's shader list
 */
const everythingShaders = (g, channel) =>
    g.session((s, c) => {
        const target = c.split(".")[0];
        const layer = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
        return structuredClone(s.styles.get(layer.id)?.set?.[c] ?? null);
    }, channel);

export default {
    id: "add-a-shader",
    name: "Add a shader to a layer",
    cases: [
        {
            name: "hull grouped by a column",
            async walk(u) {
                await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
                await u.step("Everything, Shaders '+', Hull", async () => {
                    await everything(u);
                    await addShader(u, "node", "Hull");
                });
                await u.step("Group by None, role", async () => {
                    await u.click("Group by None");
                    await u.page.getByRole("option", { name: /^role(,|$)/ }).click();
                });
            },
            checks: {
                "the Everything layer's node shaders are a Hull grouped by role": async (g) => {
                    const shaders = await everythingShaders(g, "node.shaders");
                    assert.equal(shaders?.length, 1, JSON.stringify(shaders));
                    assert.equal(shaders[0].shader, "metaball-hull");
                    assert.match(JSON.stringify(shaders[0].groupBy), /role/);
                },
                "one outline is drawn per role": async (g) => {
                    const drawn = await g.element((e) => {
                        const layer = e.session.styles
                            .list()
                            .find((l) => l.name === "Everything" && l.target === "node");
                        return (
                            e
                                .drawnShaders()
                                .groupOutlines.find((o) => o.layer === layer.id)
                                ?.groups.map(String) ?? []
                        );
                    });
                    assert.deepEqual(drawn.sort(), ["board", "staff", "volunteer"]);
                },
                "the Shaders section lists it, grouped by role": async (g) =>
                    assert.equal(await g.page.getByRole("button", { name: "Group by role" }).count(), 1),
            },
        },
        {
            name: "animated edge shader",
            async walk(u) {
                await u.step("open the Zachary's karate club sample", () => openSample(u, "Zachary's karate club"));
                await u.step("Everything, Edge, Shaders '+', Comets", async () => {
                    await everything(u);
                    await u.page.getByRole("tab", { name: "Edge", exact: true }).click();
                    await addShader(u, "edge", "Comets");
                });
            },
            checks: {
                "the Everything layer's edge shaders are Comets": async (g) => {
                    const shaders = await everythingShaders(g, "edge.shaders");
                    assert.deepEqual(
                        shaders?.map((x) => x.shader),
                        ["comet-tracers"],
                    );
                },
            },
        },
    ],
};
