/**
 * How a note's targets, state and order are said, over a real headless session: a set, a run's
 * result, a group, an edge gone from the data, and a view a note cannot name.
 */

import { createGraphSession, type GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import { aboutWords, notesAbout, sortNotes, targetsOf, targetStateWords, targetWords } from "../words";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

/**
 * A headless session over a small labeled graph.
 * @returns the session.
 */
async function sessionWithGraph(): Promise<GraphSession> {
    const session = createGraphSession();
    sessions.push(session);
    await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
    await session.data.addEdges([
        { source: "a", target: "b" },
        { source: "b", target: "c" },
    ]);
    return session;
}

describe("a note's words", () => {
    it("names each kind of target, with a fallback for one the session no longer holds", async () => {
        const session = await sessionWithGraph();
        const run = session.runs.start("degree", {}, { style: false });

        assert.strictEqual(targetWords(session, { set: "set_1", name: "Hubs" }), "Hubs");
        assert.strictEqual(targetWords(session, { set: "set_1" }), "Set");
        assert.strictEqual(targetWords(session, { result: "no-such-run" }), "Result");
        assert.notStrictEqual(targetWords(session, { result: run.id }), "Result");
        assert.strictEqual(
            targetWords(session, { item: { key: { field: "community", value: 0 }, result: run.id } }),
            "Group",
        );
        assert.strictEqual(targetWords(session, { edge: "no-such-edge" }), "Edge");
        assert.strictEqual(targetWords(session, { edge: { source: "a", target: "b" } }), "a -> b");
    });

    it("says what several targets are about by their counts", async () => {
        const session = await sessionWithGraph();
        assert.strictEqual(aboutWords(session, [{ graph: true }]), "the graph");
        assert.strictEqual(aboutWords(session, [{ node: "a" }, { node: "b" }]), "2 nodes");
        assert.strictEqual(
            aboutWords(session, [{ node: "a" }, { edge: { source: "a", target: "b" } }]),
            "1 node, 1 edge",
        );
        assert.strictEqual(
            aboutWords(session, [{ edge: { source: "a", target: "b" } }, { edge: { source: "b", target: "c" } }]),
            "2 edges",
        );
    });

    it("says why a target is not drawn, and nothing when it is", () => {
        assert.strictEqual(targetStateWords("filtered"), "Not in the current graph");
        assert.strictEqual(targetStateWords("missing"), "Not in the data");
        assert.strictEqual(targetStateWords("earlier-run"), "From an earlier run");
        assert.isNull(targetStateWords("present"));
        assert.isNull(targetStateWords(undefined));
    });

    it("keeps an edge the session cannot save as the id it was given", async () => {
        const session = await sessionWithGraph();
        assert.deepEqual(targetsOf(session, { kind: "edge", edge: "no-such-edge" }), [{ edge: "no-such-edge" }]);
        assert.deepEqual(targetsOf(session, { kind: "attribute", path: "weight" }), [{ graph: true }]);
    });

    it("lists no notes for a view a note cannot name, or for an empty selection", async () => {
        const session = await sessionWithGraph();
        session.notes.add({ targets: [{ node: "a" }], text: "Hub" });
        assert.lengthOf(notesAbout(session, { kind: "attribute", path: "weight" }), 0);
        assert.lengthOf(notesAbout(session, { kind: "several" }), 0);
        assert.lengthOf(notesAbout(session, { kind: "node", node: "a" }), 1);
    });

    it("orders notes oldest first, or by what each is about", async () => {
        const session = await sessionWithGraph();
        session.notes.add({ targets: [{ node: "c" }], text: "first" });
        session.notes.add({ targets: [{ node: "a" }], text: "second" });
        const notes = session.notes.list();
        assert.deepEqual(
            sortNotes(session, notes, "oldest").map((note) => note.text),
            [...notes].reverse().map((note) => note.text),
        );
        assert.deepEqual(
            sortNotes(session, notes, "element").map((note) => note.text),
            ["second", "first"],
        );
    });
});
