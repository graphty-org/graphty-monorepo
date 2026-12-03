/**
 * W279 Embedding Without React -- Plain HTML, Angular, Vue and Host Plugins: a graph built from a table
 * a host hands over (with one repeated row, merged), laid out, edges widthed by weight; the reader
 * drags a node to a new place, which pins it, and the place is kept across a refresh: the project is
 * saved, the reader goes back to the start page and reopens it from the recent projects. Adding
 * graphty-element to a plain page is pending (developer work outside the app).
 *
 * The drag needs node B's place on the screen, which a walk cannot read: it is read at the end of
 * the prepare (graphty-element's nodeScreenPosition and the drawing's box), after the layout settled,
 * so the walk drags from there. Where the drag left B is read by a recorder the prepare starts: on
 * every frame while the first drawing is in the page it keeps B's position once B is pinned, through
 * the public session.positions, in a page global the check reads after the reopen. The walk then reopens the project rather than reloading the page,
 * which a walk may not do; the plan allows it ("If the reload part duplicates save-and-reopen-a-project
 * ..."). Data: fixtures/host-table.csv (source,target,weight; 10 rows over A-G, A,B,2 twice).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W279.
 */
import assert from "node:assert/strict";

import { bind } from "../fixtures/prepared-state.mjs";

// read at the end of the prepare (Node side): where B is drawn, on the page, and where it is
const before = { screen: null, at: null };
const DRAG = { x: 120, y: 80 };

/**
 * Save (Control+S) under a name, Main menu > Back to start, then the project's tile in Recent
 * projects (shared/save-and-reopen-a-project.mjs walks the same controls).
 * @param u the user's hands
 * @param name the name the project is saved under
 */
async function saveAndReopen(u, name) {
    await u.key("Control+s");
    const dialog = u.page.getByRole("dialog", { name: /^Save .* as$/ });
    await dialog.getByRole("textbox", { name: "Name", exact: true }).click();
    await u.key("Control+a");
    await u.type(name);
    await u.click(dialog.getByRole("button", { name: "Save", exact: true }));
    await dialog.waitFor({ state: "hidden" });
    await u.click("Main menu");
    await u.page.getByRole("menuitem", { name: "Back to start", exact: true }).click();
    await u.page.getByRole("gridcell", { name: new RegExp(`^${name}`) }).click();
    await u.page.getByRole("button", { name: `Project: ${name}` }).waitFor();
}

export default {
    id: "W279",
    name: "Embedding Without React - Plain HTML, Angular, Vue and Host Plugins",
    data: "fixtures/host-table.csv (From: source, To: target, Weight: weight)",

    async prepare(p) {
        // load-tables-with-column-roles: "Open a file" guesses these roles; the check below holds it to them
        await p.openFile("host-table.csv");
        const mapping = await p.session((s) => s.data.sources()[0].mapping.tables.rows);
        assert.deepEqual(
            [mapping.rowsAre, mapping.source.column, mapping.target.column, mapping.weight],
            ["edges", "source", "target", "weight"],
            "the file loads with the plan's roles",
        );
        await p.session(async (s) => {
            // fix-a-data-issue: the repeated row, with the merge fix the issue offers
            for (const issue of s.data.issues().filter((i) => i.code === "repeated-edge"))
                await s.data.fix(issue, "merge");
            // apply-a-layout: force with the app's starting seed, settled
            await s.layout.set("force", { options: { seed: 1 } });
            await s.layout.settle();
        });
        await bind(p, { channel: "edge.width", column: "weight" });
        // select-nodes-on-the-canvas: A
        await p.session((s) => s.selection.apply({ nodes: ["A"] }, "replace", { cause: "user" }));
        // the recorder: B's position on the last frame it was pinned in the drawing the drag was made in
        await p.element((element) => {
            const record = { dragged: null };
            globalThis.w279Record = record;
            const tick = () => {
                if (!element.isConnected) return;
                const s = element.session;
                if (s.positions.pinned.has("B")) {
                    const at = s.positions.get("B");
                    record.dragged = { x: at.x, y: at.y, z: at.z ?? 0 };
                }
                requestAnimationFrame(tick);
            };
            tick();
        });
        Object.assign(
            before,
            await p.element((element) => {
                const box = element.getBoundingClientRect();
                const at = element.nodeScreenPosition("B");
                return { screen: { x: box.left + at.x, y: box.top + at.y }, at: element.session.positions.get("B") };
            }),
        );
    },

    async walk(u) {
        await u.step(
            "2. Drag a node to a new place (dragging pins it) and confirm it keeps its place after a refresh (save and reopen)",
            async () => {
                const { x, y } = before.screen;
                await u.page.mouse.move(x, y);
                await u.page.mouse.down();
                // a drag in small moves, as a hand makes it
                for (let i = 1; i <= 10; i++) await u.page.mouse.move(x + (DRAG.x * i) / 10, y + (DRAG.y * i) / 10);
                await u.page.mouse.up();
                await saveAndReopen(u, "Host table");
                await u.page.getByRole("treeitem", { name: /^Everything, .*\b7 nodes\b/ }).waitFor();
            },
        );
    },

    checks: {
        "7 nodes and 9 edges after the reopen: the repeated row stays merged": async (g) =>
            assert.deepEqual(await g.session((s) => [s.data.nodes().length, s.data.edges().length]), [7, 9]),
        "B is still pinned after the reopen, at the position it was dragged to": async (g) => {
            // positions.pinned holds node ids (isPinned reads a row index)
            const { pinned, at, all } = await g.session((s) => ({
                pinned: s.positions.pinned.has("B"),
                at: s.positions.get("B"),
                all: [...s.positions.pinned],
            }));
            assert.equal(pinned, true, `pinned after the reopen: ${JSON.stringify(all)}`);
            const dragged = await g.page.evaluate(() => globalThis.w279Record.dragged);
            assert.ok(dragged, "B was pinned by the drag");
            const off = Math.hypot(dragged.x - before.at.x, dragged.y - before.at.y, dragged.z - (before.at.z ?? 0));
            assert.ok(off > 1e-3, `the drag moved B from ${JSON.stringify(before.at)}`);
            for (const axis of ["x", "y", "z"])
                assert.ok(
                    Math.abs((at[axis] ?? 0) - dragged[axis]) < 1e-6,
                    `B is at ${JSON.stringify(at)}, dragged to ${JSON.stringify(dragged)}`,
                );
        },
        "edge widths follow weight": async (g) => {
            const rows = await g.session((s) =>
                s.data.edges().map((e) => [e.weight, s.styles.explain({ edge: e.id }).merged["edge.width"]]),
            );
            const sorted = [...rows].sort((a, b) => a[0] - b[0]);
            for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i][1] >= sorted[i - 1][1], JSON.stringify(sorted));
            assert.ok(sorted.at(-1)[1] > sorted[0][1]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Add graphty-element by script tag or module in a plain page",
            reason: "element-only (framework-neutral-embedding): a developer task outside the app",
        },
    ],
    knownBugs: [],
};
