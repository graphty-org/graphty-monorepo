// The collector's copy of the partitions it reads whole every 5-minute cycle (#11436): the rollups (ROLL#...), the
// benchmarks (BENCH) and the issues (ISSUES). Reading them again each cycle cost about half a million read units a
// day whether or not anything had changed. The warm collector Lambda keeps what it read, applies its own writes to
// it, and starts each cycle with one get of a version counter that every write to these partitions bumps
// (versioned(), which dynamoStore() applies to every Lambda's store). When a counter moved by more than the
// collector's own writes, another writer (the ingest Lambda's benchmark posts, the backfill) changed that
// partition family, and its copy is dropped and read again.

import type { BatchOp, Item, Key, Range, Store, TransactOp } from "./store.js";

/** The item holding one counter per partition family, bumped after every write to the family. */
export const VERSIONS_KEY: Key = { pk: "META", sk: "partition-versions" };

type Family = "roll" | "bench" | "issues";

/**
 * The cached partition family a partition key belongs to.
 * @param pk - the partition key
 * @returns the family, or undefined for a partition that is not cached
 */
export function familyOf(pk: string): Family | undefined {
    if (pk.startsWith("ROLL#")) {
        return "roll";
    }
    if (pk === "BENCH") {
        return "bench";
    }
    return pk === "ISSUES" ? "issues" : undefined;
}

const keyOf = (op: BatchOp | TransactOp): Key => ("put" in op ? op.put : op.delete);
const familiesOf = (keys: Key[]): Family[] => [
    ...new Set(keys.map((k) => familyOf(k.pk)).filter((f): f is Family => f !== undefined)),
];

/**
 * A store whose every write to a cached partition family bumps that family's counter in VERSIONS_KEY, once per call,
 * after the write. A write that throws may have landed in part, so it bumps too; a failed condition wrote nothing and
 * does not.
 * @param inner - the store to write through
 * @returns the store that bumps
 */
export function versioned(inner: Store): Store {
    const bump = async (families: Family[]): Promise<void> => {
        if (families.length) {
            await inner.update(VERSIONS_KEY, { add: Object.fromEntries(families.map((f) => [f, 1])) });
        }
    };
    const write = async <T>(keys: Key[], run: () => Promise<T>, wrote: (r: T) => boolean): Promise<T> => {
        let r: T;
        try {
            r = await run();
        } catch (err) {
            await bump(familiesOf(keys));
            throw err;
        }
        if (wrote(r)) {
            await bump(familiesOf(keys));
        }
        return r;
    };
    return {
        get: (key, opts) => inner.get(key, opts),
        query: (pk, range) => inner.query(pk, range),
        put: (item, condition) =>
            write(
                [item],
                () => inner.put(item, condition),
                (r) => r,
            ),
        update: (key, change, condition) =>
            write(
                [key],
                () => inner.update(key, change, condition),
                (r) => r !== undefined,
            ),
        batch: (ops) =>
            write(
                ops.map((op) => keyOf(op)),
                () => inner.batch(ops),
                () => true,
            ),
        transact: (ops) =>
            write(
                ops.map((op) => keyOf(op)),
                () => inner.transact(ops),
                (r) => r,
            ),
    };
}

interface Part {
    /** The smallest sort key read: the copy holds every item from it on (no upper bound). "" is the whole partition. */
    from: string;
    items: Map<string, Item>;
}

/**
 * The collector's copy of the cached partitions, kept in module scope across the cycles of a warm Lambda.
 */
export class PartitionCache {
    private readonly parts = new Map<string, Part>();
    /** Each family's counter as last synced; undefined until the first sync or after a failed write. */
    private readonly seen = new Map<Family, number>();
    /** The bumps this copy's own writes made since the last sync. */
    private readonly own = new Map<Family, number>();
    /** Writes per partition, so a read that a write overtook is not kept. */
    private readonly writes = new Map<string, number>();

    /**
     * Starts a cycle: reads the counters (one get) and drops each family another writer changed since the last
     * sync. A change another writer makes during the cycle is seen at the next one.
     * @param store - the store under over() (versioned)
     * @param nowMs - the current time, to drop expired items
     */
    async sync(store: Store, nowMs: number): Promise<void> {
        const v = await store.get(VERSIONS_KEY);
        for (const f of ["roll", "bench", "issues"] as const) {
            const now = typeof v?.[f] === "number" ? v[f] : 0;
            const seen = this.seen.get(f);
            if (seen === undefined || seen + (this.own.get(f) ?? 0) !== now) {
                this.drop(f);
            }
            this.seen.set(f, now);
            this.own.set(f, 0);
        }
        for (const part of this.parts.values()) {
            for (const [sk, item] of part.items) {
                if (item.ttl !== undefined && item.ttl * 1000 <= nowMs) {
                    part.items.delete(sk);
                }
            }
        }
    }

    /**
     * The store that answers the cached partitions' queries from the copy, reading only what the copy lacks.
     * @param inner - the versioned store
     * @returns the caching store
     */
    over(inner: Store): Store {
        return {
            get: (key, opts) => inner.get(key, opts),
            query: (pk, range) => this.query(inner, pk, range),
            put: (item, condition) =>
                this.write(
                    [item],
                    () => inner.put(item, condition),
                    (r) => (r ? [{ put: item }] : undefined),
                ),
            update: (key, change, condition) =>
                this.write(
                    [key],
                    () => inner.update(key, change, condition),
                    (r) => (r ? [{ put: r }] : undefined),
                ),
            batch: (ops) =>
                this.write(
                    ops.map((op) => keyOf(op)),
                    () => inner.batch(ops),
                    () => ops,
                ),
            transact: (ops) =>
                this.write(
                    ops.map((op) => keyOf(op)),
                    () => inner.transact(ops),
                    (r) => (r ? ops : undefined),
                ),
        };
    }

    private drop(f: Family): void {
        for (const pk of this.parts.keys()) {
            if (familyOf(pk) === f) {
                this.parts.delete(pk);
            }
        }
    }

    private async query(inner: Store, pk: string, range: Range = {}): Promise<Item[]> {
        const f = familyOf(pk);
        if (!f || range.newest !== undefined || this.seen.get(f) === undefined) {
            return inner.query(pk, range);
        }
        const from = range.from ?? "";
        let part = this.parts.get(pk);
        if (!part || part.from > from) {
            const before = this.writes.get(pk) ?? 0;
            // No upper bound: the copy then holds everything from `from` on, and later buckets reach it as writes.
            // Strongly consistent whatever the caller asked: an eventual read can miss a write of the last second,
            // and the copy would keep missing it for as long as the Lambda stays warm.
            const read = await inner.query(pk, range.from === undefined ? {} : { from });
            if ((this.writes.get(pk) ?? 0) !== before || this.seen.get(f) === undefined) {
                return read.filter((i) => range.to === undefined || i.sk <= range.to);
            }
            part = this.parts.get(pk) ?? { from, items: new Map() };
            for (const i of read) {
                part.items.set(i.sk, structuredClone(i));
            }
            if (from < part.from) {
                part.from = from;
            }
            this.parts.set(pk, part);
        }
        return [...part.items.values()]
            .filter((i) => i.sk >= from && (range.to === undefined || i.sk <= range.to))
            .sort((a, b) => (a.sk < b.sk ? -1 : 1))
            .map((i) => structuredClone(i));
    }

    private async write<T>(
        keys: Key[],
        run: () => Promise<T>,
        applied: (r: T) => (BatchOp | TransactOp)[] | undefined,
    ): Promise<T> {
        const families = familiesOf(keys);
        for (const k of keys) {
            this.writes.set(k.pk, (this.writes.get(k.pk) ?? 0) + 1);
        }
        let r: T;
        try {
            r = await run();
        } catch (err) {
            // What landed is unknown: forget the families until the next sync reads the counters afresh.
            for (const f of families) {
                this.drop(f);
                this.seen.delete(f);
            }
            throw err;
        }
        const ops = applied(r);
        if (!ops) {
            return r;
        }
        for (const f of families) {
            this.own.set(f, (this.own.get(f) ?? 0) + 1);
        }
        for (const op of ops) {
            const part = this.parts.get(keyOf(op).pk);
            if (!part) {
                continue;
            }
            if ("put" in op) {
                part.items.set(op.put.sk, structuredClone(op.put));
            } else {
                part.items.delete(op.delete.sk);
            }
        }
        return r;
    }
}
