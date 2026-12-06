/**
 * W329 Structured Neighborhood Navigation (TheBrain Plex): a note vault standing in for a TheBrain
 * export, navigated one neighborhood at a time. Prepared: the Reading list found and selected, the
 * canvas filtered to its one-hop and Rings around it. The walk moves on to Paper A:
 * clicks it, opens its neighborhood (G), filters to its neighbors, sets the layout transition to
 * Glide and applies Rings around Paper A. The checks watch the nodes glide (seen between the old and
 * new arrangement), then read the new rings. Importing a TheBrain export, authoring links and
 * navigation history are missing in the app.
 *
 * Moving on keeps the Reading list's neighborhood card on (the app looks up a card only for the same
 * center, graphty/src/workspace/inspector/NodeValues.tsx), so the shown set is the two cards'
 * intersection: n06, n07 and n08.
 *
 * Data: fixtures/notes-nodes.csv (21 rows) and fixtures/notes-links.csv (24 typed links), directed.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W329.
 */
import assert from "node:assert/strict";

import { loadTables } from "../prepare-data.mjs";
import { canvasTool, centerNode, clickCanvasCenter, filterToNeighbors } from "../steps.mjs";

/**
 * Every node's position now, by id, without waiting for a move to end.
 * @param g the readers
 * @returns id to [x, y, z]
 */
const positions = (g) =>
    g.session((s) => Object.fromEntries(s.data.nodes().map((n) => [n.id, Object.values(s.positions.get(n.id))])));

/**
 * Whether the shown nodes sit as Rings around n07 draws them: n07 in the middle, n06 and n08 on one ring.
 * @param at id to [x, y, z]
 * @returns true when they do
 */
function ringsAroundN07(at) {
    const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const r = ["n06", "n08"].map((id) => d(at[id], at.n07));
    return r[0] > 0 && Math.abs(r[0] - r[1]) <= 0.01 * r[0];
}

/**
 * Where n06, n07 and n08 are drawn on the screen now, mid-move included. session.positions holds
 * the layout's answer from the moment it is built; only the drawn picture travels
 * (graphty-element/src/transitions/LayoutTransitionRunner.ts), so a glide is read on the screen.
 * @param g the readers
 * @returns id to [x, y]
 */
const drawn = (g) =>
    g.element(
        (e, ids) =>
            Object.fromEntries(
                ids.map((id) => {
                    const at = e.nodeScreenPosition(id);
                    return [id, at ? [at.x, at.y] : null];
                }),
            ),
        ["n06", "n07", "n08"],
    );

/**
 * How far a triangle is from having equal sides at one corner, as a part of the longer side: 0
 * when the other two nodes sit on one ring around that corner. It does not change with where the
 * camera is or how far it is zoomed, so it compares two drawings of the same nodes.
 * @param at id to [x, y]
 * @param center the corner
 * @param a one other node
 * @param b the other
 * @returns the relative difference of the two sides
 */
function offRing(at, center, a, b) {
    const ra = Math.hypot(at[a][0] - at[center][0], at[a][1] - at[center][1]);
    const rb = Math.hypot(at[b][0] - at[center][0], at[b][1] - at[center][1]);
    return Math.abs(ra - rb) / Math.max(ra, rb);
}

/**
 * The canvas toolbar's Layout, Layout settings, Transition: Glide over three seconds, then a layout
 * chosen from the list (which stays open), its Center set to the selected node, and its Apply. The
 * drawn layout's form opens on the drawn options (Center: Reading list), so the selected node is
 * taken with "Use selected node as Center" (graphty/src/workspace/options/OptionsForm.tsx, NodeOption).
 * @param u the user's hands
 * @param layout the layout, as the list names it
 */
async function glideTo(u, layout) {
    await u.click(canvasTool(u, "Layout"));
    const popover = u.page.getByRole("dialog", { name: "Layout" });
    await u.click(popover.getByRole("button", { name: "Layout settings", exact: true }));
    const settings = u.page.getByRole("dialog", { name: "Layout settings" });
    await u.click(settings.getByRole("combobox", { name: "Transition", exact: true }));
    await u.page.getByRole("option", { name: "Glide", exact: true }).click();
    await u.click(settings.getByRole("textbox", { name: /^Seconds/ }));
    await u.key("ControlOrMeta+a");
    await u.type("3");
    await u.key("Tab");
    await u.click(popover.getByRole("option", { name: new RegExp(String.raw`^${layout}\b`) }).first());
    await u.click(popover.getByRole("button", { name: "Use selected node as Center", exact: true }));
    await u.click(popover.getByRole("button", { name: "Apply", exact: true }));
}

export default {
    id: "W329",
    name: "Structured Neighborhood Navigation (TheBrain Plex)",
    data: "fixtures/notes-nodes.csv (21 rows) and fixtures/notes-links.csv (24 typed links), directed",

    async prepare(p) {
        await loadTables(p, {
            nodes: "notes-nodes.csv",
            edges: "notes-links.csv",
            roles: {
                nodes: { key: "id", label: "title" },
                edges: { source: "source", target: "target", kind: "kind" },
            },
            directed: true,
        });
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [21, 24]);
        await p.session(async (s) => {
            const hit = s.find("Reading list").records.find((r) => r.kind === "node");
            await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
            await s.visibility.addCondition({
                effect: "keep",
                name: "Neighbors of Reading list",
                rule: { kind: "neighborhood", seeds: ["n06"], depth: 1 },
            });
            await s.layout.set("radial", { options: { seed: 1, root: "n06" } });
            await s.layout.settle();
        });
    },

    async walk(u) {
        await u.step("7. Move to the next neighborhood with an animated layout change", async () => {
            // Find puts Paper A notes in the middle of the drawing, then the click
            await centerNode(u, "Paper A notes");
            await clickCanvasCenter(u);
            await u.page.getByRole("heading", { name: "Paper A notes", level: 2 }).waitFor();
            // Neighborhood (G) on the selected node; no Escape first, which would clear the selection
            await u.key("g");
            await u.page.getByRole("group", { name: /^Paper A notes and \d+ connections?/ }).waitFor();
            await filterToNeighbors(u);
            // opening the neighborhood selected all of it, Reading list first: click Paper A notes
            // again so it alone is selected, the node the layout's Center takes
            await centerNode(u, "Paper A notes");
            await clickCanvasCenter(u);
            await u.page.getByRole("treeitem", { name: /^Selected, .*\b1 node\b/ }).waitFor();
            // centerNode set the reader's system to reduce motion, under which the element skips the
            // layout transition (Graph.setReducedMotion); the reader wants the glide, so motion is on
            await u.page.emulateMedia({ reducedMotion: "no-preference" });
            await glideTo(u, "Rings around a node");
        });
    },

    checks: {
        "the nodes are seen between the old and the new arrangement": async (g) => {
            // before, n07 and n08 are on one ring around n06 (Rings around Reading list); after, n06
            // and n08 are on one ring around n07; part of the way, they are drawn on neither
            const at = await drawn(g);
            assert.ok(Object.values(at).every(Boolean), JSON.stringify(at));
            const [old, now] = [offRing(at, "n06", "n07", "n08"), offRing(at, "n07", "n06", "n08")];
            assert.ok(old > 0.02 && now > 0.02, `not mid-move: ${JSON.stringify({ old, now, at })}`);
        },
        "the layout is Rings around n07, with n06 and n08 on its first ring": async (g) => {
            const now = await g.session(async (s) => {
                await s.layout.settle();
                return { id: s.layout.id, root: s.layout.options?.root };
            });
            assert.deepEqual(now, { id: "radial", root: "n07" });
            assert.ok(ringsAroundN07(await positions(g)));
        },
        "both neighborhood cards are on and the shown set is n06, n07 and n08": async (g) => {
            const facts = await g.session((s) => ({
                cards: s.visibility.conditions.filter((c) => c.on !== false).length,
                shown: [...s.visibility.nodes].map(String).sort(),
            }));
            assert.deepEqual(facts, { cards: 2, shown: ["n06", "n07", "n08"] });
        },
    },

    pending: [
        {
            step: 1,
            action: "Import a TheBrain export",
            reason: "note-format-import (missing): no TheBrain importer",
        },
        {
            step: 9,
            action: "Add thoughts and typed links by hand; navigation history back",
            reason: "analysis-history (partial): no node or edge authoring in the app; no navigation history",
        },
    ],
    knownBugs: [],
};
