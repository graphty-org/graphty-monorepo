/**
 * W406 Hand-Built Conceptual Network in a QDA Package: three codes, two quotations and a memo with
 * five typed links, standing in for a network drawn by hand. Prepared: links colored and patterned
 * by relation, a note on the Trust -> Risk link, Safety selected and the Tree laid out from it, the
 * memo M1 placed and pinned, and a saved camera "Concept map". The walk reviews the links of one
 * relation with a new filter card and reads the legend. Creating the network and drawing nodes and
 * links by hand (with a relation picker) are missing in the app.
 *
 * Against the plan: the deliverable check reopens the saved project through "Open a file"; that
 * upload is the shared step save-and-reopen-a-project's own test, so this test opens the saved
 * project through the session (session.project.open) and reads the note, the pin and the camera.
 *
 * Data: fixtures/qda-concepts.graphml (made by fixtures/make-research-network-files.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W406.
 */
import assert from "node:assert/strict";

import { legendNames, showLegend } from "../prepare-analysis.mjs";
import { bindStyle, look } from "../prepare-data.mjs";
import { filterDone, filterStep, newFilter } from "../steps.mjs";

const RELATIONS = ["is evidence for", "contradicts", "is part of", "explains"];
const NOTE = "Trust and risk pull against each other in every interview";

export default {
    id: "W406",
    name: "Hand-Built Conceptual Network in a QDA Package",
    data: "fixtures/qda-concepts.graphml (6 nodes: 3 codes, 2 quotations, 1 memo; 5 typed links)",

    async prepare(p) {
        await p.openFile("qda-concepts.graphml");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [6, 5]);
        await bindStyle(p, "edge.color", "relation");
        await bindStyle(p, "edge.style", "relation");
        await p.session(async (s, text) => {
            const link = s.data.edges().find((e) => String(e.source) === "Trust" && String(e.target) === "Risk");
            await s.notes.add({ text, tags: ["link"], targets: [{ edge: link.id }] });
            // find-a-node, then apply-a-layout: the Tree starts from the selected node, as the
            // Layout form passes it (graphty/src/workspace/layout/methods.ts)
            await s.selection.apply({ nodes: ["Safety"] }, "replace", { cause: "user" });
            const tree = s.catalog.layouts().find((l) => l.id === "hierarchical");
            const start = tree.options.find((o) => o.type === "node-id" && !o.advanced && !o.internal).name;
            await s.layout.set("hierarchical", { options: { [start]: "Safety" } });
            await s.layout.settle();
            // pin-a-node: the memo placed by hand, then pinned
            await s.positions.set([{ id: "M1", x: 30, y: 30, z: 0 }]);
            await s.positions.pin(["M1"]);
            await s.views.save([{ name: "Concept map" }]);
        }, NOTE);
    },

    async walk(u) {
        await u.step("4. Review the links of one relation", async () => {
            await newFilter(u, "edges", "All");
            await filterStep(u, "relation", "Keep");
            // graphty-element lists relation (4 values over 5 links, nearly one per link) as a text
            // column, so the card matches text rather than offering a checklist: "Is exactly" the one
            // relation, typed
            await u.click(u.page.getByRole("combobox", { name: "relation: how to match", exact: true }).last());
            await u.click(u.page.getByRole("option", { name: "Is exactly", exact: true }));
            await u.click(u.page.getByRole("combobox", { name: "relation: text to match", exact: true }).last());
            await u.type("is evidence for");
            await filterDone(u);
        });
        await u.step("5. Read the Legend card for the deliverable", () => showLegend(u));
    },

    checks: {
        "the shown links are exactly Q1 -> Trust and Q2 -> Risk": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .edges()
                        .filter((e) => s.visibility.edges.has(e.id))
                        .map((e) => `${e.source}->${e.target}`)
                        .sort(),
                ),
                ["Q1->Trust", "Q2->Risk"],
            ),
        "the relation card is one of the filter cards": async (g) => {
            const cards = await g.session((s) => s.visibility.conditions.map((c) => JSON.stringify(c.rule)));
            assert.ok(
                cards.some((c) => c.includes("is evidence for")),
                JSON.stringify(cards),
            );
        },
        // the legend lists only what is drawn: with the card keeping one relation, the color and the
        // line rows name that relation and none of the three it hides
        "the Legend card names the shown relation by color and line": async (g) => {
            await legendNames(g, ["Edge color: relation", "Edge line: relation", "is evidence for"]);
            const text = await g.page.getByRole("region", { name: "Legend" }).innerText();
            for (const hidden of RELATIONS.slice(1)) assert.ok(!text.includes(hidden), `${hidden}: ${text}`);
        },
        "links are colored and patterned per relation": async (g) => {
            // every link, the ones the relation card hides too: without { scope: "graph" } only the 2
            // shown ones are read
            const edges = await g.session((s) => s.data.edges({ scope: "graph" }));
            const colors = await look(g, "edge", "edge.color", "graph");
            const styles = await look(g, "edge", "edge.style", "graph");
            const per = (drawn) => {
                const by = {};
                for (const e of edges) {
                    by[e.relation] ??= new Set();
                    by[e.relation].add(JSON.stringify(drawn[e.id]));
                }
                return by;
            };
            for (const [what, drawn] of [
                ["color", colors],
                ["pattern", styles],
            ]) {
                const by = per(drawn);
                assert.deepEqual(Object.keys(by).sort(), [...RELATIONS].sort());
                for (const set of Object.values(by)) assert.equal(set.size, 1, `${what}: ${JSON.stringify(by)}`);
            }
            assert.equal(new Set(edges.map((e) => colors[e.id])).size, 4, JSON.stringify(colors));
            assert.ok(new Set(edges.map((e) => styles[e.id])).size > 1, JSON.stringify(styles));
        },
        "the note is on the Trust -> Risk link": async (g) => {
            const facts = await g.session((s) => {
                // the relation card hides Trust -> Risk, so it is found in the whole graph
                const link = s.data
                    .edges({ scope: "graph" })
                    .find((e) => String(e.source) === "Trust" && String(e.target) === "Risk");
                // a note keeps an edge target by its ends ({ source, target, id }), not by the edge id
                // the element gave it, so the notes on the link are asked for by that id
                const on = new Set(s.notes.list({ target: { edge: link.id } }).map((n) => n.id));
                return s.notes.list().map((n) => ({ text: n.text, on: on.has(n.id) }));
            });
            assert.deepEqual(facts, [{ text: NOTE, on: true }]);
        },
        "M1 is pinned and the camera Concept map is saved": async (g) =>
            assert.deepEqual(await g.session((s) => [s.positions.pinned.has("M1"), s.views.has("Concept map")]), [
                true,
                true,
            ]),
        // the last check: it opens the saved project again in place of the live one
        "the saved project, opened again, has the note, the pin and the camera": async (g) => {
            const facts = await g.session(async (s) => {
                const saved = await s.project.save({ format: 1 });
                const savedPins = JSON.parse(saved.text).positions?.pinned ?? [];
                await s.project.open(saved.text);
                // the reopened note keeps its link by its ends ({ source, target } plus a file id or
                // its place among that pair's edges); notes.status says whether that link is in the
                // reopened graph ("present", or "filtered" while the relation card hides it) or
                // "missing". The inspector lists the notes on a selected link by asking for them by
                // the link's edge id (graphty/src/workspace/notes/words.ts, notesAbout), so that
                // lookup must find the note too.
                const status = (n) => s.notes.status(n.id).targets;
                const link = s.data
                    .edges({ scope: "graph" })
                    .find((e) => String(e.source) === "Trust" && String(e.target) === "Risk");
                const on = new Set(
                    link === undefined ? [] : s.notes.list({ target: { edge: link.id } }).map((n) => n.id),
                );
                return {
                    savedPins: savedPins.map(String),
                    pinned: [...s.positions.pinned].map(String),
                    notes: s.notes.list().map((n) => ({
                        text: n.text,
                        links: n.targets.flatMap((t, i) =>
                            "edge" in t
                                ? [{ ends: `${t.edge.source}->${t.edge.target}`, state: status(n)[i].state }]
                                : [],
                        ),
                        on: on.has(n.id),
                    })),
                    view: s.views.has("Concept map"),
                };
            });
            const state = facts.notes[0]?.links[0]?.state;
            assert.ok(state === "present" || state === "filtered", JSON.stringify(facts.notes));
            assert.deepEqual(facts, {
                savedPins: ["M1"],
                pinned: ["M1"],
                notes: [{ text: NOTE, links: [{ ends: "Trust->Risk", state }], on: true }],
                view: true,
            });
        },
    },

    pending: [
        {
            step: 1,
            action: "Create an empty network",
            reason: "draw-a-graph-by-hand (pending: missing): Only the Assistant or Paste add nodes and edges; no canvas authoring. 'New project' itself exists.",
        },
        {
            step: 2,
            action: "Add code, quotation and memo nodes by hand",
            reason: "draw-a-graph-by-hand (pending: missing): Only the Assistant or Paste add nodes and edges; no canvas authoring. 'New project' itself exists.",
        },
        {
            step: 3,
            action: "Link two nodes by dragging and pick a relation (is part of, contradicts)",
            reason: "missing (relation-type-vocabulary): No direct canvas authoring of edges; edges come from data or the Assistant",
        },
    ],
    // after the project is opened again, notes.list({ target: { edge } }) with the link's edge id
    // misses the note the link still carries, so the inspector shows no note on the selected link
    knownBugs: [
        {
            check: "the saved project, opened again, has the note, the pin and the camera",
            bug: 11727,
        },
    ],
};
