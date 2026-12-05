/**
 * W287 Making an Embedded Graph Accessible: the conformance checks for a graph used by keyboard and
 * screen reader: Tab enters and leaves the canvas (no keyboard trap), a reader walks from a node to a
 * neighbor and back, the Table dock is a complete text twin, and with reduced motion a layout jumps to
 * its end instead of animating. Leaving the canvas with Escape is pending (Escape clears the
 * selection there, graphty-element/src/catalog/keymap.ts).
 *
 * Preparing: the browser emulates prefers-reduced-motion: reduce before the sample opens (harness
 * configuration); the app sets the element's reducedMotion to "auto" (graphty/src/workspace/frame/
 * ElementHost.tsx), so the system setting drives it. export-and-reuse-styles applies
 * fixtures/high-contrast.style.json. The motion record: a page frame loop the test starts keeps, for
 * every frame, the layout's motion and id and one node's position (all public session reads), so a
 * check can see whether the drawing moved while the layout was running.
 *
 * The plan's way back is "Back to Valjean", but that button belongs to Valjean's own list of
 * neighbors and is gone once a neighbor is selected (graphty/src/workspace/inspector/NodeValues.tsx);
 * the reader's way back from the neighbor is the neighbor's own list, which names Valjean.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W287.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { canvasTool, findNode } from "../steps.mjs";
import { fileOf } from "../fixtures/prepared-state.mjs";

/**
 * A node's Values tab, its Degree row (the list of its neighbors), then Enter on one neighbor.
 * @param u the user's hands
 * @param node the selected node's name
 * @param neighbor the neighbor's name
 */
async function neighborOf(u, node, neighbor) {
    await u.page.getByRole("tab", { name: "Values", exact: true }).click();
    await u.page
        .getByRole("button", { name: /^Degree/ })
        .first()
        .click();
    const list = u.page.getByRole("group", { name: new RegExp(String.raw`^${node} and \d+ connections?`) });
    await list.waitFor();
    const target = list.getByRole("button", { name: new RegExp(String.raw`^${neighbor}\b`) }).first();
    const focused = target.and(u.page.locator(":focus"));
    // counted work: Tab from the Degree row through the list until the neighbor has focus
    for (let presses = 0; presses < 120 && !(await focused.count()); presses++) await u.key("Tab");
    await focused.waitFor();
    await u.key("Enter");
}

export default {
    id: "W287",
    name: "Making an Embedded Graph Accessible",
    data: "Sample 'Les Miserables' (77 nodes) under prefers-reduced-motion: reduce",

    async prepare(p) {
        await p.page.emulateMedia({ reducedMotion: "reduce" });
        await p.openSample("Les Miserables");
        await p.session(
            async (s, template) => {
                await s.styles.applyTemplate(template);
                // the motion record, read by the check on reduced motion
                const node = s.data.nodes()[0].id;
                const record = { frames: [] };
                globalThis.w287MotionRecord = record;
                const tick = () => {
                    const at = s.positions.get(node);
                    record.frames.push({ motion: s.layout.motion, id: s.layout.id, at: at && [at.x, at.y, at.z] });
                    requestAnimationFrame(tick);
                };
                tick();
            },
            JSON.parse(readFileSync(fileOf("high-contrast.style.json"), "utf8")),
        );
    },

    async walk(u) {
        await u.step("1. Enter the graph with Tab and leave it with Tab or F6", async () => {
            const focused = u.page.locator('graphty-element[aria-label="Graph drawing"]:focus');
            // counted work: at most this many Tab presses reach any control on the page
            for (let presses = 0; presses < 80 && !(await focused.count()); presses++) await u.key("Tab");
            await focused.waitFor();
            await u.key("Tab");
            await u.page.locator('graphty-element[aria-label="Graph drawing"]:not(:focus)').waitFor();
        });
        await u.step("3. Walk from a node to a neighbor and back", async () => {
            // Valjean's Degree row lists his neighbors; Enter on one selects it; its own list leads back
            await findNode(u, "Valjean");
            await neighborOf(u, "Valjean", "Myriel");
            await u.page.getByRole("heading", { name: "Myriel", level: 2 }).waitFor();
            await neighborOf(u, "Myriel", "Valjean");
            await u.page.getByRole("heading", { name: "Valjean", level: 2 }).waitFor();
        });
        await u.step("4. Open the text twin of the graph", async () => {
            await u.key("Shift+T");
            await u.page.getByRole("grid", { name: "Nodes" }).waitFor();
        });
        await u.step("5. Check layout changes do not animate under reduced motion", async () => {
            await u.click(canvasTool(u, "Layout"));
            await u.page
                .getByRole("listbox", { name: "Layouts" })
                .getByRole("option")
                .filter({ has: u.page.getByText("Force", { exact: true }) })
                .click();
            // the sample opens under Force already ("Applied"): Reshuffle applies it again with a new seed
            await u.page.getByRole("form", { name: "Force" }).getByRole("button", { name: "Reshuffle" }).click();
        });
    },

    checks: {
        "the selection is Valjean again after the walk to a neighbor and back": async (g) =>
            assert.deepEqual(await g.session((s) => s.selection.nodes.map((id) => s.data.name(id))), ["Valjean"]),
        "the Table dock lists the 77 nodes": async (g) => {
            const count = Number(await g.page.getByRole("grid", { name: "Nodes" }).getAttribute("aria-rowcount"));
            const nodes = await g.session((s) => s.data.nodes().length);
            assert.equal(nodes, 77);
            // the header row is one of the grid's rows
            assert.equal(count - 1, nodes, `aria-rowcount ${count}`);
        },
        "the element follows the system's reduced motion": async (g) => {
            const { setting, system } = await g.element((e) => ({
                setting: e.reducedMotion,
                system: matchMedia("(prefers-reduced-motion: reduce)").matches,
            }));
            assert.equal(setting, "auto");
            assert.equal(system, true);
        },
        "the force layout jumped to its end: the drawing did not glide while it ran": async (g) => {
            const frames = await g.page.evaluate(() => globalThis.w287MotionRecord.frames);
            // Under reduced motion the element steps a running layout unseen and draws it once settled; a
            // layout still running after 600 unseen steps is drawn anyway, in a jump (MAX_UNSEEN_STEPS in
            // graphty-element/src/managers/LayoutManager.ts), one step a frame. So within a stretch of
            // running frames the node may jump at most once per 600 frames (plus the frame it settles on);
            // a glide would move it on nearly every frame.
            let stretches = 0;
            let lastBefore;
            for (let i = 1; i < frames.length; i++) {
                if (frames[i].motion !== "running" || frames[i - 1].motion === "running") continue;
                stretches++;
                lastBefore = frames[i - 1].at;
                let moves = 0;
                let j = i;
                for (; j < frames.length && frames[j].motion === "running"; j++)
                    if (JSON.stringify(frames[j].at) !== JSON.stringify(frames[j - 1].at)) moves++;
                const running = j - i;
                assert.ok(
                    moves <= Math.floor(running / 600) + 1,
                    `the node moved on ${moves} of ${running} frames while ${frames[i].id} was running`,
                );
            }
            assert.ok(stretches >= 1, "the reshuffled force layout ran");
            assert.equal(frames.at(-1).id, "force");
            assert.equal(frames.at(-1).motion, "settled");
            assert.ok(Array.isArray(lastBefore), "the node was drawn before the reshuffled layout ran");
            assert.notDeepEqual(frames.at(-1).at, lastBefore, "the node moved once the reshuffled layout settled");
        },
    },

    pending: [
        {
            step: 2,
            action: "Leave the graph with Escape",
            reason: "missing: Escape on the canvas means Clear selection (graphty-element/src/catalog/keymap.ts); nothing moves focus out of the canvas on Escape",
        },
    ],
    knownBugs: [
        {
            // the ngraph force engine publishes into the position array on every step
            // (NGraphLayoutEngine.step), past the reduced-motion hold in LayoutManager.step
            check: "the force layout jumped to its end: the drawing did not glide while it ran",
            bug: 11628,
        },
    ],
};
