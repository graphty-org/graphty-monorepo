/**
 * The Data page's problem block for each typed refusal graphty-element raises while preparing,
 * reporting or loading a source, and a format's name from its catalog.
 */
import { GraphtyError, type GraphtyErrorCode } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";

import { baseName, formatName, refusalFor, tooLargeRefusal } from "../words";

/**
 * A typed element error.
 * @param code - its code.
 * @param details - its details.
 * @returns the error.
 */
const refused = (code: GraphtyErrorCode, details?: Record<string, unknown>): GraphtyError =>
    new GraphtyError({
        code,
        message: "ELEMENT MESSAGE",
        source: "data",
        ...(details === undefined ? {} : { details }),
    } as never);

describe("the Data page's refusals", () => {
    it("words each refusal code, and whether a setting on the page can fix it", () => {
        const cases: [GraphtyErrorCode, Record<string, unknown> | undefined, string, boolean][] = [
            ["E_EMPTY_LOAD", undefined, "a.csv holds no nodes or edges.", false],
            ["E_UNKNOWN_FORMAT", undefined, "graphty could not tell what kind of file a.csv is.", true],
            ["E_PARSE_FAILED", { format: "csv" }, "a.csv could not be read as CSV.", true],
            ["E_PARSE_FAILED", undefined, "a.csv could not be read as the format it was read as.", true],
            ["E_FETCH_FAILED", undefined, "a.csv could not be fetched.", false],
            [
                "E_EDGE_ENDPOINTS_UNRESOLVED",
                { columns: ["from", 3, "to"] },
                "No columns say which nodes each edge links. The file has: from, to.",
                true,
            ],
            [
                "E_EDGE_ENDPOINTS_UNRESOLVED",
                undefined,
                "No columns say which nodes each edge links. The file has: .",
                true,
            ],
            ["E_ID_MISSING", undefined, "Some rows of a.csv have no id.", true],
            ["E_DUPLICATE_ID", { id: "n7" }, "a.csv holds the id n7 more than once.", true],
            ["E_DUPLICATE_ID", undefined, "a.csv holds the same id more than once.", true],
            ["E_BAD_COMMAND", undefined, "These roles cannot be loaded together.", true],
        ];
        for (const [code, details, what, fixable] of cases) {
            const refusal = refusalFor(refused(code, details), "a.csv");
            assert.strictEqual(refusal.what, what, code);
            assert.strictEqual(refusal.fixable, fixable, code);
            assert.notInclude(refusal.todo, "ELEMENT MESSAGE");
        }
    });

    it("offers the columns a role might have meant", () => {
        assert.strictEqual(
            refusalFor(refused("E_UNKNOWN_ATTRIBUTE", { candidates: ["source", "src"] }), "a.csv").todo,
            "Did you mean source or src?",
        );
        assert.strictEqual(refusalFor(refused("E_UNKNOWN_ATTRIBUTE"), "a.csv").todo, "Choose the column again.");
    });

    it("says a file could not be read for anything that is not a typed refusal with words", () => {
        assert.strictEqual(refusalFor(new Error("boom"), "a.csv").what, "a.csv could not be read.");
        assert.strictEqual(refusalFor(refused("E_NO_WEBGPU"), "a.csv").what, "a.csv could not be read.");
    });

    it("words a load past the limit in nodes or in edges", () => {
        assert.include(tooLargeRefusal({ count: 2, limit: 1 }).what, "2 nodes");
        assert.include(tooLargeRefusal({ count: 2, limit: 1, of: "edges" }).what, "2 edges");
    });

    it("names a format by its catalog name, an unknown one by its id, and keeps a dot-file's name", () => {
        assert.strictEqual(formatName("graphml"), "GraphML");
        assert.strictEqual(formatName("no-such-format"), "no-such-format");
        assert.strictEqual(baseName(".csv"), ".csv");
    });
});
