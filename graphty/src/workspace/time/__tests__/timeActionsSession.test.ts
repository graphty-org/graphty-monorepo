/**
 * The timeline's actions over a real headless session: a node field's notice offers the unit it
 * suggests and its button sets it; a column of no times is refused in words; a new speed plays
 * with no play counted before it; a play started elsewhere pauses and says where the window is; a calendar
 * step on a number timeline is refused in words; a date column's values read as dates.
 */
import { createGraphSession, type GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import {
    announceWindow,
    changeSpeed,
    designate,
    reportTimeError,
    showNotices,
    timeValue,
    togglePlay,
    unitOf,
} from "../timeActions";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.time.pause();
        session.dispose();
    }
});

/**
 * A headless session over nodes with a `born` year and a `name`, and edges with an `at` number.
 * @returns the session.
 */
async function sessionWithTimes(): Promise<GraphSession> {
    const session = createGraphSession();
    sessions.push(session);
    await session.data.addNodes([
        { id: "a", born: 1990, name: "Ava" },
        { id: "b", born: 2000, name: "Ben" },
        { id: "c", born: 2010, name: "Cy" },
    ]);
    await session.data.addEdges([
        { source: "a", target: "b", at: 1 },
        { source: "b", target: "c", at: 2 },
        { source: "a", target: "c", at: 3 },
    ]);
    return session;
}

/**
 * Waits for the store's notice to be set.
 * @param store - the store.
 * @returns the notice.
 */
async function noticeOf(store: WorkspaceStore): Promise<NonNullable<ReturnType<WorkspaceStore["get"]>["notice"]>> {
    const now = store.get().notice;
    if (now !== null) {
        return now;
    }
    return new Promise((resolve) => {
        const stop = store.subscribe(() => {
            const { notice } = store.get();
            if (notice !== null) {
                stop();
                resolve(notice);
            }
        });
    });
}

describe("the timeline's actions over a session", () => {
    it("says nothing about a window when there is none", async () => {
        const session = await sessionWithTimes();
        const store = createWorkspaceStore();
        announceWindow(session, store);
        assert.strictEqual(store.get().announcement, "");
        assert.strictEqual(unitOf(session), "ms");
    });

    it("shows no notice for none, and no button when no unit is suggested", async () => {
        const session = await sessionWithTimes();
        const store = createWorkspaceStore();
        showNotices(session, store, []);
        assert.isNull(store.get().notice);
        showNotices(session, store, [{ code: "time.unparsed", params: { path: "born", count: 2 } }]);
        assert.deepEqual(store.get().notice, { message: "2 values in born are not times" });
    });

    it("offers the unit a node field's notice suggests, and its button sets it on the nodes", async () => {
        const session = await sessionWithTimes();
        const store = createWorkspaceStore();
        await session.time.setField({ nodes: { start: "born", unit: "ms" } });
        showNotices(session, store, [{ code: "time.unit-suspect", params: { path: "born", suggested: "year" } }]);
        const { notice } = store.get();
        assert.strictEqual(notice?.message, "born looks like years");
        assert.strictEqual(notice?.action?.label, "Year");
        const set = new Promise<void>((resolve) => {
            const stop = session.on("time:field", () => {
                stop();
                resolve();
            });
        });
        notice?.action?.run();
        await set;
        assert.deepEqual(session.time.field, { nodes: { start: "born", unit: "year" } });
        assert.strictEqual(unitOf(session), "year");
    });

    it("refuses a node column of no times in words", async () => {
        const session = await sessionWithTimes();
        const store = createWorkspaceStore();
        designate(session, store, { nodes: { start: "name" } });
        const notice = await noticeOf(store);
        assert.strictEqual(notice.message, "name has no times");
        assert.isTrue(notice.error);
        assert.isNull(session.time.field);
    });

    it("plays at a new speed with no play counted before it", async () => {
        const session = await sessionWithTimes();
        const store = createWorkspaceStore();
        await session.time.setField({ edges: { start: "at", unit: "ordinal" } });
        changeSpeed(session, store, 2);
        assert.isTrue(session.time.playing);
        assert.isNull(store.get().notice);
    });

    it("pauses a play started elsewhere and says where the window is", async () => {
        const session = await sessionWithTimes();
        const store = createWorkspaceStore();
        await session.time.setField({ edges: { start: "at", unit: "ordinal" } });
        session.time.play({ interval: 1_000_000 });
        assert.isTrue(session.time.playing);
        togglePlay(session, store);
        assert.isFalse(session.time.playing);
        assert.match(store.get().announcement, /node.*edge/);
    });

    it("refuses a calendar step on a number timeline in words, and any other refusal generically", async () => {
        const session = await sessionWithTimes();
        const store = createWorkspaceStore();
        await session.time.setField({ edges: { start: "at", unit: "ordinal" } });
        let refusal: unknown;
        try {
            await session.time.setSettings({ step: "day" });
        } catch (error) {
            refusal = error;
        }
        assert.isDefined(refusal);
        reportTimeError(store)(refusal);
        assert.deepEqual(store.get().notice, { message: "A number timeline steps by numbers", error: true });
        reportTimeError(store)(new Error("boom"));
        assert.deepEqual(store.get().notice, { message: "The time window could not change", error: true });
    });

    it("reads a date column's values as dates and leaves the rest as they are", async () => {
        const session = await sessionWithTimes();
        const at = Date.UTC(2025, 0, 31, 12);
        assert.strictEqual(timeValue(session, "x", false), "x");
        assert.strictEqual(timeValue(session, "", true), "");
        assert.strictEqual(timeValue(session, new Date(at), true), timeValue(session, at, true));
        assert.match(String(timeValue(session, at, true)), /Jan 31, 2025/);
        assert.strictEqual(timeValue(session, true, true), true);
        assert.strictEqual(timeValue(session, "not a date", true), "not a date");
    });
});
