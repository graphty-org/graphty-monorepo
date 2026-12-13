/**
 * W343 Simplify a Spaghetti Process Map Without Misleading Numbers: only the named filters run.
 * The directly-follows graph fixtures/process-dfg.csv is opened as a CSV with three filter cards:
 * "Web" (edges of the web segment, on), "Mobile" (the mobile segment, off) and "No spider" (takes
 * out every activity with 9 or more links: Check credit, linked to 9 of the other 11). The prepare
 * ends by reading the Web view; the walk switches Web off and Mobile on with the cards' Use boxes,
 * as the deliverable's comparison asks. The detail sliders, variants, endpoint filter and the
 * re-derived counts after hiding an activity need an event log: hiding an activity in a plain
 * graph drops its edges instead of re-deriving a -> c from the log.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W343.
 */
import assert from "node:assert/strict";

import { place, useFilter } from "../steps.mjs";
import { card, rowsOf, waitsForEventLog } from "../fixtures/process-map-state.mjs";

const ROWS = rowsOf("process-dfg.csv");
/**
 * The rows of one segment that do not touch Check credit.
 * @param name the segment
 * @returns each as "from>to", sorted
 */
const segment = (name) =>
    ROWS.filter((r) => r.segment === name && r.from !== "Check credit" && r.to !== "Check credit")
        .map((r) => `${r.from}>${r.to}`)
        .sort();
/**
 * Runs in the page: the shown edges.
 * @param s the session
 * @returns each as "from>to", sorted
 */
const shownEdges = (s) =>
    s.data
        .edges({ scope: "visible" })
        .map((e) => `${e.source}>${e.target}`)
        .sort();

export default {
    id: "W343",
    name: "Simplify a Spaghetti Process Map Without Misleading Numbers",
    data: "fixtures/process-dfg.csv (12 activities, 22 directly-follows edges, segment web | mobile), opened as a CSV",

    async prepare(p) {
        await p.openFile("process-dfg.csv");
        const segmentRule = (value) => ({ kind: "categories", attribute: "data.segment", values: [value] });
        await card(p, "Web", "edges", [{ op: "keep", rule: segmentRule("web") }]);
        await card(p, "Mobile", "edges", [{ op: "keep", rule: segmentRule("mobile") }], false);
        await card(p, "No spider", "nodes", [{ op: "except", rule: { kind: "degree", min: 9 } }]);
        const view = await p.session((s) => ({
            hidden: s.data
                .nodes({ scope: "graph" })
                .filter((n) => !s.visibility.nodes.has(n.id))
                .map((n) => String(n.id)),
        }));
        assert.deepEqual(view.hidden, ["Check credit"], "No spider hides only Check credit");
        assert.deepEqual(
            await p.session(shownEdges),
            segment("web"),
            "Web and No spider show the web rows without Check credit's edges",
        );
    },

    async walk(u) {
        await u.step("deliverable: switch Web off and Mobile on", async () => {
            await place(u, "Data");
            await useFilter(u, "Web", false);
            await useFilter(u, "Mobile", true);
        });
    },

    checks: {
        "the shown edges are the mobile rows without Check credit's edges": async (g) =>
            assert.deepEqual(await g.session(shownEdges), segment("mobile")),
        "the summary counts what is shown": async (g) => {
            const r = await g.session((s) => ({
                summary: s.visibility.summary,
                edges: s.data.edges({ scope: "visible" }).length,
            }));
            assert.equal(r.summary.visibleEdges, r.edges);
            assert.equal(r.summary.totalEdges, 22);
        },
    },

    pending: [
        waitsForEventLog(1, "Lower paths then activities sliders", "set-process-detail"),
        waitsForEventLog(2, "Keep main variants", "list-process-variants"),
        waitsForEventLog(3, "Remove incomplete cases (endpoints filter)", "filter-cases-by-rule"),
        waitsForEventLog(6, "Re-derive edge counts and durations after hiding an activity", "derive-a-process-map"),
    ],
    knownBugs: [],
};
