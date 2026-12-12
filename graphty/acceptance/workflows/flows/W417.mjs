/**
 * W417 From a 3D Session to a Shareable 2D Deliverable: Les Miserables in 3D, laid out with
 * ForceAtlas2, Louvain groups, a saved camera "Finding", a note on Valjean and a tour "Fly-through".
 * The walk switches to 2D for the figure through the toolbar's Mode dialog. The standard-views panel
 * at a set DPI is missing in the app.
 *
 * Against the plan: the deliverable check reopens the saved project; that round trip is the shared
 * step save-and-reopen-a-project's own test, so this test reads the saved project's text for the
 * camera, the tour and the note instead.
 *
 * Data: the sample "Les Miserables" (77 nodes, 254 edges).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W417.
 */
import assert from "node:assert/strict";

import { runFor } from "../prepare-analysis.mjs";
import { applyLayout } from "../prepare-data.mjs";
import { canvasTool } from "../steps.mjs";

const NOTE = "Valjean bridges the groups";

export default {
    id: "W417",
    name: "From a 3D Session to a Shareable 2D Deliverable",
    data: "Sample 'Les Miserables' (77 nodes, 254 edges)",

    async prepare(p) {
        await p.openSample("Les Miserables");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [77, 254]);
        await p.session((s) => s.layout.setDimension("3d"));
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await runFor(p, "louvain", "Louvain");
        await p.session(async (s, text) => {
            await s.views.save([{ name: "Finding" }]);
            await s.notes.add({ text, targets: [{ node: "Valjean" }] });
            await s.tours.save([{ name: "Fly-through", tour: { stops: [{ view: "Finding" }] } }]);
        }, NOTE);
    },

    async walk(u) {
        await u.step("2. Switch to 2D for the figure", async () => {
            await u.click(canvasTool(u, "Mode"));
            // the segmented control's radio input is drawn under its label: a user clicks the label
            await u.page.getByRole("dialog", { name: /^Mode/ }).getByText("2D", { exact: true }).click();
            await u.key("Escape");
        });
    },

    checks: {
        "the graph is drawn in 2D and the Mode button says so": async (g) => {
            assert.equal(await g.session((s) => s.layout.dimension), "2d");
            assert.equal(await g.page.getByRole("button", { name: "Mode, 2D" }).count(), 1);
        },
        "the camera Finding, the tour Fly-through and the note on Valjean are kept": async (g) =>
            assert.deepEqual(
                await g.session((s) => ({
                    view: s.views.has("Finding"),
                    // session.tours is a map from a tour's name to the tour
                    tour: s.tours.has("Fly-through"),
                    notes: s.notes.list().map((n) => [n.text, n.targets.some((t) => t.node === "Valjean")]),
                })),
                { view: true, tour: true, notes: [[NOTE, true]] },
            ),
        "the Louvain groups have their layers": async (g) => {
            const groups = await g.session(
                (s) => s.styles.list().filter((l) => l.source?.by === "run" && /^Group \d+$/.test(l.name)).length,
            );
            assert.ok(groups >= 3, `${groups} group layers`);
        },
        "the saved project carries the camera, the tour and the note": async (g) => {
            const text = await g.session(async (s) => (await s.project.save({ format: 1 })).text);
            for (const want of ["Finding", "Fly-through", NOTE])
                assert.ok(text.includes(want), `the save holds ${want}`);
        },
    },

    pending: [
        {
            step: 1,
            action: "Export a canonical set of standard views as one panel at a set DPI",
            reason: "missing (viewpoint-and-video-export): No standard-views panel or DPI setting",
        },
    ],
    knownBugs: [],
};
