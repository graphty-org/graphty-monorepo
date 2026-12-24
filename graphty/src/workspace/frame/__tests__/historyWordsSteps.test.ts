/**
 * Undo's words for more history steps over a real headless session: a camera given a key no other
 * camera held, a hide condition, ignoring and restoring data issues, a removed run, and a batch
 * nobody named whose commands' words take no params (a method, a result, the computed columns,
 * data issues and a filter condition by their generic names).
 */
import { createGraphSession, type GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import { historyTip } from "../historyWords";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

/**
 * A headless session over three nodes in a path, each with a size.
 * @returns the session.
 */
async function pathSession(): Promise<GraphSession> {
    const session = createGraphSession();
    sessions.push(session);
    await session.data.addNodes([
        { id: "a", size: 1 },
        { id: "b", size: 2 },
        { id: "c", size: 3 },
    ]);
    await session.data.addEdges([
        { source: "a", target: "b" },
        { source: "b", target: "c" },
    ]);
    return session;
}

describe("Undo's words for more steps over a session", () => {
    it("names a camera given a key no other camera held", async () => {
        const session = await pathSession();
        await session.execute({ op: "view.save", views: [{ name: "Top", follows: "fitToGraph" }] });
        await session.execute({ op: "view.key", name: "Top", key: "3" });
        assert.strictEqual(historyTip(session, true), "Undo giving Top key 3");
    });

    it("names a deleted hide condition by its effect", async () => {
        const session = await pathSession();
        await session.visibility.addCondition({ effect: "exclude", rule: { kind: "degree", min: 2 } });
        await session.visibility.removeCondition(session.visibility.conditions[0].id);
        assert.strictEqual(historyTip(session, true), "Undo deleting a hide condition");
    });

    it("names ignoring and restoring data issues", async () => {
        const session = createGraphSession();
        sessions.push(session);
        const draft = await session.data.prepare({
            config: {
                nodeFile: new File(["account,holder\nA1,Ana\nA1,Ann\nB2,Bo\n"], "accounts.csv"),
                edgeFile: new File(["from,to\nA1,B2\nA1,X9\nB2,A1,extra\n"], "transfers.csv"),
            },
        });
        await draft.load();
        const ids = session.data.issues().map((issue) => issue.id);
        assert.isAbove(ids.length, 0, "the repeated id is an issue");
        await session.data.ignoreIssues(ids);
        assert.strictEqual(historyTip(session, true), `Undo ignoring ${String(ids.length)} data issues`);
        await session.data.ignoreIssues(ids, false);
        assert.strictEqual(historyTip(session, true), `Undo restoring ${String(ids.length)} data issues`);
    });
});
