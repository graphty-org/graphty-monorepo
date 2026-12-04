/**
 * W230 Forced-Labor Trace to Origin for a Detained Shipment (UFLPA Tracing Package): a compliance
 * analyst loads the documented flows from cotton farm to garment with the entity table, adds the
 * unknown ends, merges a supplier spelled two ways, joins ownership, paints everything upstream of
 * the detained garment G1, lists every route from farm F1 to G1, paints what lies near the listed
 * entity E1, lays the chain out and maps it, and notes the spinning invoice. Cross-script name
 * matching, typed pattern search, volume reconciliation and the tracing package export are missing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W230.
 * Fixtures: fixtures/trace-flows.csv (30 rows; 'Xinjiang Textile Co' is also written 'XINJIANG
 * TEXTILE CO.', and one row ends at the unknown UNKNOWN9), fixtures/trace-entities.csv (20
 * entities; the upper-case spelling has no row, so it is an unknown end until it is merged) and
 * fixtures/trace-ownership.csv (owner, owned; 3 rows). trace-ownership.csv is named for this trace
 * because ownership.csv belongs to another test. Three routes lead from F1 to G1, all through WV1
 * and GM1; two of their edges, GN2 to S1 and GM1 to G1, carry no doc_id, the two gaps. Every route
 * follows the arrows (direction "out"), the way the goods move. The Tree layout's root is F1. The
 * load is the base open itself, not a project fixture.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { applyLayout, fixturePath, loadTables } from "../prepare-data.mjs";
import {
    declareLocation,
    fixEveryIssue,
    joinSuggested,
    layerMembers,
    mapLayout,
    noteOn,
    relativeLayer,
    selectNodes,
} from "../prepare-analysis.mjs";

const ROUTES = ["F1 GN1 S1 WV1 GM1 G1", "F1 GN2 S1 WV1 GM1 G1", "F1 GN2 Xinjiang Textile Co WV1 GM1 G1"];

export default {
    id: "W230",
    name: "Forced-Labor Trace to Origin for a Detained Shipment (UFLPA Tracing Package)",
    data: "fixtures/trace-flows.csv (30 directed rows) with fixtures/trace-entities.csv (20 entities), fixtures/trace-ownership.csv",

    async prepare(p) {
        await loadTables(p, {
            edges: "trace-flows.csv",
            nodes: "trace-entities.csv",
            roles: { nodes: { key: "id" }, edges: { source: "from", target: "to", kind: "stage" } },
            directed: true,
        });
        // the upper-case spelling has no entity row either, so it is an unknown end too: merge it
        // first, so that leaving out the unknown ends drops only UNKNOWN9
        await p.session((s) =>
            s.data.mergeNodes(["XINJIANG TEXTILE CO.", "Xinjiang Textile Co"], { into: "Xinjiang Textile Co" }),
        );
        const unknown = await p.session((s) =>
            s.data
                .issues()
                .filter((i) => i.fixes.length > 0)
                .map((i) => ({ code: i.code, count: i.count, examples: i.params.examples })),
        );
        assert.deepEqual(unknown, [{ code: "unknown-end", count: 1, examples: ["UNKNOWN9"] }], "the one planted end");
        const fixed = await fixEveryIssue(p);
        assert.deepEqual(fixed, ["unknown-end: leave-out"]);
        await joinSuggested(p, "trace-ownership.csv", readFileSync(fixturePath("trace-ownership.csv"), "utf8"));
        await relativeLayer(p, "Upstream of the garment", [{ kind: "hops", of: { nodes: ["G1"] }, direction: "in" }]);
        await selectNodes(p, ["F1", "G1"]);
        await p.session(async (s) => {
            const every = s.runs.start(
                "all-paths",
                { source: "F1", target: "G1", maxLength: 6, direction: "out" },
                { style: { name: "Every route" } },
            );
            await every;
            const shortest = s.runs.start(
                "shortest-path",
                { source: "F1", target: "G1", direction: "all" },
                { style: { name: "Shortest path" } },
            );
            await shortest;
        });
        await relativeLayer(p, "Near Entity List", [{ kind: "hops", of: { nodes: ["E1"] }, max: 2 }]);
        await applyLayout(p, "hierarchical", { options: { start: "F1" } });
        await declareLocation(p);
        await mapLayout(p);
        await noteOn(p, "Doc 17: spinning invoice", "S1");
    },

    // every runnable part of this workflow is prepared; its own steps are pending
    async walk() {},

    checks: {
        "Every route lists the 3 routes from F1 to G1": async (g) => {
            const paths = await g.session((s) => {
                const run = [...s.runs.list()].reverse().find((r) => r.algorithm === "all-paths");
                return structuredClone(s.results.get(run.id).graph.paths ?? null);
            });
            const routes = (paths?.rows ?? paths ?? []).map((row) =>
                (row.nodes ?? row.path ?? row).map(String).join(" "),
            );
            assert.deepEqual(routes.sort(), ROUTES, JSON.stringify(paths));
        },
        "the Upstream of the garment layer holds every entity on the routes": async (g) => {
            const members = await layerMembers(g, "Upstream of the garment");
            const onRoutes = [...new Set(ROUTES.flatMap((r) => r.replace("Xinjiang Textile Co", "X").split(" ")))].map(
                (id) => (id === "X" ? "Xinjiang Textile Co" : id),
            );
            assert.deepEqual(
                onRoutes.filter((id) => !members.includes(id)),
                [],
            );
        },
        "the gaps are the route entities whose incoming route edge has no doc_id: S1 and G1": async (g) => {
            const gaps = await g.session((s) => {
                const run = [...s.runs.list()].reverse().find((r) => r.algorithm === "all-paths");
                const result = s.results.get(run.id);
                return s.data
                    .edges()
                    .filter((e) => result.edge(e.id)?.in === true && !e.doc_id)
                    .map((e) => String(e.target))
                    .sort();
            });
            assert.deepEqual(gaps, ["G1", "S1"]);
        },
        "the last layout applied, the map, is the current one": async (g) =>
            assert.equal(await g.session((s) => s.layout.id), "location-map"),
        "one note, on S1": async (g) => {
            const notes = await g.session((s) => s.notes.list().map((n) => ({ text: n.text, targets: n.targets })));
            assert.deepEqual(notes, [{ text: "Doc 17: spinning invoice", targets: [{ node: "S1" }] }]);
        },
        "no upper-case duplicate of the supplier remains": async (g) =>
            assert.ok(!(await g.session((s) => s.data.nodes().some((n) => String(n.id) === "XINJIANG TEXTILE CO.")))),
    },

    pending: [
        {
            step: 1,
            action: "Match names across scripts (Chinese, pinyin, English)",
            reason: "cross-script-name-matching is missing",
        },
        {
            step: 2,
            action: "Search for typed patterns (supplier in region X owned by a listed parent)",
            reason: "search-for-a-pattern is missing: only Every route exists",
        },
        {
            step: 3,
            action: "Reconcile input and output volumes per node",
            reason: "quantity-reconciliation is missing: no in/out volume balance",
        },
        {
            step: 4,
            action: "Export a numbered flowchart, facility map and exhibit index sharing one numbering",
            reason: "tracing-package-export is missing",
        },
    ],
    knownBugs: [],
};
