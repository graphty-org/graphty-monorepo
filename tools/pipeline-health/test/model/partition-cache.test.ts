import { describe, expect, it, vi } from "vitest";

import { readBenches } from "../../src/model/benchmarks.ts";
import { DAY, MIN } from "../../src/model/items.ts";
import { FOLD_VERSION } from "../../src/model/metrics.ts";
import { familyOf, PartitionCache, versioned, VERSIONS_KEY } from "../../src/model/partition-cache.ts";
import { setCursor } from "../../src/model/raw.ts";
import { type Item, MemoryStore, type Range, type Store } from "../../src/model/store.ts";
import { recomputeAll } from "../../src/recompute.ts";

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);

/**
 * A store that counts the queries of the cached partitions it passes on, by family.
 * @param inner - the store to read
 * @returns the store and its counts
 */
function counting(inner: Store): { store: Store; reads: Map<string, number> } {
    const reads = new Map<string, number>();
    return {
        reads,
        store: {
            ...inner,
            get: (k, o) => inner.get(k, o),
            put: (i, c) => inner.put(i, c),
            update: (k, ch, c) => inner.update(k, ch, c),
            batch: (ops) => inner.batch(ops),
            transact: (ops) => inner.transact(ops),
            query: (pk: string, range?: Range) => {
                const f = familyOf(pk);
                if (f) {
                    reads.set(f, (reads.get(f) ?? 0) + 1);
                }
                return inner.query(pk, range);
            },
        },
    };
}

const deps = { getSecret: vi.fn(() => Promise.resolve(undefined)), fetch: vi.fn() };
const total = (reads: Map<string, number>): number => [...reads.values()].reduce((a, b) => a + b, 0);

async function seeded(): Promise<MemoryStore> {
    const mem = new MemoryStore();
    const w = versioned(mem);
    await setCursor(mem, "fold-version", FOLD_VERSION, NOW);
    await w.put({ pk: "BENCH", sk: "a: b", benchmark: "a: b", unit: "ms", points: [] });
    await w.put({
        pk: "ISSUES",
        sk: "o/r#0000001",
        kind: "issue",
        id: "o/r#1",
        attempt: 1,
        repo: "o/r",
        number: 1,
        labels: ["bug"],
        createdAt: NOW - 3 * DAY,
    });
    return mem;
}

describe("PartitionCache (#11436)", () => {
    it("reads the cached partitions once: an unchanged cycle queries none of them", async () => {
        const mem = await seeded();
        const { store: inner, reads } = counting(versioned(mem));
        const cache = new PartitionCache();
        const store = cache.over(inner);

        await cache.sync(store, NOW);
        await readBenches(store, NOW); // collect()'s read
        await recomputeAll(store, NOW, deps);
        const first = new Map(reads);
        expect(first.get("bench")).toBe(1); // collect and the views share one read
        expect(first.get("issues")).toBe(1);
        expect(first.get("roll")).toBeGreaterThan(10);

        reads.clear();
        await cache.sync(store, NOW + 5 * MIN);
        await readBenches(store, NOW + 5 * MIN);
        await recomputeAll(store, NOW + 5 * MIN, deps);
        expect(total(reads)).toBe(0);
    });

    it("reads again only the family another writer changed", async () => {
        const mem = await seeded();
        const { store: inner, reads } = counting(versioned(mem));
        const cache = new PartitionCache();
        const store = cache.over(inner);
        await cache.sync(store, NOW);
        await recomputeAll(store, NOW, deps);

        // The ingest Lambda posts a benchmark through its own store.
        await versioned(mem).put({ pk: "BENCH", sk: "a: c", benchmark: "a: c", unit: "ms", points: [] });
        reads.clear();
        await cache.sync(store, NOW + 5 * MIN);
        const benches = await readBenches(store, NOW + 5 * MIN);
        await recomputeAll(store, NOW + 5 * MIN, deps);
        expect(benches.map((b) => b.sk)).toEqual(["a: b", "a: c"]);
        expect(Object.fromEntries(reads)).toEqual({ bench: 1 });
    });

    it("answers from its own writes, as the table would", async () => {
        const mem = await seeded();
        const inner = versioned(mem);
        const cache = new PartitionCache();
        const store = cache.over(inner);
        await cache.sync(store, NOW);
        expect(await store.query("ISSUES")).toHaveLength(1);
        const issue: Item = { pk: "ISSUES", sk: "graphty-org/graphty-monorepo#0000002", number: 2 };
        await store.batch([{ put: issue }, { delete: { pk: "ISSUES", sk: "graphty-org/graphty-monorepo#0000001" } }]);
        await store.update({ pk: "ISSUES", sk: issue.sk }, { set: { state: "closed" } });
        expect(await store.query("ISSUES")).toEqual(await mem.query("ISSUES"));

        // Its own bumps are expected: the next cycle keeps the copy.
        const { store: counted, reads } = counting(inner);
        const again = cache.over(counted);
        await cache.sync(again, NOW + 5 * MIN);
        expect(await again.query("ISSUES")).toEqual(await mem.query("ISSUES"));
        expect(total(reads)).toBe(0);
        expect((await mem.get(VERSIONS_KEY))?.issues).toBe(3);
    });

    it("serves a range from the copy as the table would, and reads only an older start", async () => {
        const mem = new MemoryStore();
        for (const sk of ["1", "2", "3", "4"]) {
            await versioned(mem).put({ pk: "ROLL#m#5m", sk });
        }
        const { store: inner, reads } = counting(versioned(mem));
        const cache = new PartitionCache();
        const store = cache.over(inner);
        await cache.sync(store, NOW);
        expect((await store.query("ROLL#m#5m", { from: "2", to: "3" })).map((i) => i.sk)).toEqual(["2", "3"]);
        expect((await store.query("ROLL#m#5m", { from: "3" })).map((i) => i.sk)).toEqual(["3", "4"]);
        expect(reads.get("roll")).toBe(1);
        expect((await store.query("ROLL#m#5m", { from: "1", to: "2" })).map((i) => i.sk)).toEqual(["1", "2"]);
        expect(reads.get("roll")).toBe(2);
    });

    it("fills the copy with strongly consistent reads, whatever the caller asked", async () => {
        const mem = new MemoryStore();
        const query = vi.spyOn(mem, "query");
        const cache = new PartitionCache();
        const store = cache.over(versioned(mem));
        await cache.sync(store, NOW);
        await store.query("ROLL#m#5m", { from: "1", eventual: true });
        await store.query("BENCH", { eventual: true });
        expect(query.mock.calls.map(([, r]) => r?.eventual)).toEqual([undefined, undefined]);
    });

    it("bumps nothing on a failed condition, and caches nothing before the first sync", async () => {
        const mem = new MemoryStore();
        const w = versioned(mem);
        await w.put({ pk: "BENCH", sk: "x" });
        expect(await w.put({ pk: "BENCH", sk: "x" }, { notExists: true })).toBe(false);
        await w.put({ pk: "OTHER", sk: "x" });
        expect((await mem.get(VERSIONS_KEY))?.bench).toBe(1);

        const { store: inner, reads } = counting(w);
        const store = new PartitionCache().over(inner);
        await store.query("BENCH");
        await store.query("BENCH");
        expect(reads.get("bench")).toBe(2);
    });
});
