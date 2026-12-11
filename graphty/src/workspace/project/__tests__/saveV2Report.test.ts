/**
 * The version 2 save and open report's words for every code graphty-element reports, and the
 * dialogs' fallbacks for what a section or source leaves unsaid.
 */

import {
    createGraphSession,
    type ProjectFileSection,
    type ProjectProblem,
    type ProjectSourceChoice,
} from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";

import {
    aboutRows,
    columnNeedWords,
    needRows,
    refreshFailedWords,
    refusedWords,
    reportLines,
    sectionSummary,
    sourceDetail,
} from "../saveV2Words";

const NAMES = { session: null, sources: new Map([["src_1", "friends.csv"]]) };

describe("the version 2 report's words", () => {
    it("words every code a save or open reports", () => {
        const facts: ProjectProblem[] = [
            { code: "W_SOURCE_EMBEDDED", params: { source: "src_1", reason: "edited" } },
            { code: "W_SOURCE_EMBEDDED", params: { source: "src_2", reason: "a reason from a newer release" } },
            { code: "W_DATA_CHANGED", params: { section: "style" } },
            { code: "W_REFERENCE_UNBOUND", params: { section: "notes" } },
            { code: "W_RUN_NOT_RUN", params: { run: "PageRank" } },
            { code: "W_RUN_NOT_RUN", params: { id: "run_2" } },
            { code: "W_RUN_NOT_RUN", params: {} },
            { code: "W_RUN_PENDING", params: { id: "run_3" } },
            { code: "W_RUN_PENDING", params: {} },
            { code: "W_RESULTS_DIFFER", params: {} },
            { code: "W_RECIPE_NOT_APPLIED", params: {} },
            { code: "W_ROLES_DIFFER", params: { role: "the edge source" } },
            { code: "W_CLASH_RULE_TYPE", params: { column: "weight", rule: "number" } },
            { code: "W_MEMBER_LEFT_OUT", params: { section: "view" } },
            { code: "shader.unknown", params: { section: "a section from a newer release" } },
            { code: "W_SECTION_KEPT", params: { section: 7, reason: "graphs" } },
        ];
        assert.deepEqual(reportLines(facts, NAMES), [
            { item: "friends.csv", outcome: "Copied", reason: "Holds your edits" },
            { item: "A source", outcome: "Copied", reason: "Cannot be read again" },
            { item: "Style", outcome: "Loaded", reason: "Data changed since saved" },
            { item: "Notes", outcome: "Partly bound", reason: "Names nodes not in the data" },
            { item: "PageRank", outcome: "Not run", reason: "" },
            { item: "run_2", outcome: "Not run", reason: "" },
            { item: "A run", outcome: "Not run", reason: "" },
            { item: "run_3", outcome: "Left out", reason: "Still running" },
            { item: "A run", outcome: "Left out", reason: "Still running" },
            { item: "Results", outcome: "Differ from saved", reason: "" },
            { item: "Recipe", outcome: "Kept, not applied", reason: "" },
            { item: "Data", outcome: "Loaded", reason: "Sources disagree on the edge source" },
            { item: "weight", outcome: "First value kept", reason: "Not readable by number" },
            { item: "View", outcome: "Partly left out", reason: "Not in version 2 yet" },
            { item: "Project", outcome: "Not as saved", reason: "" },
            { item: "Project", outcome: "Kept as opened", reason: "Holds several graphs" },
        ]);
    });

    it("names a layer the save left out by its name in the session", async () => {
        const session = createGraphSession();
        const layer = await session.styles.add({
            name: "Hubs",
            target: "node",
            selector: { match: "everything" },
            set: { "node.size": 2 },
        });
        assert.deepEqual(
            reportLines([{ code: "W_ELEMENT_NAMING_LEFT_OUT", params: { section: "style", layer: layer.id } }], {
                session,
                sources: new Map(),
            }),
            [{ item: "Hubs (layer)", outcome: "Left out", reason: "Picks nodes by id" }],
        );
    });

    it("says why a refresh failed, with a fallback for a reason it has no words for", () => {
        assert.strictEqual(refreshFailedWords({ details: { reason: "too-large" } }), "Too large");
        assert.strictEqual(refreshFailedWords(null), "Could not be read");
    });
});

describe("the version 2 dialogs' fallbacks", () => {
    const source: ProjectSourceChoice = {
        id: "src_1",
        name: "steps",
        kind: "reader",
        storage: "embedded",
        referable: false,
        nodes: 0,
        edges: 0,
    };

    it("says a reader source by its operations and a file without a format by its counts", () => {
        assert.strictEqual(sourceDetail(source), "0 operations");
        assert.strictEqual(sourceDetail({ ...source, operations: 1 }), "1 operation");
        assert.strictEqual(sourceDetail({ ...source, kind: "file", nodes: 2, edges: 1 }), "2 nodes . 1 edge");
    });

    it("says why a source with no refusal stays a copy", () => {
        assert.strictEqual(refusedWords(source), "Always copied");
        assert.strictEqual(refusedWords({ ...source, kind: "url" }), "Cannot be read again");
    });

    it("says settings with playback, and the view's camera", () => {
        assert.strictEqual(
            sectionSummary({ section: "settings", counts: { settings: 2, playback: 1 } }),
            "2 settings . playback",
        );
        assert.strictEqual(
            sectionSummary({ section: "view", counts: { camera: 1, views: 2, sets: 1 } }),
            "Camera . 2 saved views . 1 set",
        );
    });

    it("says a modified date, and keeps text that is no date as given", () => {
        const facts: ProjectFileSection = {
            section: "notes",
            version: 2,
            counts: { notes: 1 },
            about: { modified: "not a date", from: "graphty.app" },
            needs: [],
        };
        assert.deepEqual(aboutRows(facts), [
            ["Modified", "not a date"],
            ["From", "graphty.app"],
            ["Adds", "1 note"],
        ]);
        const dated = aboutRows({ ...facts, about: { modified: "2026-11-12T12:00:00Z" } });
        assert.strictEqual(dated[0][0], "Modified");
        assert.include(dated[0][1], "2026");
    });

    it("shows a mapped column and a found run", () => {
        const facts: ProjectFileSection = {
            section: "style",
            version: 2,
            counts: {},
            about: {},
            needs: [
                { kind: "column", name: "amount", table: "edge", found: true },
                { kind: "column", name: "mcc", table: "node", found: false },
                { kind: "column", name: "free", found: true },
                { kind: "source", name: "edges", found: true },
                { kind: "result", name: "pagerank", found: true },
            ],
        };
        assert.deepEqual(needRows(facts, { edge: { amount: "value" }, node: { mcc: "code" } }), [
            { need: "amount", found: "value", state: "Mapped" },
            { need: "mcc", found: "code", state: "Missing" },
            { need: "free", found: "free", state: "Bound" },
            { need: "Source edges", found: "edges", state: "Bound" },
            { need: "Run pagerank", found: "", state: "Bound" },
        ]);
    });

    it("says what a column need's schema expects", () => {
        assert.strictEqual(columnNeedWords({ measurement: "quantitative", unit: "USD" }), "Number . USD");
        assert.strictEqual(columnNeedWords({ type: "boolean" }), "Yes or no");
        assert.strictEqual(columnNeedWords({ measurement: "a newer measurement", type: "string" }), "Text");
        assert.strictEqual(columnNeedWords(undefined), "");
    });
});
