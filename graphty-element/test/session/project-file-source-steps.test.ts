/**
 * @file A project saved without the source-steps experiment, opened with it on: a draft opened over
 * its graph adopts each load the file lists as its own source and step, so a staged file can be
 * matched and joined onto it, as it can onto a graph loaded with the experiment on (issue #11459).
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../src/session";
import { sourceDraftHooks } from "../../src/session/sourceDraftHooks";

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

const OUTLETS_2024 = "id,rank\nwww.a.org,1\nwww.c.org,2";

describe("project file: a file saved without source steps, opened with them on", () => {
    it("opens the graph as saved, and a draft adopts its loads so a staged file finds its matches", async () => {
        const { text, graph } = await savedWithout();
        const on = createGraphSession({ features: ["source-steps"] });
        const report = await on.project.open(text);
        assert.deepStrictEqual([...report.problems], []);
        assert.strictEqual(graphOf(on), graph, "the graph as saved, no edge twice");
        assert.lengthOf(on.data.steps(), 0, "opening writes no step");
        const draft = on.data.draft();
        assert.deepStrictEqual(
            draft.steps().map((step) => [step.op, step.source]),
            [
                ["join.add", "s1"],
                ["join.node-values", "s2"],
            ],
            "each load its own source and step, the joined table its join",
        );
        draft.dispose();
        assert.isAbove(await suggested(on), 0, "the 2024 ends meet the graph's nodes");
        on.dispose();
    });

    it("commits a join onto the adopted loads, writing only what the join adds, and reopens to it", async () => {
        const { text } = await savedWithout();
        const on = createGraphSession({ features: ["source-steps"] });
        await on.project.open(text);
        const edges = on.data.edges({ scope: "graph" }).map((edge) => edge.id);
        const facts = (): unknown[] =>
            on.data
                .sources({ staged: true })
                .filter((s) => s.key === "s1" || s.key === "s2")
                .map((s) => [s.key, s.name, s.type, s.config, s.size, s.loadedAt]);
        const listed = facts();
        const draft = on.data.draft();
        const key = await draft.stage({ type: "csv", config: { data: OUTLETS_2024 }, name: "outlets-2024.csv" });
        const [match] = draft.suggestMatches(key);
        assert.isDefined(match);
        assert.strictEqual(match.result, "merge");
        draft.merge({ from: match.matches[0].from, into: match.matches[0].into });
        await draft.commit();
        assert.strictEqual(on.data.node("www.a.org")?.rank, 1);
        assert.strictEqual(on.data.node("www.a.org")?.owner, "Ann", "the joined table's values stay");
        assert.lengthOf(on.data.nodes({ scope: "graph" }), 3);
        assert.deepStrictEqual(
            on.data.edges({ scope: "graph" }).map((edge) => edge.id),
            edges,
            "the edges are kept as they were",
        );
        assert.deepStrictEqual(
            on.data.sources({ staged: true }).map((s) => s.name),
            ["links.csv", "outlets.csv", "outlets-2024.csv"],
        );
        assert.deepStrictEqual(facts(), listed, "each adopted load keeps what it was listed with");
        const graph = graphOf(on);
        const saved = (await on.project.save()).text;
        on.dispose();
        const again = createGraphSession({ features: ["source-steps"] });
        const report = await again.project.open(saved);
        assert.deepStrictEqual([...report.problems], []);
        assert.strictEqual(graphOf(again), graph);
        again.dispose();
    });

    it("draws the draft's After over the adopted loads without adding them again", async () => {
        const { text } = await savedWithout();
        const on = createGraphSession({ features: ["source-steps"] });
        await on.project.open(text);
        const draft = on.data.draft();
        const key = await draft.stage({ type: "csv", config: { data: OUTLETS_2024 }, name: "outlets-2024.csv" });
        const [match] = draft.suggestMatches(key);
        assert.isDefined(match);
        draft.merge({ from: match.matches[0].from, into: match.matches[0].into });
        await draft.display(true);
        await draft.show("after");
        assert.lengthOf(on.data.nodes({ scope: "graph" }), 3, "no node twice");
        assert.lengthOf(on.data.edges({ scope: "graph" }), 2, "no edge twice");
        assert.strictEqual(on.data.node("www.a.org")?.rank, 1, "After shows the merged column");
        await draft.show("before");
        assert.lengthOf(on.data.edges({ scope: "graph" }), 2);
        draft.dispose();
        on.dispose();
    });

    it("a draft autosave kept over the adopted loads opens again with its work", async () => {
        const { text } = await savedWithout();
        const on = createGraphSession({ features: ["source-steps"] });
        await on.project.open(text);
        const draft = on.data.draft();
        const key = await draft.stage({ type: "csv", config: { data: OUTLETS_2024 }, name: "outlets-2024.csv" });
        const hooks = sourceDraftHooks(on.data);
        const saved = hooks?.saved() ?? null;
        assert.isNotNull(saved);
        draft.dispose();
        assert.isTrue(await hooks?.reopen(JSON.parse(JSON.stringify(saved)) as NonNullable<typeof saved>));
        const reopened = on.data.currentDraft();
        assert.isNotNull(reopened);
        assert.isAbove(
            reopened?.suggestMatches(key).length ?? 0,
            0,
            "the staged file is kept and still finds its matches",
        );
        reopened?.dispose();
        on.dispose();
    });

    it("leaves the graph outside every step with the experiment off", async () => {
        const { text, graph } = await savedWithout();
        const off = createGraphSession();
        await off.project.open(text);
        assert.strictEqual(graphOf(off), graph);
        off.dispose();
    });
});
