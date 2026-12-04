/**
 * Counted-work scaling: run an operation at two graph sizes and assert how a work counter grows.
 *
 * Work is counted -- visits, searches, repaints, rebuilds -- never timed, so the result holds on
 * any machine however busy it is. A per-item operation (remove one node) should do about the same
 * work at either size; a whole-graph operation (load, clear) about `large / small` times as much.
 * A cost per item that grows with the graph shows up as the square of that.
 *
 * Register the public methods a test covers in a sibling `<name>.counted-work.ts` module (see
 * `test/cost-coverage/counted-work.ts`).
 */
import { afterAll, assert, beforeAll } from "vitest";

/** How the work should grow from the small size to the large one. */
export type Growth = "constant" | "linear";

export interface ScalingOptions {
    /** The two graph sizes, small then large; `[n, 4 * n]` is the usual pair. */
    readonly sizes: readonly [number, number];
    /** `linear` (the default) for a whole-graph operation, `constant` for a per-item one. */
    readonly growth?: Growth;
    /** What is counted, for the failure message; a function is read after both runs. */
    readonly counter?: string | (() => string);
    /** A tighter bound on large / small than `growth` gives, for a test that held one before. */
    readonly maxRatio?: number;
    /**
     * The open issue recording that the operation still grows faster than `growth` allows. The
     * assertion is then inverted: it requires the growth to exceed the bound, so a fix turns the
     * test red and the field is deleted. Everything else `measure` checks still has to pass.
     */
    readonly superlinear?: number;
}

/**
 * Run `measure` at both sizes and assert the work grows no faster than `growth` allows.
 *
 * The bound sits halfway, on a log scale, between the growth asked for and the next one up: for a
 * 4x size step, linear allows 8x (quadratic is 16x) and constant allows 2x (linear is 4x).
 * @param measure - Builds a graph of the given size, runs the operation, and returns the work
 *     counted while the operation ran.
 * @param options - The sizes, the expected growth, and the counter's name.
 * @returns The two counts.
 */
export async function assertScalesLinearly(
    measure: (size: number) => number | Promise<number>,
    options: ScalingOptions,
): Promise<{ small: number; large: number }> {
    const [smallSize, largeSize] = options.sizes;
    assert.isAbove(largeSize, smallSize, "sizes are small then large");
    const small = await measure(smallSize);
    const large = await measure(largeSize);
    const step = largeSize / smallSize;
    const growth = options.growth ?? "linear";
    const allowed = options.maxRatio ?? (growth === "linear" ? step ** 1.5 : step ** 0.5);
    const what = typeof options.counter === "function" ? options.counter() : (options.counter ?? "work");
    const message =
        `${what}: ${String(small)} at size ${String(smallSize)}, ${String(large)} at size ${String(largeSize)} ` +
        `(${(large / small).toFixed(2)}x for a ${String(step)}x larger graph; at most ${allowed.toFixed(1)}x allowed)`;

    // A count of 0 means the counter saw nothing, not that the operation is free.
    assert.isAbove(small, 0, message);
    if (options.superlinear === undefined) {
        assert.isAtMost(large, allowed * small, message);
    } else {
        assert.isAbove(
            large,
            allowed * small,
            `${message}; expected to exceed the bound until issue #${String(options.superlinear)} is fixed`,
        );
    }
    return { small, large };
}

/** The Array methods that walk the array they are called on. */
const WALKING_ARRAY_METHODS = [
    "every",
    "filter",
    "find",
    "findIndex",
    "forEach",
    "includes",
    "indexOf",
    "lastIndexOf",
    "map",
    "reduce",
    "some",
    "slice",
    "sort",
] as const;

type Patchable = Record<PropertyKey, (...args: unknown[]) => unknown>;

/**
 * Run some work and count the elements it visits: every step of every Map, Set and Array iterator
 * (for-of, spreads, `keys`, `values`, `entries`) plus the length of every array a walking Array
 * method (`map`, `filter`, `indexOf`, `includes`, `sort`, ...) is called on. A plain indexed loop
 * is not counted; a per-call scan over everything the graph holds is.
 * @param work - The work; awaited, so an async operation is counted to its end.
 * @returns How many elements were visited.
 */
export async function visitsDuring(work: () => unknown): Promise<number> {
    let visited = 0;
    const restore: (() => void)[] = [];
    const patch = (
        proto: Patchable,
        name: PropertyKey,
        wrap: (original: Patchable[string]) => Patchable[string],
    ): void => {
        const original = proto[name];
        proto[name] = wrap(original);
        restore.push(() => {
            proto[name] = original;
        });
    };

    for (const proto of [Map.prototype, Set.prototype, Array.prototype] as unknown as Patchable[]) {
        for (const name of [Symbol.iterator, "entries", "keys", "values"]) {
            patch(
                proto,
                name,
                (original) =>
                    function (this: unknown, ...args: unknown[]) {
                        const it = original.apply(this, args) as Iterator<unknown>;
                        const next = it.next.bind(it);
                        // No spread: a spread would walk an array through the patched iterator.
                        it.next = (...rest: [] | [unknown]) => {
                            const step = rest.length === 0 ? next() : next(rest[0]);
                            visited += step.done === true ? 0 : 1;
                            return step;
                        };
                        return it;
                    },
            );
        }
    }

    for (const name of WALKING_ARRAY_METHODS) {
        patch(
            Array.prototype as unknown as Patchable,
            name,
            (original) =>
                function (this: unknown[], ...args: unknown[]) {
                    visited += this.length;
                    return original.apply(this, args);
                },
        );
    }

    try {
        await work();
    } finally {
        // An indexed loop: `forEach` may still be the counting one.
        for (let at = restore.length - 1; at >= 0; at--) {
            restore[at]();
        }
    }

    return visited;
}

/**
 * Turn strict state off for the enclosing `describe`, as it is for a consumer: its checks walk the whole graph after
 * every pass by design, which a count of an operation's own work must leave out.
 */
export function withoutStrictState(): void {
    const scope = globalThis as { __GRAPHTY_STRICT_STATE__?: boolean };
    let strict: boolean | undefined;

    beforeAll(() => {
        strict = scope.__GRAPHTY_STRICT_STATE__;
        scope.__GRAPHTY_STRICT_STATE__ = false;
    });

    afterAll(() => {
        scope.__GRAPHTY_STRICT_STATE__ = strict;
    });
}
