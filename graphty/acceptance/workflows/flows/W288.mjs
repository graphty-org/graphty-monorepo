/**
 * W288 Testing an Embedded Graph View and Rendering It Headless: a developer writing tests needs a
 * seeded layout to be deterministic. The test opens friends.csv, applies force with seed 1 (prepared)
 * and keeps every node's position; the walk goes back to the start page, opens the same file again
 * and picks Force from the Layout menu, whose seed is the app's starting seed, 1
 * (graphty/src/workspace/layout/methods.ts); the open already drew it so, so the form shows
 * "Applied" unless the drawing differs. The check is that every node lands where it did the
 * first time. Rendering images on a server is pending. The click-and-assert and pin steps are the
 * shared steps inspect-a-node-or-edge and pin-a-node.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W288.
 */
import assert from "node:assert/strict";

import { canvasTool, openFile } from "../steps.mjs";

// the first run's positions, by node id (Node side, read by the check)
let first = {};

/**
 * Main menu > Back to start, answering Discard when the project has unsaved changes.
 * @param u the user's hands
 */
async function leaveProject(u) {
    await u.click("Main menu");
    await u.page.getByRole("menuitem", { name: "Back to start", exact: true }).click();
    const discard = u.page
        .getByRole("dialog", { name: "Discard unsaved changes?" })
        .getByRole("button", { name: "Discard" });
    const start = u.page.getByRole("button", { name: /^Open a file/ });
    await discard.or(start).first().waitFor();
    if (await discard.isVisible()) await discard.click();
}

export default {
    id: "W288",
    name: "Testing an Embedded Graph View and Rendering It Headless",
    data: "design/ui/studio/tool/files/friends.csv (From: source, To: target, Weight: weight)",

    async prepare(p) {
        await p.openFile("friends.csv");
        const mapping = await p.session((s) => s.data.sources()[0].mapping.tables.rows);
        assert.deepEqual(
            [mapping.rowsAre, mapping.source.column, mapping.target.column, mapping.weight],
            ["edges", "source", "target", "weight"],
            "the file loads with the plan's roles",
        );
        first = await p.session(async (s) => {
            await s.layout.set("force", { options: { seed: 1 } });
            await s.layout.settle();
            return Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)]));
        });
    },

    async walk(u) {
        await u.step("1. Check the seeded layout is deterministic", async () => {
            await leaveProject(u);
            await openFile(u, "friends.csv");
            await u.click(canvasTool(u, "Layout"));
            await u.page
                .getByRole("listbox", { name: "Layouts" })
                .getByRole("option")
                .filter({ has: u.page.getByText("Force", { exact: true }) })
                .click();
            const form = u.page.getByRole("form", { name: "Force" });
            assert.equal(await form.getByRole("spinbutton", { name: "Seed" }).inputValue(), "1");
            // Opening the file already lays it out with Force at the app's seed, so the form's button
            // reads a disabled "Applied" (graphty/src/workspace/layout/LayoutForm.tsx, ApplyRow); Apply
            // shows only when the drawing differs from these settings.
            const apply = form.getByRole("button", { name: "Apply", exact: true });
            const applied = form.getByRole("button", { name: "Applied", exact: true });
            await apply.or(applied).first().waitFor();
            if (await apply.isVisible()) await apply.click();
        });
    },

    checks: {
        "every node lands where the first seeded run put it": async (g) => {
            const now = await g.session((s) => ({
                id: s.layout.id,
                at: Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])),
            }));
            assert.equal(now.id, "force");
            assert.deepEqual(Object.keys(now.at).sort(), Object.keys(first).sort());
            for (const [id, p] of Object.entries(first))
                for (const axis of ["x", "y", "z"])
                    assert.ok(
                        Math.abs((now.at[id]?.[axis] ?? 0) - (p?.[axis] ?? 0)) < 1e-6,
                        `${id}.${axis}: ${now.at[id]?.[axis]} is ${p?.[axis]}`,
                    );
        },
    },

    pending: [
        {
            step: 2,
            action: "Render images on a server",
            reason: "capability headless-image-rendering (missing): no headless rendering",
        },
    ],
    knownBugs: [],
};
