/**
 * W418 Browser WebXR Session on a Standalone Headset: Les Miserables with labels and tooltips from
 * the name column, Valjean found and selected, and a card keeping Valjean and his neighbors. The walk
 * rests the real pointer on Javert for his tooltip. graphty-element draws a node's tooltip on the
 * canvas (a text plane, graphty-element/src/Node.ts), not as an HTML role="tooltip", so the checks
 * read the hover event's tooltip words and the node's drawn tooltip.
 * Entering and leaving VR are pending (no WebXR device in headless Chromium); the check after Exit VR
 * (the selection kept) is the one to turn on with it. The overview minimap is element-only.
 *
 * Data: the sample "Les Miserables" (77 nodes, 254 edges).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W418.
 */
import assert from "node:assert/strict";

import { listenForHovers, screenPoint } from "../fixtures/prepared-state.mjs";
import { bindStyle, look } from "../prepare-data.mjs";

// where Javert is drawn on the page, read at the end of the prepare
let javert = null;

export default {
    id: "W418",
    name: "Browser WebXR Session on a Standalone Headset",
    data: "Sample 'Les Miserables' (77 nodes, 254 edges)",

    async prepare(p) {
        await p.openSample("Les Miserables");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [77, 254]);
        await bindStyle(p, "node.label", "name");
        await bindStyle(p, "node.tooltip", "name");
        await p.session(async (s) => {
            const hit = s.find("Valjean").records.filter((r) => r.kind === "node");
            await s.selection.apply({ nodes: hit.map((r) => r.id) }, "replace", { cause: "user" });
            await s.visibility.addCondition({
                effect: "keep",
                name: "Neighbors of Valjean",
                rule: { kind: "neighborhood", seeds: ["Valjean"], depth: 1 },
            });
        });
        await listenForHovers(p);
        // read once the neighbor card's shown nodes are laid out again and framed, or the pointer
        // lands where Javert was before the card
        javert = await screenPoint(p, "Javert");
    },

    async walk(u) {
        await u.step("2. Hover a node for its tooltip", async () => {
            await u.page.mouse.move(javert.x - 20, javert.y);
            await u.page.mouse.move(javert.x, javert.y, { steps: 4 });
        });
    },

    checks: {
        "the pointer rests on Javert": async (g) =>
            assert.equal(String(await g.session((s) => s.selection.hovered)), "Javert"),
        "Javert's tooltip is drawn and reads his name": async (g) => {
            const heard = await g.session(() => globalThis.heardHovers ?? []);
            assert.ok(
                heard.some((h) => h.node === "Javert" && h.tooltip === "Javert"),
                JSON.stringify(heard),
            );
            const shown = await g.element((e) => {
                const node = e.graph.getNode("Javert");
                return { drawn: node?.tooltip !== undefined, text: node?.tooltipText };
            });
            assert.deepEqual(shown, { drawn: true, text: "Javert" });
        },
        "Valjean alone is selected": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.selection.nodes].map(String)), ["Valjean"]),
        "the neighbor card keeps Valjean and his 36 neighbors": async (g) => {
            const shown = await g.session((s) => [...s.visibility.nodes].map(String));
            assert.equal(shown.length, 37);
            assert.ok(shown.includes("Valjean") && shown.includes("Javert"));
        },
        "labels and tooltips read the name column": async (g) => {
            const nodes = await g.session((s) => s.data.nodes());
            const labels = await look(g, "node", "node.label");
            const tips = await look(g, "node", "node.tooltip");
            for (const n of nodes) {
                assert.equal(labels[n.id], n.name, `${n.id}'s label`);
                assert.equal(tips[n.id], n.name, `${n.id}'s tooltip`);
            }
        },
    },

    pending: [
        {
            step: 1,
            action: "Find and press Enter VR (shown only when supported)",
            reason: "enter-vr-or-ar (pending: no WebXR in the test browser): WebXR has no device in headless Chromium; the command is disabled there ('Not available').",
        },
        {
            step: 3,
            action: "Overview minimap",
            reason: "element-only (overview-minimap): Element minimap never switched on by the app",
        },
        {
            step: 4,
            action: "Leave VR and continue on the 2D page with selection kept",
            reason: "enter-vr-or-ar (pending: no WebXR in the test browser): WebXR has no device in headless Chromium; the command is disabled there ('Not available').",
        },
    ],
    knownBugs: [],
};
