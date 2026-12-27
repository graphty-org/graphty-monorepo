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

/**
 * A session holding a, b, c and d, with a table of who sponsored which bill joined onto it as
 * links between the nodes sharing two or more bills.
 * @param rows - the table's rows after its header
 * @returns the session and the join's load key
 */
async function linked(rows: string): Promise<{ session: GraphSession; key: string }> {
    const session = createGraphSession({ workingGraph: false });
    await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]);
    const draft = await session.data.prepare(
        { ...file(`member,bill\n${rows}`, "cosponsor-117.csv"), name: "cosponsor-117.csv" },
        { onto: "graph" },
    );
    await draft.load({
        join: { keys: [{ file: "member", graph: "id" }], shape: "link", link: { columns: ["bill"], minShared: 2 } },
    });
    return { session, key: session.data.joins()[0].source };
}

/**
 * The links, as sorted end pairs with their shared count.
 * @param session - the session
 * @returns the links
 */
function links(session: GraphSession): string[] {
    return session.data
        .edges()
        .map((edge) => `${[String(edge.source), String(edge.target)].sort().join("-")}:${String(edge.shared)}`)
        .sort();
}

describe("replacing a table joined as links with a newer copy (issue #11501)", () => {
    it("joins the copy again with the recorded link join, as one undoable step", async () => {
        const { session, key } = await linked("a,x\nb,x\na,y\nb,y\nc,z\n");
        assert.deepEqual(links(session), ["a-b:2"]);

        const report = await session.data.replaceSource(key, {
            ...file("member,bill\nc,x\nd,x\nc,y\nd,y\nc,w\nd,w\na,z\n", "cosponsor-118.csv"),
            name: "cosponsor-118.csv",
        });
        assert.deepEqual(links(session), ["c-d:3"]);
        assert.deepEqual(
            session.data.nodes().map((node) => String(node.id)),
            ["a", "b", "c", "d"],
        );
        assert.strictEqual(session.data.sources().find((each) => each.key === key)?.name, "cosponsor-118.csv");
        assert.lengthOf(session.data.joins(), 1);
        assert.strictEqual(session.data.joins()[0].source, key);
        assert.deepInclude(report.edges, { added: 1, removed: 1 });
        assert.deepInclude(report.nodes, { added: 0, removed: 0 });
        assert.strictEqual(session.history.steps.at(-1)?.fact.code, "data.replace-source");

        await session.undo();
        assert.deepEqual(links(session), ["a-b:2"]);
        assert.strictEqual(session.data.sources().find((each) => each.key === key)?.name, "cosponsor-117.csv");
        await session.redo();
        assert.deepEqual(links(session), ["c-d:3"]);
        session.dispose();
    });
});

describe("replacing a table joined as values with a newer copy under the source-steps experiment", () => {
    it("joins the copy again with the recorded join, as one undoable step", async () => {
        const session = createGraphSession({ features: ["source-steps"] });
        await session.data.import({ type: "csv", config: { data: "source,target\na,b\na,c\n" }, name: "one.csv" });
        const draft = await session.data.prepare(
            { type: "csv", config: { data: "id,score\na,1\nb,2\n" }, name: "scores-1.csv" },
            { onto: "graph" },
        );
        await draft.load({ join: { keys: [{ file: "id", graph: "id" }] } });
        draft.dispose();
        const key = session.data.joins()[0].source;
        const scores = (): unknown[] => ["a", "b", "c"].map((id) => session.data.node(id)?.score);
        assert.deepEqual(scores(), [1, 2, undefined]);

        const report = await session.data.replaceSource(key, {
            type: "csv",
            config: { data: "id,score\na,5\nc,3\n" },
            name: "scores-2.csv",
        });
        assert.deepEqual(scores(), [5, undefined, 3]);
        assert.strictEqual(session.history.steps.at(-1)?.fact.code, "data.replace-source");
        assert.strictEqual(session.data.sources().find((each) => each.key === key)?.name, "scores-2.csv");
        assert.deepInclude(report.nodes, { added: 0, removed: 0 });

        await session.undo();
        assert.deepEqual(scores(), [1, 2, undefined]);
        session.dispose();
    });
});
