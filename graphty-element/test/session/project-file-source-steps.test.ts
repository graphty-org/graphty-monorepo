/**
 * @file A project saved without the source-steps experiment, opened with it on: the graph the file
 * embeds becomes one source and its step, so a staged file can be matched and joined onto it, as it
 * can onto a graph loaded with the experiment on (issue #11459).
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../src/session";

const LINKS = "source,target,links\nwww.a.org,www.b.org,3\nwww.b.org,www.c.org,1";
const OUTLETS = "id,owner\nwww.a.org,Ann\nwww.b.org,Bo\nwww.c.org,Cy";
const LINKS_2024 = "source,target,links\nwww.a.org,www.c.org,2\nwww.c.org,www.b.org,5";

/**
 * The nodes and edges the graph holds, without session ids and load records, sorted.
 * @param session - The session.
 * @returns The text.
 */
function graphOf(session: GraphSession): string {
    const sorted = (r: Readonly<Record<string, unknown>>): string =>
        JSON.stringify(
            Object.fromEntries(
                Object.entries(r)
                    .filter(([key]) => key !== "id" && key !== "_source.loads")
                    .sort(([a], [b]) => (a < b ? -1 : 1)),
            ),
        );
    return JSON.stringify([
        session.data
            .nodes({ scope: "graph" })
            .map((node) => `${String(node.id)} ${sorted(node)}`)
            .sort(),
        session.data.edges({ scope: "graph" }).map(sorted).sort(),
    ]);
}

/**
 * A project made with the experiment off: the links, the outlets joined onto their nodes.
 * @returns The saved text and the graph it holds.
 */
async function savedWithout(): Promise<{ text: string; graph: string }> {
    const off = createGraphSession();
    await off.data.import({ type: "csv", config: { data: LINKS }, name: "links.csv" });
    await off.data.import(
        { type: "csv", config: { data: OUTLETS }, name: "outlets.csv" },
        { mode: "merge", join: { keys: [{ file: "id", graph: "id" }] } },
    );
    assert.strictEqual(off.data.node("www.b.org")?.owner, "Bo", "the outlets are joined");
    const { text } = await off.project.save();
    const graph = graphOf(off);
    off.dispose();
    return { text, graph };
}

/**
 * Stage the 2024 links and ask where they meet the graph.
 * @param session - The session.
 * @returns How many matches are suggested.
 */
async function suggested(session: GraphSession): Promise<number> {
    const draft = session.data.draft();
    const key = await draft.stage({ type: "csv", config: { data: LINKS_2024 }, name: "links-2024.csv" });
    const count = draft.suggestMatches(key).length;
    draft.dispose();
    return count;
}

describe("project file: a file saved without source steps, opened with them on", () => {
    it("opens the same graph as one source and its step, so a staged file finds its matches", async () => {
        const { text, graph } = await savedWithout();
        const on = createGraphSession({ features: ["source-steps"] });
        const report = await on.project.open(text);
        assert.deepStrictEqual([...report.problems], []);
        assert.strictEqual(graphOf(on), graph, "the graph as saved, no edge twice");
        assert.deepStrictEqual(
            on.data.steps().map((step) => step.op),
            ["join.add"],
            "the embedded graph is one source's step",
        );
        assert.isAbove(await suggested(on), 0, "the 2024 ends meet the graph's nodes");
        on.dispose();
    });

    it("saves the step it made, and the file reopens to the same graph", async () => {
        const { text, graph } = await savedWithout();
        const on = createGraphSession({ features: ["source-steps"] });
        await on.project.open(text);
        const saved = (await on.project.save()).text;
        on.dispose();
        const again = createGraphSession({ features: ["source-steps"] });
        const report = await again.project.open(saved);
        assert.deepStrictEqual([...report.problems], []);
        assert.strictEqual(graphOf(again), graph);
        assert.strictEqual(again.data.steps().length, 1);
        again.dispose();
    });

    it("leaves the graph outside every step with the experiment off", async () => {
        const { text, graph } = await savedWithout();
        const off = createGraphSession();
        await off.project.open(text);
        assert.strictEqual(graphOf(off), graph);
        off.dispose();
    });

    it("opens a plain document's graph as a step too", async () => {
        const doc = JSON.stringify({
            kind: "graphty-document",
            version: 1,
            members: [
                {
                    kind: "graphty-data",
                    version: 1,
                    format: "json",
                    dialect: "node-link",
                    graph: {
                        nodes: [{ id: "www.a.org" }, { id: "www.b.org" }, { id: "www.c.org" }],
                        links: [{ source: "www.a.org", target: "www.b.org" }],
                    },
                },
            ],
        });
        const on = createGraphSession({ features: ["source-steps"] });
        await on.project.open(doc);
        assert.strictEqual(on.data.nodes({ scope: "graph" }).length, 3);
        assert.strictEqual(on.data.edges({ scope: "graph" }).length, 1);
        assert.strictEqual(on.data.steps().length, 1);
        assert.isAbove(await suggested(on), 0);
        on.dispose();
    });
});
