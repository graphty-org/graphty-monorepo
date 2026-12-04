/**
 * W202 Narrated Presentation and Public Embed: a presenter turns a saved project into a two-stop
 * tour (the whole map, then Valjean's circle with the path from Javert to Cosette) with a speaker
 * note, and shows its legend. The tour, the cameras, the circle filter, the path and the note are
 * prepared through graphty-element; the walk shows the legend. Saving a filter with each step, text
 * panels, publishing and vector posters are missing in the app.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W202.
 */
import assert from "node:assert/strict";

import { legendNames } from "../prepare-analysis.mjs";
import { toggleLegend } from "../steps.mjs";

const VIEWS = ["Step 1 - whole map", "Step 2 - Valjean"];

export default {
    id: "W202",
    name: "Narrated Presentation and Public Embed",
    data: "Project design/ui/studio/tool/files/lesmis-poster.graphty.json (Les Miserables, 77 nodes, 254 edges, a 'Poster' layer)",

    async prepare(p) {
        await p.openProject("lesmis-poster.graphty.json");
        // the project is what the plan says, before anything is added to it; its Poster row is an edge
        // layer (every edge) and a node layer (the three names with "Mlle"), counted by the node one
        const facts = await p.session((s) => {
            const poster = s.styles.list().find((l) => l.name === "Poster" && l.target === "node");
            return {
                nodes: s.data.nodes().length,
                edges: s.data.edges().length,
                poster: poster ? s.styles.counts(poster.id, { scope: "graph" }).matched : null,
                // the app writes its five starting cameras into every project; the project has none of its own
                views: [...s.views.keys()].sort(),
                notes: s.notes.list().length,
            };
        });
        assert.deepEqual(
            facts,
            { nodes: 77, edges: 254, poster: 3, views: ["Bottom", "Front", "Isometric", "Side", "Top"], notes: 0 },
            "the project fixture",
        );
        // save-and-open-a-camera-view: the opening camera; add-a-filter-card: Valjean and his
        // neighbors; find-a-path: Javert to Cosette; a second camera close on Valjean; the tour; the note
        await p.element(async (element, views) => {
            const s = element.session;
            await s.views.save([{ name: views[0] }]);
            await s.visibility.addCondition({
                name: "Valjean's circle",
                effect: "keep",
                rule: { kind: "neighborhood", seeds: ["Valjean"], depth: 1 },
            });
            await s.runs.start(
                "shortest-path",
                { source: "Javert", target: "Cosette", direction: "all" },
                { style: { name: "Shortest path" } },
            );
            const camera = element.getCameraState();
            const v = s.positions.get("Valjean");
            await s.views.save([
                {
                    name: views[1],
                    camera: {
                        ...camera,
                        target: { x: v.x, y: v.y, z: v.z },
                        position: { x: v.x, y: v.y, z: v.z - 40 },
                        cameraDistance: 40,
                    },
                },
            ]);
            await s.tours.save([{ name: "Talk", tour: { stops: views.map((view) => ({ view })) } }]);
            s.notes.add({ text: "The hub of the story", tags: ["talk"], targets: [{ node: "Valjean" }] });
        }, VIEWS);
    },

    async walk(u) {
        await u.step("12. Show the legend", async () => {
            await toggleLegend(u);
        });
    },

    checks: {
        "the Legend region is shown, with the Poster layer and the shortest path": async (g) =>
            legendNames(g, ["Poster", "Shortest path"]),
        "the tour Talk has its two stops, in order": async (g) =>
            assert.deepEqual(await g.session((s) => s.tours.get("Talk")?.stops.map((stop) => stop.view)), VIEWS),
        "both cameras are saved, and opening each restores it": async (g) => {
            for (const name of VIEWS) {
                const { now, saved } = await g.element(async (element, view) => {
                    await element.session.views.open(view, { animate: false });
                    return { now: element.getCameraState(), saved: element.session.views.get(view)?.camera };
                }, name);
                assert.ok(saved, `the view ${name} is saved`);
                for (const part of ["position", "target"])
                    for (const axis of ["x", "y", "z"])
                        assert.ok(
                            Math.abs(now[part][axis] - saved[part][axis]) < 0.01,
                            `${name}: camera ${part}.${axis} ${now[part][axis]} is ${saved[part][axis]}`,
                        );
            }
        },
        "the speaker note is on Valjean": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.notes.list().map((n) => ({ text: n.text, tags: n.tags, node: n.targets[0]?.node })),
                ),
                [{ text: "The hub of the story", tags: ["talk"], node: "Valjean" }],
            ),
        "the path from Javert to Cosette was found inside Valjean's circle": async (g) => {
            const path = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                return { status: run?.status, shown: s.data.statistics({ scope: "visible" }).nodeCount };
            });
            assert.equal(path.status, "succeeded");
            assert.ok(path.shown < 77, `the circle filter shows part of the graph (${path.shown})`);
        },
        "the Poster layer still colors its 3 characters": async (g) =>
            assert.equal(
                await g.session((s) => {
                    const poster = s.styles.list().find((l) => l.name === "Poster" && l.target === "node");
                    return s.styles.counts(poster.id, { scope: "graph" }).matched;
                }),
                3,
            ),
    },

    pending: [
        {
            step: 3,
            action: "Save a focus or filter with each step",
            reason: "missing capability: a tour stop keeps a camera only, not a filter",
        },
        {
            step: 7,
            action: "Add a Markdown text panel to each step",
            reason: "missing capability: no text panel on a tour stop",
        },
        {
            step: 13,
            action: "Publish a private, password or public link, or an embed that autoplays",
            reason: "missing capability: no publishing, share link or embed",
        },
        {
            step: 15,
            action: "Export a poster-sized PDF or SVG with legend",
            reason: "missing capability: the vector poster is graphty-element only, the app offers no vector export",
        },
    ],
    knownBugs: [],
};
