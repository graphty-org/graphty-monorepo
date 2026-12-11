/**
 * @file Replacing a load whose earlier read cannot be read again -- one from a web address, one
 * from a network source -- drops, from every node and edge it keeps, the columns the newer copy
 * no longer has (issue #11700), as replacing a file load does (issue #11685).
 */

import { afterEach, assert, describe, it, vi } from "vitest";

import { createGraphSession, defineSource, type GraphSession, registerSource } from "../../session";

/** What the web address answers with now. */
let served = "";

/** The network source's answer to each query: nodes with a team, and a level only in the first. */
const ANSWERS: Readonly<
    Record<
        string,
        {
            nodes: { id: string; [column: string]: unknown }[];
            edges: { source: string; target: string; [column: string]: unknown }[];
        }
    >
> = {
    first: {
        nodes: [
            { id: "a", team: "x", level: 1 },
            { id: "b", team: "y", level: 2 },
        ],
        edges: [{ source: "a", target: "b", weight: 3 }],
    },
    second: {
        nodes: [
            { id: "a", team: "x" },
            { id: "b", team: "y" },
        ],
        edges: [{ source: "a", target: "b" }],
    },
};

registerSource(
    defineSource({
        id: "replace-dropped-columns-11700",
        descriptor: {
            plainName: "Teams",
            defaultEndpoint: "https://teams.example.test/",
            params: [{ name: "query", plainName: "Query", type: "query" }],
        },
        records: (params: Record<string, unknown>) => Promise.resolve(ANSWERS[String(params.query)]),
    }),
);

const sessions: GraphSession[] = [];

afterEach(() => {
    vi.unstubAllGlobals();
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

/**
 * A new session, disposed after the test.
 * @returns the session
 */
function session(): GraphSession {
    const made = createGraphSession({ workingGraph: false });
    sessions.push(made);
    return made;
}

/**
 * Assert no node carries `level` and no edge carries `weight`, while the kept columns stay.
 * @param graph - the session
 */
function assertDropped(graph: GraphSession): void {
    assert.lengthOf(graph.data.nodes(), 2);
    for (const node of graph.data.nodes()) {
        assert.notProperty(node, "level", `node ${String(node.id)}`);
        assert.property(node, "team");
    }
    assert.lengthOf(graph.data.edges(), 1);
    for (const edge of graph.data.edges()) {
        assert.notProperty(edge, "weight");
    }
}

describe("replacing a load that cannot be read again drops the columns its newer copy lacks", () => {
    it("a load from a web address", async () => {
        vi.stubGlobal("fetch", () => Promise.resolve(new Response(served, { status: 200 })));
        const graph = session();
        const url = "https://example.test/teams.json";
        served = JSON.stringify(ANSWERS.first);
        await graph.data.import({ type: "json", config: { url } });
        assert.sameMembers(
            graph.data.nodes().map((each) => each.level),
            [1, 2],
        );
        const [{ key }] = graph.data.sources();

        // The address now answers without the level and weight columns.
        served = JSON.stringify(ANSWERS.second);
        const report = await graph.data.replaceSource(key, { type: "json", config: { url } });

        assert.strictEqual(report.nodes.removed, 0, "the same nodes are kept");
        assertDropped(graph);
    });

    it("a network load", async () => {
        const graph = session();
        await graph.data.import({ source: "replace-dropped-columns-11700", config: { query: "first" } });
        const [{ key }] = graph.data.sources();

        await graph.data.replaceSource(key, { source: "replace-dropped-columns-11700", config: { query: "second" } });

        assertDropped(graph);
        await graph.undo();
        assert.sameMembers(
            graph.data.nodes().map((each) => each.level),
            [1, 2],
            "undo brings the dropped column back",
        );
    });

    it("keeps a value written after the load, a column the load never read", async () => {
        const graph = session();
        await graph.data.import({ source: "replace-dropped-columns-11700", config: { query: "first" } });
        await graph.data.updateNodes([{ id: "a", values: { note: "hi" } }]);
        const [{ key }] = graph.data.sources();

        await graph.data.replaceSource(key, { source: "replace-dropped-columns-11700", config: { query: "second" } });

        assertDropped(graph);
        assert.strictEqual(graph.data.nodes().find((each) => each.id === "a")?.note, "hi");
    });

    it("a load from a web address in a reopened project, keeping a value written after the load", async () => {
        vi.stubGlobal("fetch", () => Promise.resolve(new Response(served, { status: 200 })));
        const url = "https://example.test/teams.json";
        served = JSON.stringify(ANSWERS.first);
        const saved = session();
        await saved.data.import({ type: "json", config: { url } });
        await saved.data.updateNodes([{ id: "a", values: { note: "hi" } }]);
        const { text } = await saved.project.save();
        const graph = session();
        await graph.project.open(text);
        const [{ key }] = graph.data.sources();

        served = JSON.stringify(ANSWERS.second);
        await graph.data.replaceSource(key, { type: "json", config: { url } });

        assertDropped(graph);
        assert.strictEqual(graph.data.nodes().find((each) => each.id === "a")?.note, "hi");
    });
});
