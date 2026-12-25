/**
 * W366 Internal Investigation: Content First, Then People: the person of interest (Hugo Martin,
 * p08) found and selected, the canvas filtered to his neighborhood ("POI neighborhood", the saved
 * filter of step 6) and a note tagged poi on him, with each message's sent date as the edges'
 * time. The walk opens the Timeline (T) and types a one-day window on 2025-03-14, a day with no
 * messages: the graph shows no edges while the people stay listed, the deliverable's "empty dates
 * visible". A time window never narrows what the filters show (scope "visible"): the Timeline Hidden
 * layer, which selects the state outsideWindow, hides what lies outside it, and with time only on
 * edges the people follow their edges, so they are hidden too. The plan's To 2025-03-15 is typed
 * as 2025-03-14 here: the readout's To is the last day inside the window (the
 * move-the-timeline-window shared test reads To 2024-04-30 as a window up to 2024-05-01), so 2025-03-14 is the one-day window the step asks for.
 *
 * Data: the studio's people.csv and fixtures/messages-dated.csv (the studio's messages.csv with a
 * sent date in March 2025, none on the 14th); p11 -> p13 is left out.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W366.
 */
import assert from "node:assert/strict";

import { oneNoteOn } from "../prepare-data.mjs";
import { keyboardToDrawing, place } from "../steps.mjs";
import { loadWithRoles, shown } from "../fixtures/process-map-state.mjs";

export default {
    id: "W366",
    name: "Internal Investigation: Content First, Then People",
    data: "design/ui/studio/tool/files/people.csv (Key id) and fixtures/messages-dated.csv (From from, To to, Time sent), directed, unmatched ends left out",

    async prepare(p) {
        await p.openFile("messages-dated.csv");
        await loadWithRoles(p, {
            nodes: "people.csv",
            edges: "messages-dated.csv",
            node: { key: "id", label: "name" },
            edge: { source: "from", target: "to", weight: "emails" },
            directed: true,
            unmatched: "leave-out",
        });
        await p.session(async (s) => {
            // declare-a-field-role, Time on edges: sent, read as dates
            await s.time.setField({ edges: { start: "data.sent" } }, { asDates: true });
            // find-a-node: Hugo Martin, selected
            const hugo = s.data.nodes().find((n) => n.name === "Hugo Martin").id;
            await s.selection.apply({ nodes: [hugo] }, "replace", { cause: "user" });
            // filter-to-a-neighborhood: one hop, named
            await s.visibility.addCondition({
                effect: "keep",
                name: "POI neighborhood",
                rule: { kind: "neighborhood", seeds: [hugo], depth: 1 },
            });
            // add-a-note
            await s.notes.add({ text: "Person of interest", tags: ["poi"], targets: [{ node: hugo }] });
        });
    },

    async walk(u) {
        await u.step("3. Drill time from the month to one day and see an empty day", async () => {
            const dock = u.page.getByRole("region", { name: "Timeline" });
            if (!(await dock.isVisible())) {
                // T stays in a field it is pressed in: the keyboard goes to the drawing first, and
                // only once the Find box has let go of it
                await place(u, "Graph");
                await keyboardToDrawing(u);
                await u.key("t");
                await dock.waitFor();
            }
            await u.page.getByRole("button", { name: /^Time window / }).click();
            for (const label of ["From", "To"]) {
                await u.page.getByRole("textbox", { name: label, exact: true }).click();
                await u.key("ControlOrMeta+a");
                await u.type("2025-03-14");
            }
            await u.click("Set");
        });
    },

    checks: {
        "the window is the one day 2025-03-14": async (g) => {
            const r = await g.session((s) => ({
                current: s.time.current && [Number(s.time.current.from), Number(s.time.current.to)],
                expected: [s.time.parse("2025-03-14"), s.time.parse("2025-03-15")],
            }));
            assert.deepEqual(r.current, r.expected);
        },
        "no edge is drawn on the empty day": async (g) => {
            // the neighborhood's 4 edges, each hidden by the layer for what lies outside the window
            const r = await g.session((s) =>
                s.data.edges({ scope: "visible" }).map((e) => s.styles.explain({ edge: e.id }).merged["edge.visible"]),
            );
            assert.deepEqual(r, [false, false, false, false]);
        },
        "Hugo Martin and his neighbors stay listed": async (g) =>
            assert.deepEqual(await shown(g), ["p01", "p06", "p07", "p08"]),
        "Hugo Martin's neighbors are the people he wrote to or heard from": async (g) => {
            // the whole graph: the empty day shows no edge, so the shown edges name no neighbor
            const near = await g.session((s) =>
                s.data
                    .edges({ scope: "graph" })
                    .filter((e) => e.source === "p08" || e.target === "p08")
                    .map((e) => String(e.source === "p08" ? e.target : e.source))
                    .sort(),
            );
            assert.deepEqual(near, ["p01", "p06", "p07"]);
        },
        "the poi note is on Hugo Martin": async (g) => oneNoteOn(g, "p08", ["poi"], "Person of interest"),
    },

    pending: [],
    knownBugs: [],
};
