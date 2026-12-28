/**
 * @file Reading a merged load again (`data.reloadSource`, `data.replaceSource`) leaves the values
 * another load gave a node both loads hold, as the merge left them (issue #11507): a keep merge's
 * columns an earlier load gave stay that load's, and a later update merge's stay the later load's;
 * the reloaded load's own columns still change.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../src/session";
import type { GraphSession, LoadChoices } from "../../src/session/types";

const PERSON = { type: "person", space: "person" } as const;

/**
 * A CSV source.
 * @param name - Its name.
 * @param data - Its lines.
 * @returns The source.
 */
function csv(name: string, ...data: string[]): { type: string; config: { data: string }; name: string } {
    return { type: "csv", config: { data: data.join("\n") }, name };
}

/**
 * A node's values, less its id.
 * @param session - The session.
 * @param id - The node.
 * @returns Its values.
 */
function values(session: GraphSession, id: string): Record<string, unknown> {
    const node = session.data.nodes().find((each) => String(each.id) === id);
    assert.isDefined(node, `node ${id}`);
    const { id: _id, ...rest } = node as Record<string, unknown>;
    return rest;
}

/**
 * A session holding people, then `more` merged onto them.
 * @param choices - How `more` merges.
 * @returns The session and the merged load's key.
 */
async function merged(choices: LoadChoices): Promise<{ session: GraphSession; key: string }> {
    const session = createGraphSession();
    await session.data.import(csv("people.csv", "id,name", "p1,Ann", "p2,Bo"), PERSON);
    await session.data.import(csv("more.csv", "id,name,age", "p1,Anne,30", "p3,Cy,40"), {
        ...PERSON,
        mode: "merge",
        ...choices,
    });
    const key = session.data.sources().at(-1)?.key;
    assert.isDefined(key);
    return { session, key };
}

describe("reloading a merged load", () => {
    it("keeps a value an earlier load gave a node a keep merge shares", async () => {
        const { session, key } = await merged({});
        assert.deepEqual(values(session, "p1"), { name: "Ann", age: 30 });
        await session.data.reloadSource(key, {});
        assert.deepEqual(values(session, "p1"), { name: "Ann", age: 30 });
        assert.deepEqual(values(session, "p3"), { name: "Cy", age: 40 });
    });

    it("still takes a changed value of the merge's own column", async () => {
        const { session, key } = await merged({});
        await session.data.replaceSource(key, csv("more.csv", "id,name,age", "p1,Annie,31", "p3,Cy,40"));
        assert.deepEqual(values(session, "p1"), { name: "Ann", age: 31 });
    });

    it("writes an update merge's own values again", async () => {
        const { session, key } = await merged({ existing: "update" });
        assert.deepEqual(values(session, "p1"), { name: "Anne", age: 30 });
        await session.data.replaceSource(key, csv("more.csv", "id,name,age", "p1,Annie,31", "p3,Cy,40"));
        assert.deepEqual(values(session, "p1"), { name: "Annie", age: 31 });
    });

    it("leaves a later update merge's value when the earlier load is reloaded", async () => {
        const session = createGraphSession();
        await session.data.import(csv("people.csv", "id,name,team", "p1,Ann,red"), PERSON);
        const [first] = session.data.sources();
        await session.data.import(csv("more.csv", "id,name", "p1,Anne"), {
            ...PERSON,
            mode: "merge",
            existing: "update",
        });
        assert.deepEqual(values(session, "p1"), { name: "Anne", team: "red" });
        await session.data.replaceSource(first.key, csv("people.csv", "id,name,team", "p1,Ann,blue"));
        assert.deepEqual(values(session, "p1"), { name: "Anne", team: "blue" });
    });
});
