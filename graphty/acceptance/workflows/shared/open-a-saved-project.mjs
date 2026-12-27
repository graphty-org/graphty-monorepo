/**
 * Open a saved project: a .graphty.json opened with "Open a file" (or reopened from Recent projects)
 * restores its data, style layers, runs, filter conditions, saved cameras and notes; a version 2 file
 * asks first (design/user-research/app-coverage/acceptance/common-functionality.md, "Open a saved
 * project").
 *
 * florentine-saved-state.graphty.json (built by fixtures/build-florentine-saved-state.mjs) holds the
 * Florentine families with a Degree run, a "Medici circle" layer on 4 families, a "Degree 2 or more"
 * filter, an "Overview" camera (after the five starting camera views) and one note; florentine-degree-results.graphty.json (built by
 * fixtures/build-florentine-degree-results.mjs) is a version 2 file with the Degree run's results.
 */
import assert from "node:assert/strict";

import { opened, openFile } from "../steps.mjs";

/**
 * Runs in the page: what a saved project restores, as names and counts.
 * @param s the session
 * @returns the restored state
 */
function restored(s) {
    return {
        // the whole graph: with the "Degree 2 or more" filter on, the working graph is what is shown
        nodes: s.data.nodes({ scope: "graph" }).length,
        edges: s.data.edges({ scope: "graph" }).length,
        mediciCircle: s.styles.list().some((l) => l.name === "Medici circle"),
        runs: s.runs.list().map((r) => r.algorithm),
        conditions: s.visibility.conditions.map((c) => c.name),
        views: [...s.views.keys()],
        notes: s.notes.list().map((n) => n.text),
    };
}

const SAVED = {
    nodes: 15,
    edges: 20,
    mediciCircle: true,
    runs: ["degree"],
    conditions: ["Degree 2 or more"],
    // the five starting camera views every project is written with, then the saved "Overview"
    views: ["Top", "Bottom", "Front", "Side", "Isometric", "Overview"],
    notes: ["The Medici broker every marriage"],
};

const checks = {
    "the project's data, layer, run, filter, camera and note are back": async (g) =>
        assert.deepEqual(await g.session(restored), SAVED),
    "the Medici circle layer is listed in Style layers": async (g) =>
        assert.equal(await g.page.getByRole("treeitem", { name: /^Medici circle,/ }).count(), 1),
};

export default {
    id: "open-a-saved-project",
    name: "Open a saved project",
    cases: [
        {
            name: "a project file, version 1",
            async walk(u) {
                await u.step("Open a file, then florentine-saved-state.graphty.json", () =>
                    openFile(u, "florentine-saved-state.graphty.json"),
                );
            },
            checks,
        },
        {
            name: "a project file, version 2, asks before it opens",
            async walk(u) {
                await u.step("Open a file, then florentine-degree-results.graphty.json", () =>
                    u.upload(
                        u.page.getByRole("button", { name: /^Open a file/ }),
                        "florentine-degree-results.graphty.json",
                    ),
                );
                await u.step("answer Open in the question the version 2 file asks", async () => {
                    await u.page.getByRole("dialog").getByRole("button", { name: /^Open/ }).click();
                    await opened(u);
                });
            },
            checks: {
                "the Florentine families are back, 15 nodes and 20 edges": async (g) =>
                    assert.deepEqual(await g.session((s) => [s.data.nodes().length, s.data.edges().length]), [15, 20]),
                "the Degree run's stored results are back": async (g) =>
                    assert.deepEqual(await g.session((s) => s.runs.list().map((r) => [r.algorithm, r.status])), [
                        ["degree", "succeeded"],
                    ]),
            },
        },
        {
            name: "a Recent projects entry",
            async walk(u) {
                await u.step("Open a file, then florentine-saved-state.graphty.json", () =>
                    openFile(u, "florentine-saved-state.graphty.json"),
                );
                await u.step(
                    "Main menu, Save, then Save under its own name: the project is kept in this browser",
                    async () => {
                        await u.click(u.button("Main menu"));
                        await u.page.getByRole("menuitem", { name: "Save", exact: true }).click();
                        // a project never saved asks for its name first
                        const dialog = u.page.getByRole("dialog", { name: "Save Florentine families as" });
                        await u.click(dialog.getByRole("button", { name: "Save", exact: true }));
                        await dialog.waitFor({ state: "hidden" });
                        await u.page
                            .getByRole("status")
                            .filter({ hasText: /^Saved Florentine families in this browser\./ })
                            .waitFor();
                    },
                );
                await u.step("Main menu, Back to start", async () => {
                    await u.click(u.button("Main menu"));
                    await u.page.getByRole("menuitem", { name: "Back to start" }).click();
                });
                await u.step("Recent projects, then the project's entry", async () => {
                    await u.click(
                        u.page
                            .getByRole("grid", { name: "Recent projects" })
                            .getByRole("gridcell", { name: /^Florentine families/ }),
                    );
                    await opened(u);
                });
            },
            checks,
        },
    ],
};
