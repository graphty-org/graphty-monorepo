/**
 * @file `data.import` with `join` joins the rows onto the graph, as a draft prepared onto the graph
 * would, and replacing the load it joined onto with a newer copy keeps the joined values on that
 * load's nodes (issue #11091: the import ignored `join` and kept only the rows matching no node).
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../session";

/** Node ids n01 to n<count>. */
const nid = (at: number): string => `n${String(at).padStart(2, "0")}`;

/**
 * An edge list joining each node to the next, over nodes n01 to n<count>.
 * @param count - how many nodes
 * @returns the file's text
 */
function pairsCsv(count: number): string {
    const rows = Array.from({ length: count - 1 }, (_unused, at) => `${nid(at + 1)},${nid(at + 2)}`);
    return ["source,target", ...rows].join("\n");
}

/**
 * A file, as a dropped file arrives.
 * @param text - its text
 * @param name - its name
 * @returns the source
 */
const file = (text: string, name: string): { config: { file: File } } => ({ config: { file: new File([text], name) } });

/**
 * A session holding pairs over n01 to n06 and a date for each of n01 to n08 joined onto the nodes
 * by id, the last two added by the join.
 * @returns the session and the pairs load's key
 */
async function joined(): Promise<{ session: GraphSession; key: string }> {
    const session = createGraphSession({ workingGraph: false });
    await session.data.import({ ...file(pairsCsv(6), "pairs.csv"), name: "pairs.csv" });
    const [pairs] = session.data.sources();
    const dates = [
        "id,diagnosis_date",
        ...Array.from({ length: 8 }, (_u, at) => `${nid(at + 1)},2024-0${String(at + 1)}-01`),
    ];
    await session.data.import(
        { ...file(dates.join("\n"), "nodes.csv"), name: "nodes.csv" },
        {
            mode: "merge",
            join: {
                shape: "node-values",
                keys: [{ file: "id", graph: "id" }],
                columns: ["diagnosis_date"],
                unmatchedRows: "add",
            },
        },
    );
    return { session, key: pairs.key };
}

/**
 * The nodes lacking a diagnosis date, sorted.
 * @param session - the session
 * @returns their ids
 */
function undated(session: GraphSession): string[] {
    return session.data
        .nodes()
        .filter((node) => node.diagnosis_date === undefined)
        .map((node) => String(node.id))
        .sort();
}

describe("replacing a load another source joined values onto", () => {
    it("keeps the joined column on the nodes the replaced load made", async () => {
        const { session, key } = await joined();
        assert.deepEqual(undated(session), []);
        assert.lengthOf(session.data.joins(), 1);
        assert.lengthOf(session.data.nodes(), 8);
        await session.data.replaceSource(key, file(pairsCsv(10), "pairs-v2.csv"));
        assert.lengthOf(session.data.nodes(), 10);
        assert.deepEqual(undated(session), ["n09", "n10"]);
        assert.strictEqual(session.data.nodes().find((node) => node.id === "n03")?.diagnosis_date, "2024-03-01");
        session.dispose();
    });

    it("keeps the joined column after an undo and a redo of the replacement", async () => {
        const { session, key } = await joined();
        await session.data.replaceSource(key, file(pairsCsv(10), "pairs-v2.csv"));
        await session.undo();
        assert.deepEqual(undated(session), []);
        await session.redo();
        assert.deepEqual(undated(session), ["n09", "n10"]);
        session.dispose();
    });
});
