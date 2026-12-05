/**
 * @file A load added to a project whose saved sources carry no key gets a key of its own
 * (issue #11099): an entry saved before loads had keys takes its place in the list as its key.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../../src/session";

/** A version 1 project whose one source entry was saved before loads had keys. */
const KEYLESS = JSON.stringify({
    kind: "graphty-document",
    version: 1,
    generator: { name: "graphty-element", version: "1.10.0" },
    requires: ["graphty-data"],
    members: [
        {
            kind: "graphty-data",
            version: 1,
            format: "json",
            dialect: "node-link",
            graph: {
                directed: false,
                nodes: [{ id: "Ava" }, { id: "Ben" }, { id: "Cara" }],
                links: [
                    { source: "Ava", target: "Ben" },
                    { source: "Ben", target: "Cara" },
                    { source: "Cara", target: "Ava" },
                ],
            },
            source: { type: "csv", name: "friends.csv", config: {} },
            sources: [{ type: "csv", name: "friends.csv", config: {}, tables: [], added: { nodes: 3, edges: 3 } }],
        },
    ],
});

const LETTERS = "source,target\nAva,Dan\n";

describe("a load added to an opened project with keyless sources", () => {
    it("takes the next key and leaves the first source's counts alone", async () => {
        const session = createGraphSession();
        await session.project.open(KEYLESS, { discard: true });
        await session.data.import({ type: "csv", config: { data: LETTERS }, name: "letters.csv" }, { mode: "merge" });

        const listed = session.data.sources().map((each) => [each.key, each.name, each.counts]);
        assert.deepStrictEqual(listed, [
            ["s1", "friends.csv", { nodes: 3, edges: 3 }],
            ["s2", "letters.csv", { nodes: 2, edges: 1 }],
        ]);
        session.dispose();
    });

    it("gives a joined table the next key too", async () => {
        const session = createGraphSession();
        await session.project.open(KEYLESS, { discard: true });
        const draft = await session.data.prepare(
            { config: { file: new File(["id,age\nAva,30\nBen,40\n"], "ages.csv") }, name: "ages.csv" },
            { onto: "graph" },
        );
        await draft.load({ join: { keys: draft.suggestJoin().keys } });

        assert.deepStrictEqual(
            session.data.sources().map((each) => [each.key, each.name]),
            [
                ["s1", "friends.csv"],
                ["s2", "ages.csv"],
            ],
        );
        session.dispose();
    });
});
