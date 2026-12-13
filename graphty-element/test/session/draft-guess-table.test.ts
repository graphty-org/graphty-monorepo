/**
 * @file A table whose columns name no edge's ends and no key is never read as edges with no ends:
 * a one-column list of names prepared onto the graph is node values keyed by that column.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../session";

/** Three people, keyed by id and labeled by name. */
const PEOPLE = ["id,name", "p1,Head of State A", "p2,Maria Ortega", "p3,Someone Else"].join("\n");

/**
 * A session holding the people.
 * @returns the session
 */
async function people(): Promise<GraphSession> {
    const session = createGraphSession();
    await session.data.import({ type: "csv", config: { data: PEOPLE }, name: "people.csv" });
    return session;
}

const NAMES = ["name", "head of state a", "Maria Ortega", "Nobody One", "Nobody Two", "Nobody Three"].join("\n");

describe("guessing what a table's rows are", () => {
    it("reads a one-column list of names as node values keyed by it", async () => {
        const session = await people();
        const draft = await session.data.prepare(
            { config: { file: new File([NAMES], "names-to-check.csv") } },
            { onto: "graph", guess: "values" },
        );
        const [table] = draft.tables;
        const { rowsAre } = draft.mapping.tables[table.id];
        assert.strictEqual(rowsAre, "nodes");
        const report = draft.joinReport({
            shape: "node-values",
            keys: [{ file: "name", graph: "name" }],
            ignoreCase: true,
        });
        assert.deepInclude(report, { matched: 2, notInGraph: 3, unreadRows: 0 });
        draft.dispose();
        session.dispose();
    });

    it("reads a one-column table whose values repeat as nodes, never as edges with no ends", async () => {
        const session = await people();
        const repeated = ["name", ...Array.from({ length: 12 }, (_unused, at) => `Name ${String(at % 4)}`)].join("\n");
        const draft = await session.data.prepare(
            { config: { file: new File([repeated], "repeats.csv") } },
            { onto: "graph", guess: "values" },
        );
        const [table] = draft.tables;
        assert.strictEqual(draft.mapping.tables[table.id].rowsAre, "nodes");
        draft.dispose();
        session.dispose();
    });
});
