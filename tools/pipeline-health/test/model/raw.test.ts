import { describe, expect, it } from "vitest";

import {
    DAILY_ROW_LIMIT,
    DAY,
    floorTo,
    homeKey,
    HOUR,
    type IssueItem,
    ISSUES_PK,
    type RawItem,
    rollKey,
    skTime,
} from "../../src/model/items.js";
import { getCursor, oldestAt, putRaw, quotaUsed, recordSource, setCursor, takeQuota } from "../../src/model/raw.js";
import { recompute, windowValue } from "../../src/model/rollup.js";
import { MemoryStore } from "../../src/model/store.js";
import { MIN, run, T0 } from "./helpers.js";

describe("raw writes", () => {
    it("a retried post does not count twice", async () => {
        const store = new MemoryStore();
        const batch = [run(1), run(2, { attempt: 2, conclusion: "failure" })];
        await putRaw(store, batch, T0);
        await recompute(store, T0);
        await putRaw(store, batch, T0 + MIN); // the same post again
        await recompute(store, T0 + MIN);
        const w = await windowValue(store, "ci.reruns", "1h", T0 + MIN);
        expect(w.total.n).toBe(2);
        expect(w.total.sum).toBe(1);
        const fa = await windowValue(store, "ci.first_attempt", "1h", T0 + MIN);
        expect(fa.total).toMatchObject({ n: 1, sum: 1 });
    });

    it("leaves the full run's designed same-commit re-run out of ci.reruns, but counts any other re-run", async () => {
        const store = new MemoryStore();
        const full = { workflow: "release.yml", event: "workflow_dispatch", branch: "master", conclusion: "failure" };
        await putRaw(
            store,
            [
                run(1, full),
                run(1, { ...full, attempt: 2 }), // release-rerun.yml's one re-run: by design
                run(1, { ...full, attempt: 3 }), // a further re-run of the full run: counted
                run(2, { attempt: 2 }), // a pull request re-run: counted
            ],
            T0,
        );
        await recompute(store, T0);
        const w = await windowValue(store, "ci.reruns", "1h", T0);
        expect(w.total).toMatchObject({ n: 3, sum: 2 });
    });

    it("moves an item whose time changed, emptying its old bucket", async () => {
        const store = new MemoryStore();
        await putRaw(store, [run(1, { completedAt: T0 - 40 * MIN })], T0);
        await recompute(store, T0);
        expect(await store.get(rollKey("ci.reruns", "5m", T0 - 40 * MIN))).toBeDefined();
        await putRaw(store, [run(1, { completedAt: T0 - 10 * MIN })], T0);
        await recompute(store, T0);
        expect(await store.get(rollKey("ci.reruns", "5m", T0 - 40 * MIN))).toBeUndefined();
        expect((await windowValue(store, "ci.reruns", "1h", T0)).total.n).toBe(1);
    });

    it("marks every bucket a rollup folds that it touches dirty, and recompute clears the marks", async () => {
        const store = new MemoryStore();
        await putRaw(store, [run(1)], T0);
        const marks = await store.query("DIRTY");
        // A run folds at completedAt only; its createdAt copy is written but no metric reads it.
        expect(marks.map((m) => m.sk)).toEqual([skTime(T0 - 10 * MIN)]);
        expect(await store.query(`T#${skTime(T0 - 30 * MIN)}`)).toHaveLength(1);
        await recompute(store, T0);
        expect(await store.query("DIRTY")).toEqual([]);
    });

    it("marks nothing when an item is written again unchanged, and marks it again once it changes", async () => {
        const store = new MemoryStore();
        await putRaw(store, [run(1)], T0);
        await recompute(store, T0);
        await putRaw(store, [run(1)], T0 + DAY);
        expect(await store.query("DIRTY")).toEqual([]);
        await putRaw(store, [run(1, { conclusion: "failure" })], T0 + DAY);
        expect((await store.query("DIRTY")).map((m) => m.sk)).toEqual([skTime(T0 - 10 * MIN)]);
    });

    it("a post that fails before its marks leaves the old home row, so the same post again still marks", async () => {
        const store = new MemoryStore();
        const batch = store.batch.bind(store);
        let fail = true;
        store.batch = (ops) => {
            if (fail) {
                fail = false;
                return Promise.reject(new Error("throttled"));
            }
            return batch(ops);
        };
        await expect(putRaw(store, [run(1)], T0)).rejects.toThrow("throttled");
        expect(await store.get(homeKey(run(1)))).toBeUndefined();
        await putRaw(store, [run(1)], T0 + MIN);
        expect((await store.query("DIRTY")).map((m) => m.sk)).toEqual([skTime(T0 - 10 * MIN)]);
    });

    it("marks no old bucket when an open issue's labels change, since no metric reads an issue's createdAt", async () => {
        const store = new MemoryStore();
        const issue: IssueItem = {
            kind: "issue",
            id: "o/r#9",
            attempt: 1,
            repo: "o/r",
            number: 9,
            labels: [],
            createdAt: T0 - 70 * DAY,
        };
        await putRaw(store, [issue], T0);
        await putRaw(store, [{ ...issue, labels: ["bug"] }], T0 + MIN);
        expect(await store.query("DIRTY")).toEqual([]);
        await putRaw(store, [{ ...issue, labels: ["bug", "flaky"], closedAt: T0, stateReason: "completed" }], T0 + MIN);
        expect((await store.query("DIRTY")).map((m) => m.sk)).toEqual([skTime(floorTo(T0, "5m"))]);
    });

    it("a merging write keeps only the live collector's fields, never a field the new record unsets", async () => {
        const store = new MemoryStore();
        await putRaw(store, [{ ...run(1), conclusion: "failure", cause: "infrastructure", tested: true }], T0);
        const fresh = { ...run(1), conclusion: undefined } as RawItem;
        await putRaw(store, [fresh], T0 + MIN, { merge: true });
        const stored = (await store.get(homeKey(fresh))) as Record<string, unknown>;
        expect(stored.cause).toBe("infrastructure");
        expect(stored.tested).toBe(true);
        expect(stored.conclusion).toBeUndefined();
    });

    it("keeps a copy of every issue in the ISSUES partition, replaced when the issue is written again", async () => {
        const store = new MemoryStore();
        const issue: IssueItem = {
            kind: "issue",
            id: "o/r#42",
            attempt: 1,
            repo: "o/r",
            number: 42,
            labels: ["bug"],
            createdAt: T0 - HOUR,
        };
        await putRaw(store, [issue], T0);
        await putRaw(store, [{ ...issue, closedAt: T0, stateReason: "completed" }], T0 + MIN);
        const index = await store.query(ISSUES_PK);
        expect(index.map((i) => i.sk)).toEqual(["o/r#0000042"]);
        expect(index[0]).toMatchObject({ number: 42, closedAt: T0, stateReason: "completed" });
    });

    it("marks no bucket older than markSince dirty, and still writes the item's time copies", async () => {
        const store = new MemoryStore();
        const old = T0 - 200 * DAY;
        const issue: IssueItem = {
            kind: "issue",
            id: "o/r#7",
            attempt: 1,
            repo: "o/r",
            number: 7,
            labels: [],
            createdAt: old,
            closedAt: T0 - HOUR,
        };
        await putRaw(store, [issue], T0, { markSince: T0 - 28 * DAY });
        expect((await store.query("DIRTY")).map((m) => m.sk)).toEqual([skTime(floorTo(T0 - HOUR, "5m"))]);
        expect(await store.query(`T#${skTime(floorTo(old, "5m"))}`)).toHaveLength(1);
    });

    it("refuses an item without an id", async () => {
        await expect(putRaw(new MemoryStore(), [{ ...run(1), id: "" }], T0)).rejects.toThrow(/id/);
    });
});

describe("daily write budget", () => {
    it("adds rows until the budget, then refuses without counting", async () => {
        const store = new MemoryStore();
        expect(await takeQuota(store, DAILY_ROW_LIMIT - 100_000, T0)).toBe(true);
        expect(await takeQuota(store, 100_000, T0)).toBe(true);
        expect((await quotaUsed(store, T0)).rows).toBe(DAILY_ROW_LIMIT);
        expect(await takeQuota(store, 1, T0)).toBe(false);
        expect((await quotaUsed(store, T0)).rows).toBe(DAILY_ROW_LIMIT);
        expect(await takeQuota(store, 1, T0 + 24 * 60 * MIN)).toBe(true); // a new UTC day
        expect(await takeQuota(new MemoryStore(), DAILY_ROW_LIMIT + 1, T0)).toBe(false);
    });
});

describe("cursors and sources", () => {
    it("keeps a cursor", async () => {
        const store = new MemoryStore();
        expect(await getCursor(store, "runs")).toBeUndefined();
        await setCursor(store, "runs", "2026-10-25T12:00:00Z", T0);
        expect(await getCursor(store, "runs")).toBe("2026-10-25T12:00:00Z");
    });

    it("records the first write, the last good one and an error until the next good one", async () => {
        const store = new MemoryStore();
        await recordSource(store, "npm", T0, { ok: true });
        await recordSource(store, "npm", T0 + MIN, { ok: false, error: "token rejected" });
        await recordSource(store, "npm", T0 + 2 * MIN, { ok: false, error: "token rejected" });
        let item = await store.get({ pk: "META#source#npm", sk: "-" });
        expect(item).toMatchObject({ firstAt: T0, lastOkAt: T0, error: "token rejected", errorSince: T0 + MIN });
        await recordSource(store, "npm", T0 + 3 * MIN, { ok: true });
        item = await store.get({ pk: "META#source#npm", sk: "-" });
        expect(item?.error).toBeUndefined();
        expect(item).toMatchObject({ firstAt: T0, lastOkAt: T0 + 3 * MIN });
    });

    it("starts a source's history at the oldest event a write carries, so a posted backlog is not hidden", async () => {
        const store = new MemoryStore();
        await recordSource(store, "local", T0, { ok: true }, T0 - 20 * HOUR);
        await recordSource(store, "local", T0 + MIN, { ok: true }, T0);
        const item = await store.get({ pk: "META#source#local", sk: "-" });
        expect(item).toMatchObject({ firstAt: T0 - 20 * HOUR, lastOkAt: T0 + MIN });
    });

    it("finds the oldest bucketed time of a write", () => {
        expect(oldestAt([])).toBeUndefined();
        const early = { kind: "local_run", id: "a", attempt: 1, endedAt: T0 - HOUR } as unknown as RawItem;
        const later = { kind: "local_run", id: "b", attempt: 1, endedAt: T0 } as unknown as RawItem;
        expect(oldestAt([later, early])).toBe(T0 - HOUR);
    });
});
