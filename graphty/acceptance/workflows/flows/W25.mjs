/**
 * W25 Reproducible Session and Network Publication: a seeded Louvain run, a filter card, a note and
 * a camera view saved as a project and opened again, everything still there. The prepare builds the
 * session on the Florentine families sample, saves it with this build (session.project.save,
 * version 1) and opens the saved text again (session.project.open), so a save or an open broken in
 * this build fails here. A test's prepare makes one UI open, so the reopen goes through the
 * element's own "Open..." verb; the "Open a file" upload of a saved project is proven in the shared
 * step open-a-saved-project. The walk is empty; uploading with a title, license and DOI is pending.
 * The legend is app state a project does not save, so the test does not walk it.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W25.
 */
import assert from "node:assert/strict";

export default {
    id: "W25",
    name: "Reproducible Session and Network Publication",
    data: "Sample 'Florentine families' (15 nodes, 20 edges)",

    async prepare(p) {
        await p.openSample("Florentine families");
        await p.session(async (s) => {
            // run-an-algorithm: Louvain with seed 1, styled as the app's Analyze Run styles it
            await s.runs.start(
                "louvain",
                {},
                {
                    seed: 1,
                    style: {
                        name: "Louvain",
                        groups: "layers",
                        groupName: ({ rank, taken }) => {
                            let n = rank;
                            while (taken.includes(`Group ${n}`)) n += 1;
                            return `Group ${n}`;
                        },
                        groupPalettes: s.catalog
                            .palettes()
                            .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                            .map((palette) => palette.id),
                    },
                },
            );
            // add-a-filter-card, add-a-note, save-and-open-a-camera-view
            await s.visibility.addCondition({
                effect: "exclude",
                rule: { kind: "text", reads: "data.name", mode: "exact", text: "Pazzi" },
                name: "Without Pazzi",
            });
            s.notes.add({ text: "The Medici sit between the groups", targets: [{ graph: true }] });
            await s.views.save([{ name: "Overview" }]);
            // save-and-reopen-a-project: the saved text, opened again in place of the session
            const saved = await s.project.save({ format: 1 });
            await s.project.open(saved.text, { fileName: "florentine-session.graphty.json", discard: true });
        });
        // the reopened session, before the checks read it in detail
        const facts = await p.session((s) => ({
            // the whole graph: with the Without Pazzi card on, data.nodes() alone gives the 14 shown
            nodes: s.data.nodes({ scope: "graph" }).length,
            // the app's five starting cameras (Workspace.tsx) are saved views too, beside the test's own
            views: [...s.views.keys()].sort(),
            cards: s.visibility.conditions.map((c) => c.name),
        }));
        assert.deepEqual(facts, {
            nodes: 15,
            views: ["Bottom", "Front", "Isometric", "Overview", "Side", "Top"],
            cards: ["Without Pazzi"],
        });
    },

    // the save and the reopen are the prepared state; nothing else is walked
    async walk() {},

    checks: {
        "the graph has the 15 families, and the 'Without Pazzi' card is on with 14 shown": async (g) => {
            const facts = await g.session((s) => ({
                nodes: s.data.statistics({ scope: "all" }).nodeCount,
                on: s.visibility.conditions.find((c) => c.name === "Without Pazzi")?.on,
                shown: s.data.nodes({ scope: "visible" }).map((n) => n.name),
            }));
            assert.equal(facts.nodes, 15);
            assert.equal(facts.on, true);
            assert.equal(facts.shown.length, 14);
            assert.ok(!facts.shown.includes("Pazzi"));
        },
        "the Louvain run is back (rerun on open) with seed 1 as its run seed": async (g) => {
            const run = await g.session((s) => {
                const louvain = s.runs.list().find((r) => r.algorithm === "louvain");
                return louvain && { status: louvain.status, seed: louvain.record.seed };
            });
            assert.deepEqual(run, { status: "succeeded", seed: 1 });
        },
        "the graph note and the 'Overview' camera view are back": async (g) => {
            const facts = await g.session((s) => ({
                note: s.notes
                    .list()
                    .some((n) => n.text === "The Medici sit between the groups" && n.targets.some((t) => t.graph)),
                view: s.views.has("Overview"),
            }));
            assert.deepEqual(facts, { note: true, view: true });
        },
        "every node carries its Louvain group (what the CSV and GraphML exports would write)": async (g) => {
            const missing = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const result = s.results.get(run.id);
                return s.data.nodes().filter((n) => result.node(n.id)?.group === undefined).length;
            });
            assert.equal(missing, 0);
        },
    },

    pending: [
        {
            step: 13,
            action: "Upload with title, license and DOI",
            reason: "capability data-export is missing in the app: no publishing or sharing service",
        },
    ],
    knownBugs: [],
};
