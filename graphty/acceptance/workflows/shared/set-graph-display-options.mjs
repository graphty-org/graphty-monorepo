/**
 * Set graph display options: Graph settings' Labels switches, removing a layer's label, and
 * Settings > Performance's GPU acceleration
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Set graph display options").
 */
import assert from "node:assert/strict";

import { everything, openSample } from "../steps.mjs";

/**
 * Graph settings under the Style layers, then one of its switches.
 * @param u the user's hands
 * @param name the switch's name
 */
async function graphSwitch(u, name) {
    await u.click("Graph settings");
    await u.page.getByRole("switch", { name }).click();
}

/**
 * The labels part of the element's behavior, as the app wrote it on the element.
 * @param g the readers
 * @returns an object with  declutter, avoidNodesAndEdges
 */
const labels = (g) => g.element((e) => ({ ...e.layoutBehavior?.labels }));

/**
 * The Everything layer's Text "+", Label, then the name column: every node is labeled.
 * @param u the user's hands
 */
async function labelByName(u) {
    await everything(u);
    await u.click("Add to node text");
    await u.page.getByRole("menuitem", { name: "Label", exact: true }).click();
    await u.page.getByRole("option", { name: /^name(,|$)/ }).click();
}

export default {
    id: "set-graph-display-options",
    name: "Set graph display options",
    cases: [
        {
            name: "Hide overlapping labels",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("Graph settings, Hide overlapping labels", () =>
                    graphSwitch(u, "Hide overlapping labels"),
                );
            },
            checks: {
                "the switch is on": async (g) =>
                    assert.ok(await g.page.getByRole("switch", { name: "Hide overlapping labels" }).isChecked()),
                "the element hides overlapping labels": async (g) => assert.equal((await labels(g)).declutter, true),
            },
        },
        {
            name: "Move labels off nodes and edges, off and on again",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("Graph settings, Move labels off nodes and edges: off", () =>
                    graphSwitch(u, "Move labels off nodes and edges"),
                );
                await u.step("Move labels off nodes and edges: on", () =>
                    u.page.getByRole("switch", { name: "Move labels off nodes and edges" }).click(),
                );
            },
            checks: {
                "the switch is on": async (g) =>
                    assert.ok(
                        await g.page.getByRole("switch", { name: "Move labels off nodes and edges" }).isChecked(),
                    ),
                "the element moves labels off nodes and edges": async (g) =>
                    assert.equal((await labels(g)).avoidNodesAndEdges, true),
            },
        },
        {
            name: "Move labels off nodes and edges, off",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("Graph settings, Move labels off nodes and edges: off", () =>
                    graphSwitch(u, "Move labels off nodes and edges"),
                );
            },
            checks: {
                "the switch is off": async (g) =>
                    assert.ok(
                        !(await g.page.getByRole("switch", { name: "Move labels off nodes and edges" }).isChecked()),
                    ),
                "the element leaves labels where they fall": async (g) =>
                    assert.equal((await labels(g)).avoidNodesAndEdges, false),
            },
        },
        {
            name: "remove a layer's label",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("Everything, Text +, Label, name", () => labelByName(u));
                await u.step("Remove label", () => u.click("Remove label"));
            },
            checks: {
                "no node is labeled": async (g) => {
                    const labeled = await g.session((s) =>
                        s.data.nodes().filter((n) => {
                            const v = s.styles.explain({ node: n.id }).merged["node.label"];
                            return v !== undefined && v !== null && v !== "";
                        }),
                    );
                    assert.deepEqual(labeled, []);
                },
            },
        },
        {
            name: "GPU acceleration on",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("Settings, Performance, GPU acceleration Required", async () => {
                    await u.click("Settings");
                    const dialog = u.page.getByRole("dialog", { name: "Settings" });
                    await dialog.getByText("Performance", { exact: true }).first().click();
                    await dialog.getByText("Required", { exact: true }).click();
                });
            },
            checks: {
                "the element requires GPU acceleration": async (g) =>
                    assert.equal(await g.element((e) => e.acceleration), "required"),
            },
        },
    ],
};
