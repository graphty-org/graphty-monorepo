/**
 * The assistant's words for what a step asked for, what it did and why it failed, for the argument kinds,
 * effect codes and outcome codes graphty-element sends that words.test.ts does not reach (issue #6673).
 * No session: each line is what the panel says before the graph can name a column or a layer.
 */
import type { AiCallInput, AiEffect } from "@graphty/graphty-element/catalog";
import { assert, describe, it } from "vitest";

import { approvalWords, askedRows, effectSentence, resultRows, stepLine, voiceWords } from "../words";

/**
 * One argument of a kind.
 * @param kind - its kind.
 * @param value - its value.
 * @param rule - its rule's parts, for a rule or a result.
 * @returns the argument.
 */
const input = (kind: AiCallInput["kind"], value: unknown, rule?: AiCallInput["rule"]): AiCallInput => ({
    name: kind,
    plainName: kind,
    kind,
    value,
    ...(rule === undefined ? {} : { rule }),
});

/**
 * What one argument reads as in the Asked for rows, or undefined when it has no row.
 * @param arg - the argument.
 * @returns its value in words.
 */
const asked = (arg: AiCallInput): string | undefined => askedRows(null, { tool: "style", inputs: [arg] })[0]?.value;

/**
 * One effect's sentence.
 * @param effect - the effect.
 * @returns the sentence.
 */
const said = (effect: AiEffect): string => effectSentence(null, effect);

describe("askedRows, kind by kind", () => {
    it("words a rule's empty values, yes-or-no values, any-of joins and excluded values", () => {
        assert.strictEqual(
            asked(input("rule", "", { join: "all", terms: [{ column: "data.city", op: "==", values: [null] }] })),
            "city has no value",
        );
        assert.strictEqual(
            asked(input("rule", "", { join: "all", terms: [{ column: "city", op: "!=", values: [null] }] })),
            "city has a value",
        );
        assert.strictEqual(
            asked(
                input("rule", "", {
                    join: "any",
                    terms: [
                        { column: "active", op: "==", values: [true] },
                        { column: "name", op: "!=", values: ["Ann", "Bo"] },
                        { column: "weight", op: "<", values: [2.5] },
                    ],
                }),
            ),
            "active yes or name not Ann nor Bo or weight below 2.5",
        );
    });

    it("quotes a rule it has no parts for, and leaves out an empty one", () => {
        assert.strictEqual(asked(input("rule", "degree >= `3`")), "degree >= 3");
        assert.isUndefined(asked(input("rule", "")));
        assert.isUndefined(asked(input("rule", 7)));
        assert.isUndefined(asked(input("result", { run: "r1" })));
        assert.strictEqual(
            asked(input("result", {}, { join: "all", terms: [{ column: "score", op: ">", values: [1] }] })),
            "score above 1",
        );
    });

    it("leaves out ids, columns, layers, runs, numbers, yes-or-no, choices and text of the wrong shape", () => {
        for (const kind of ["ids", "column", "layer", "run", "number", "yes-no", "choice", "text"] as const) {
            assert.isUndefined(asked(input(kind, { wrong: "shape" })), kind);
        }
        // With no session there is no layer to name: an id is never shown.
        assert.isUndefined(asked(input("layer", "layer_1")));
    });

    it("names columns, runs, catalog entries and plain values", () => {
        assert.strictEqual(asked(input("column", "data.weight")), "weight");
        assert.strictEqual(asked(input("run", "latest")), "the latest run");
        assert.strictEqual(asked(input("run", "degree")), "Connections");
        assert.strictEqual(asked(input("run", "run-9")), "run-9");
        assert.strictEqual(asked(input("algorithm", "degree")), "Connections");
        assert.strictEqual(asked(input("algorithm", "no-such")), "no-such");
        assert.strictEqual(asked(input("layout", "circular")), "Ring");
        assert.strictEqual(asked(input("layout", "no-such")), "no-such");
        assert.strictEqual(asked(input("format", "graphml")), "graphml");
        assert.strictEqual(asked(input("yes-no", false)), "no");
        assert.strictEqual(asked(input("choice", "fit_view")), "Fit view");
        assert.strictEqual(asked(input("ids", ["a", "b"])), "a, b");
    });

    it("words style values by channel, dropping what does not read", () => {
        assert.isUndefined(asked(input("values", ["#ff0000"])));
        assert.isUndefined(asked(input("values", null)));
        assert.isUndefined(asked(input("values", { "node.color": { r: 1 } })));
        assert.strictEqual(
            asked(input("values", { "node.label": "Name", "node.visible": false, custom: 3 })),
            "label Name, show false, custom 3",
        );
    });
});

describe("effect sentences", () => {
    it("says what a found effect read by: the whole graph, a text search, a run's top nodes, nothing", () => {
        assert.strictEqual(
            said({ code: "AI_EFFECT_FOUND", params: { nodes: 4 }, target: { scope: "graph" } }),
            "Read the whole graph: 4 nodes",
        );
        assert.strictEqual(
            said({ code: "AI_EFFECT_FOUND", params: { nodes: 2 }, target: { text: "Ann" } }),
            "Found 2 nodes matching Ann",
        );
        assert.strictEqual(
            said({ code: "AI_EFFECT_FOUND", params: { nodes: 1 }, target: { top: { run: "latest", n: 1 } } }),
            "Found the top node by the latest run",
        );
        assert.strictEqual(
            said({ code: "AI_EFFECT_FOUND", params: { nodes: 3 }, target: { top: { run: "degree", n: 3 } } }),
            "Found the top 3 nodes by Connections",
        );
        assert.strictEqual(said({ code: "AI_EFFECT_FOUND", params: {} }), "Found nothing");
    });

    it("says what an empty search looked for, and names a tool's other change and read", () => {
        assert.strictEqual(said({ code: "AI_EFFECT_EMPTY", params: {} }), "No matches");
        assert.strictEqual(said({ code: "AI_EFFECT_EMPTY", params: { searched: "Zed" } }), "No matches for Zed");
        assert.strictEqual(
            said({ code: "AI_EFFECT_OTHER", params: { tool: "query" } }),
            "Changed the graph with Query data",
        );
    });

    it("says a cleared selection, hidden styled nodes and a style by a source", () => {
        assert.strictEqual(said({ code: "AI_EFFECT_SELECTION", params: {} }), "Cleared the selection");
        assert.strictEqual(
            said({ code: "AI_EFFECT_SELECTION", params: { nodes: 2, edges: 1 } }),
            "Selected 2 nodes and 1 edge",
        );
        assert.strictEqual(
            said({ code: "AI_EFFECT_STYLE", params: { channel: "node.color", nodes: 5, hidden: 2 } }),
            "Colored 5 nodes, 2 of them hidden",
        );
        assert.strictEqual(
            said({
                code: "AI_EFFECT_STYLE",
                params: { channel: "node.size", nodes: 5, source: "data.weight" },
                rule: { join: "all", terms: [{ column: "weight", op: ">", values: [1] }] },
            }),
            "Sized 5 nodes by data.weight",
        );
        assert.strictEqual(
            said({ code: "AI_EFFECT_STYLE", params: { channel: "edge.glow", edges: 3 } }),
            "Set edge.glow on 3 edges",
        );
    });

    it("says what a layout, a run, a removed run, a data change and a view change did", () => {
        assert.strictEqual(said({ code: "AI_EFFECT_LAYOUT", params: { layout: "circular" } }), "Arranged as Ring");
        assert.strictEqual(
            said({ code: "AI_EFFECT_RUN", params: { algorithm: "louvain", groups: 3, largest: 8, painted: 1 } }),
            "Computed Communities: 3 groups, largest 8 nodes, colored by it",
        );
        assert.strictEqual(said({ code: "AI_EFFECT_RUN", params: { algorithm: "made-up" } }), "Computed made-up");
        assert.strictEqual(
            said({ code: "AI_EFFECT_RUN_REMOVED", params: { algorithm: "made-up" } }),
            "Removed made-up",
        );
        assert.strictEqual(
            said({ code: "AI_EFFECT_DATA", params: { addedNodes: 2, removedEdges: 1, changedValues: 4 } }),
            "Added 2 nodes, Removed 1 edge, Changed 4 values",
        );
        assert.strictEqual(said({ code: "AI_EFFECT_VIEW", params: {} }), "Moved the view");
        // A code newer than this app still says something.
        assert.strictEqual(said({ code: "AI_EFFECT_NEWER", params: {} } as unknown as AiEffect), "Changed the graph");
    });
});

describe("failed and skipped steps", () => {
    it("says what failed and why, for each outcome code", () => {
        const line = (code: string): string => stepLine(null, { tool: "query", code, params: {} });
        assert.strictEqual(
            line("AI_TOOL_INVALID_ARGUMENTS"),
            "Query data failed: the assistant passed values it does not take",
        );
        assert.strictEqual(line("AI_TOOL_THREW"), "Query data failed: an internal error");
        assert.strictEqual(line("AI_TOOL_UNKNOWN"), "A step failed: the assistant named a tool that does not exist");
        assert.strictEqual(line("AI_TOOL_NOT_RUN"), "Query data not run: an earlier step failed");
        assert.strictEqual(line("AI_APPROVAL_STALE"), "Query data not run: the request ended");
        assert.strictEqual(line("AI_TOOL_DENIED_BY_POLICY"), "Query data not allowed here");
        assert.strictEqual(
            stepLine(null, { tool: "query", code: "AI_TOOL_FAILED", params: { cause: "AI_EMPTY_MATCH" } }),
            "Query data failed: nothing matched",
        );
        assert.deepEqual(resultRows(null, { tool: "query", code: "AI_TOOL_THREW" }), [
            "Query data failed: an internal error",
        ]);
    });
});

describe("voice and approval words", () => {
    it("says why speech is not available, for each reason", () => {
        assert.strictEqual(voiceWords("permission-denied"), "Allow the microphone to talk.");
        assert.strictEqual(voiceWords("no-microphone"), "No microphone found.");
        assert.strictEqual(voiceWords("insecure-context"), "This browser cannot take speech here.");
        assert.strictEqual(voiceWords("no-recognition"), "This browser cannot take speech here.");
        assert.strictEqual(voiceWords("recognition-network"), "Speech stopped: the connection dropped.");
        assert.strictEqual(voiceWords("recognition-failed"), "Speech stopped before it heard you. Try again.");
        assert.strictEqual(voiceWords("no-key"), "Speech needs a key.");
        assert.strictEqual(voiceWords(undefined), "Speech is not available.");
    });

    it("asks before replacing the graph, and reads a clear as a removal", () => {
        const replace = approvalWords({
            id: "r1",
            gate: "replaces",
            calls: [{ tool: "data", arguments: { action: "load" } }],
            preview: {},
        });
        assert.strictEqual(replace.primary, "Replace");
        assert.strictEqual(replace.decline, "Keep this graph");
        const clear = approvalWords({
            id: "r2",
            gate: "replaces",
            calls: [{ tool: "data", arguments: { action: "clear" } }],
            preview: { removeNodes: 4 },
        });
        assert.notStrictEqual(clear.primary, "Replace");
    });
});
