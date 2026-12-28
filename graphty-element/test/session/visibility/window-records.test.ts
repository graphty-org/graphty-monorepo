/**
 * @file A time window over columns no designated time field indexes, so it reads each record:
 * spells that name no instant, a start and an end that are both missing, and dates written as
 * text. A record with no time counts as inside unless the window says `missing: "outside"`.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../../session";
import type { TimeWindow } from "../../../src/session/visibility/filter";

/**
 * The node ids inside the window, sorted: every node not in the `outsideWindow` state.
 * @param session - The session.
 * @param window - The window.
 * @returns The ids.
 */
async function inside(session: GraphSession, window: TimeWindow): Promise<string[]> {
    await session.visibility.setWindow(window);
    const outside = await session.scope.resolve({
        define: { kind: "rule", where: { kind: "state", state: "outsideWindow" }, reading: "clipped" },
    });
    return session.data
        .nodes()
        .map((node) => String(node.id))
        .filter((id) => !outside.nodes.has(id))
        .sort();
}

describe("a time window read from each record's spells", () => {
    it("keeps a spell that overlaps, drops one that does not, and treats unreadable spells as no time", async () => {
        const session = createGraphSession();
        await session.data.addNodes([
            { id: "in", at: 0, spells: [[10, 20]] },
            { id: "out", at: 0, spells: [{ start: 50, end: 60 }] },
            { id: "blank", at: 0, spells: [["never", "nope"]] },
        ]);
        const window = { attribute: "data.at", spells: "data.spells", from: 15, to: 30 };

        assert.deepEqual(await inside(session, window), ["blank", "in"]);
        assert.deepEqual(await inside(session, { ...window, missing: "outside" }), ["in"]);
        session.dispose();
    });
});

describe("a time window read from each record's start and end", () => {
    it("keeps an open-ended span that reaches the window and treats a row with neither as no time", async () => {
        const session = createGraphSession();
        await session.data.addNodes([
            { id: "open-start", left: 12 },
            { id: "open-end", at: 5 },
            { id: "closed-before", at: 1, left: 4 },
            { id: "neither", note: "no time" },
        ]);
        const window = { attribute: "data.at", end: "data.left", from: 10, to: 20 };

        assert.deepEqual(await inside(session, window), ["neither", "open-end", "open-start"]);
        assert.deepEqual(await inside(session, { ...window, missing: "outside" }), ["open-end", "open-start"]);
        session.dispose();
    });
});

describe("a time window whose bounds are dates written as text", () => {
    it("reads each bound as an instant", async () => {
        const session = createGraphSession();
        await session.data.addNodes([
            { id: "y2000", at: Date.UTC(2000, 5, 1) },
            { id: "y2010", at: Date.UTC(2010, 5, 1) },
        ]);

        assert.deepEqual(await inside(session, { attribute: "data.at", from: "2005-01-01", to: "2020-01-01" }), [
            "y2010",
        ]);
        session.dispose();
    });
});
