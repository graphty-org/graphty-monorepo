/**
 * @file Refreshing a load drops, from every node and edge the newer copy still supplies, the
 * columns the load read that the newer copy no longer has (issue #11978), as replacing it does
 * (issue #11700): one from a web address, one from a network source, one in a reopened project,
 * and the first load after reopening when the source dropped a column after the save (issue #11982).
 */

import { afterEach, assert, describe, it, vi } from "vitest";

import { createGraphSession, defineSource, type GraphSession, registerSource } from "../../session";

/** The answer the source gives now: nodes with a team, and a level and a weight only at first. */
const FIRST = {
    nodes: [
        { id: "a", team: "x", level: 1 },
        { id: "b", team: "y", level: 2 },
    ],
    edges: [{ source: "a", target: "b", weight: 3 }],
};
const SECOND = {
    nodes: [
        { id: "a", team: "x" },
        { id: "b", team: "y" },
    ],
    edges: [{ source: "a", target: "b" }],
};

/** What the web address and the network source answer with now. */
let served: typeof FIRST | typeof SECOND = FIRST;

const SOURCE = "refresh-dropped-columns-11978";

registerSource(
    defineSource({
        id: SOURCE,
        descriptor: {
            plainName: "Teams",
            defaultEndpoint: "https://teams.example.test/",
            params: [{ name: "query", plainName: "Query", type: "query" }],
        },
        records: () => Promise.resolve(served),
    }),
);

const sessions: GraphSession[] = [];

/** A session that saves and opens version 2 files, whose web-address sources a refresh reads again. */
const V2 = { features: ["save-files-v2"] };

afterEach(() => {
    vi.unstubAllGlobals();
    served = FIRST;
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

/**
 * A new session, disposed after the test.
 * @param options - the experiments it switches on
 * @returns the session
 */
function session(options: { readonly features?: readonly string[] } = {}): GraphSession {
    const made = createGraphSession({ workingGraph: false, ...options });
    sessions.push(made);
    return made;
}

/**
 * Serve `served` at every web address.
 */
function stubFetch(): void {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify(served), { status: 200 })));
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

/**
 * The key `data.refresh` takes for the graph's one load.
 * @param graph - the session
 * @returns the key
 */
function loadKey(graph: GraphSession): string {
    const [load] = graph.data.loads();
    assert.isDefined(load, "the graph holds the network load");
    return load.key;
}

describe("refreshing a load drops the columns its newer copy lacks", () => {
    it("a load from a web address, in a project that reads it by reference", async () => {
        // A web address is refreshed only as a source a version 2 project reads by reference.
        stubFetch();
        const saved = session(V2);
        await saved.data.import({ type: "json", config: { url: "https://example.test/teams.json" } });
        const [{ key }] = saved.data.sources();
        const { text } = await saved.project.save({ format: 2, embed: { [key]: "referenced" } });
        const graph = session(V2);
        // The address now answers without the level and weight columns, so the opened project holds
        // the source as changed, and `refresh` builds it from what the address answers now.
        served = SECOND;
        await graph.project.open(text, { fetchSources: true, location: "https://example.test/p/x.graphty.json" });
        // `refresh` takes a source a version 2 file read by reference by its id in the file.
        const { sources } = (JSON.parse(text) as { sections: { data: { sources: { id: string }[] } } }).sections.data;
        await graph.data.refresh(sources[0].id);

        assertDropped(graph);
    });

    it("a network load, undone and refreshed again", async () => {
        const graph = session();
        await graph.data.import({ source: SOURCE, config: { query: "teams" } });
        await graph.data.updateNodes([{ id: "a", values: { note: "hi" } }]);

        served = SECOND;
        await graph.data.refresh(loadKey(graph));

        assertDropped(graph);
        assert.strictEqual(graph.data.nodes().find((each) => each.id === "a")?.note, "hi", "a later value stays");
        await graph.undo();
        assert.sameMembers(
            graph.data.nodes().map((each) => each.level),
            [1, 2],
            "undo brings the dropped column back",
        );
    });

    it("records only the newer copy's columns, so a later replace takes off nothing it dropped", async () => {
        const graph = session();
        await graph.data.import({ source: SOURCE, config: { query: "teams" } });
        served = SECOND;
        await graph.data.refresh(loadKey(graph));
        const [entry] = graph.data.sources();
        assert.deepEqual(entry.readColumns, { nodes: ["id", "team"], edges: [] });
    });

    it("a network load in a reopened project", async () => {
        const saved = session();
        await saved.data.import({ source: SOURCE, config: { query: "teams" } });
        const { text } = await saved.project.save();
        const graph = session();
        await graph.project.open(text);
        await graph.data.runPendingSourceLoad(loadKey(graph));

        served = SECOND;
        await graph.data.refresh(loadKey(graph));

        assertDropped(graph);
    });

    it("the first load after reopening, when the source dropped a column after the save", async () => {
        const saved = session();
        await saved.data.import({ source: SOURCE, config: { query: "teams" } });
        const { text } = await saved.project.save();
        served = SECOND;
        const graph = session();
        await graph.project.open(text);
        await graph.data.runPendingSourceLoad(loadKey(graph));

        assertDropped(graph);
        const [entry] = graph.data.sources();
        assert.deepEqual(entry.readColumns, { nodes: ["id", "team"], edges: [] }, "the newer copy's columns");
        await graph.undo();
        assert.sameMembers(
            graph.data.nodes().map((each) => each.level),
            [1, 2],
            "undo brings the dropped column back",
        );
    });

    it("the first load after reopening keeps the saved values of a row the source no longer returns", async () => {
        const saved = session();
        await saved.data.import({ source: SOURCE, config: { query: "teams" } });
        const { text } = await saved.project.save();
        served = { nodes: [{ id: "a", team: "x" }], edges: [] };
        const graph = session();
        await graph.project.open(text);
        await graph.data.runPendingSourceLoad(loadKey(graph));

        const byId = new Map(graph.data.nodes().map((each) => [each.id, each]));
        assert.notProperty(byId.get("a"), "level", "the row supplied again loses the dropped column");
        assert.strictEqual(byId.get("b")?.level, 2, "the row the merge keeps without a new copy stays as saved");
    });
});
