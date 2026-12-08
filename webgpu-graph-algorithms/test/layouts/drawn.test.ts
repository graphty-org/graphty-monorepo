/**
 * The drawn ring (design/rendering/row-renderer.md 4.5): every batch's `to-drawn` writes (scene - center) * scale +
 * target, z = 0 in 2D, into its own slot; skipped rows and the w lane stay what the owner wrote; a batch in flight
 * across a load never lands as the drawn buffer; a simulation without a ring is unchanged. Run twice bitwise.
 */

import { type F32, type GraphSnapshot, makeMask, maskSet } from "@graphty/graph-format";

import { type GpuContext } from "../../src/context.js";
import { createForceAtlas2 } from "../../src/layouts/forceatlas2.js";
import { type DrawnTransform, type GpuLayoutSimulation, type LayoutStatsBase } from "../../src/types/layout.js";
import { readF32 } from "../helpers/device.js";
import { pathEdges, snapshotOf } from "../helpers/graphs.js";
import { expectBitwiseEqual } from "../helpers/matchers.js";
import { storyGraph } from "../helpers/story-graph.js";
import { acquire, requireGpu } from "../setup/gpu.js";

type Ring = GpuLayoutSimulation<never, LayoutStatsBase> &
    Required<
        Pick<
            GpuLayoutSimulation<never, LayoutStatsBase>,
            "setDrawn" | "setDrawnTransform" | "setDrawnSkip" | "writeDrawn" | "writeDrawnRows"
        >
    > & {
        readonly landedDrawn: GPUBuffer | null;
        readonly landedDrawnRows: F32 | null;
    };

/**
 * A ForceAtlas2 simulation with its drawn ring methods asserted present.
 * @param ctx - the context
 * @param dim - the dimension
 * @returns the simulation
 */
function ringed(ctx: GpuContext, dim: 2 | 3): Ring {
    const simulation = createForceAtlas2(ctx, { dim, scale: 100, seed: 3, maxIter: 60 });
    assert.ok(typeof simulation.setDrawn === "function", "ForceSimulation has a drawn ring");
    return simulation as Ring;
}

const TRANSFORM: DrawnTransform = { center: [3, -2, 5], scale: 0.25, target: [10, 20, 30] };

describe("the drawn ring", () => {
    let ctx: GpuContext;
    const snapshot: GraphSnapshot = storyGraph();
    const n = snapshot.nodeCount;

    beforeAll(async () => {
        ctx = await acquire({ label: "drawn" });
    });

    afterAll(() => {
        ctx.dispose();
    });

    /** A ring of 3 over a seeded run: the owner's seed rows have w = 0.5 + row / n, row 1 is skipped. */
    async function run(dim: 2 | 3): Promise<{ drawn: F32; scene: F32; seed: Float32Array; landed: number }> {
        const simulation = ringed(ctx, dim);
        const scene = new Float32Array(3 * n).fill(Number.NaN);
        simulation.load(snapshot, scene);
        const seed = new Float32Array(4 * n);
        for (let i = 0; i < n; i++) {
            seed.set([-1, -1, -1, 0.5 + i / n], 4 * i);
        }
        simulation.setDrawn({ slots: 3, rows: seed });
        simulation.setDrawnTransform(TRANSFORM);
        const skip = makeMask(n);
        maskSet(skip, 1, true);
        simulation.setDrawnSkip(skip);
        simulation.writeDrawn(1, 7, 8, 9, 1);
        const slots = new Set<GPUBuffer>();
        for (let batch = 0; batch < 5; batch++) {
            await simulation.step(2);
            await simulation.flush();
            const landed = simulation.landedDrawn;
            assert.ok(landed !== null, "a landed batch has a drawn slot");
            slots.add(landed);
        }
        const landed = simulation.landedDrawn;
        assert.ok(landed !== null);
        const drawn = await readF32(ctx, landed, 4 * n);
        simulation.dispose();
        return { drawn, scene, seed, landed: slots.size };
    }

    for (const dim of [2, 3] as const) {
        it(`equals the owner's formula over the landed positions, keeps w and skipped rows (dim ${dim})`, async (t) => {
            requireGpu(t);
            const { drawn, scene, seed, landed } = await run(dim);
            assert.strictEqual(landed, 3, "five batches use the three slots in turn");
            for (let i = 0; i < n; i++) {
                const at = 4 * i;
                if (i === 1) {
                    assert.deepStrictEqual(Array.from(drawn.subarray(at, at + 4)), [7, 8, 9, 1], "the owner's row");
                    continue;
                }
                for (let axis = 0; axis < 3; axis++) {
                    const want =
                        dim === 2 && axis === 2
                            ? 0
                            : (scene[3 * i + axis] - TRANSFORM.center[axis]) * TRANSFORM.scale + TRANSFORM.target[axis];
                    const got = drawn[at + axis];
                    assert.ok(
                        Math.abs(got - want) <= 1e-6 * Math.max(1, Math.abs(want)),
                        `row ${i} axis ${axis}: ${got} vs ${want}`,
                    );
                }
                assert.strictEqual(drawn[at + 3], seed[at + 3], `row ${i} keeps its w`);
            }
            expectBitwiseEqual(drawn, (await run(dim)).drawn, "two runs");
        });
    }

    // A batch sent with `fit` draws its own landing: mean at the target, furthest row `fit` out (issue #9665).
    it("fits a batch sent with fit to its own landing, and reports the transform it drew with", async (t) => {
        requireGpu(t);
        const simulation = ringed(ctx, 3);
        const scene = new Float32Array(3 * n).fill(Number.NaN);
        simulation.load(snapshot, scene);
        simulation.setDrawn({ slots: 2, rows: new Float32Array(4 * n) });
        simulation.setDrawnTransform({ ...TRANSFORM, fit: 50 });
        for (let batch = 0; batch < 3; batch++) {
            await simulation.step(4);
        }
        await simulation.flush();
        const landed = simulation.landedDrawn;
        const via = simulation.landedDrawnTransform;
        assert.ok(landed !== null && via !== null && via !== undefined);
        assert.strictEqual(via.fit, undefined, "the transform drawn with, not the one sent");
        const drawn = await readF32(ctx, landed, 4 * n);
        simulation.dispose();

        let far = 0;
        for (let i = 0; i < n; i++) {
            for (let axis = 0; axis < 3; axis++) {
                const want = (scene[3 * i + axis] - via.center[axis]) * via.scale + TRANSFORM.target[axis];
                const got = drawn[4 * i + axis];
                assert.ok(Math.abs(got - want) <= 1e-5 * Math.max(1, Math.abs(want)), `row ${i}: ${got} vs ${want}`);
            }
            far = Math.max(
                far,
                Math.hypot(
                    drawn[4 * i] - TRANSFORM.target[0],
                    drawn[4 * i + 1] - TRANSFORM.target[1],
                    drawn[4 * i + 2] - TRANSFORM.target[2],
                ),
            );
        }
        assert.ok(Math.abs(far - 50) < 1e-3, `the furthest row is drawn ${far} out`);
    });

    // A layer hidden at 10,000 rows was told one row at a time: a queue write per slot per row at the write, and again
    // per slot per row before each slot's next batch (issue #10323). Consecutive rows go in one write a slot each time.
    it("writes consecutive owner rows in one queue write a slot, and keeps their w over the batches", async (t) => {
        requireGpu(t);
        const slots = 3;
        const simulation = ringed(ctx, 3);
        simulation.load(snapshot, new Float32Array(3 * n).fill(Number.NaN));
        simulation.setDrawn({ slots, rows: new Float32Array(4 * n).fill(1) });
        simulation.setDrawnTransform(TRANSFORM);
        await simulation.step(1);
        const { queue } = ctx.device;
        const write = queue.writeBuffer.bind(queue);
        const sizes = new Map<number, number>();
        queue.writeBuffer = (...args: Parameters<GPUQueue["writeBuffer"]>): undefined => {
            const size = args[4] ?? 0;
            sizes.set(size, (sizes.get(size) ?? 0) + 1);
            write(...args);
        };
        const rows = new Float32Array(4 * (n - 1));
        let rowWrites = 0;
        try {
            simulation.writeDrawnRows(1, rows);
            assert.strictEqual(sizes.get(0), slots, "one write a slot at the write, for every row");
            sizes.clear();
            for (let batch = 0; batch < slots; batch++) {
                await simulation.step(1);
            }
            rowWrites = sizes.get(rows.length) ?? 0;
        } finally {
            queue.writeBuffer = write;
        }
        assert.strictEqual(rowWrites, slots, "one write a slot before its next batch, for the rows the owner wrote");
        assert.strictEqual(sizes.get(4) ?? 0, 0, "no row written alone");
        await simulation.flush();
        const landed = simulation.landedDrawn;
        assert.ok(landed !== null);
        const drawn = await readF32(ctx, landed, 4 * n);
        simulation.dispose();
        assert.strictEqual(drawn[3], 1, "row 0 keeps the seed's w");
        for (let i = 1; i < n; i++) {
            assert.strictEqual(drawn[4 * i + 3], 0, `row ${i} takes the owner's w`);
        }
    });

    it("a batch in flight across a load never lands as the drawn buffer", async (t) => {
        requireGpu(t);
        const simulation = ringed(ctx, 2);
        simulation.load(snapshot, new Float32Array(3 * n).fill(Number.NaN));
        simulation.setDrawn({ slots: 2, rows: new Float32Array(4 * n) });
        await simulation.step(1);
        assert.notStrictEqual(simulation.landedDrawn, null, "a batch landed before the load");
        // the next batch's submit is caught so the load lands while its readback is still pending on the GPU
        const { queue } = ctx.device;
        const submit = queue.submit.bind(queue);
        let submits = 0;
        let submitted!: () => void;
        const onSubmit = new Promise<void>((resolve) => {
            submitted = resolve;
        });
        queue.submit = (buffers: Iterable<GPUCommandBuffer>): undefined => {
            submit(buffers);
            submits++;
            submitted();
        };
        try {
            const stale = simulation.step(1);
            await onSubmit;
            assert.strictEqual(submits, 1, "the batch was submitted before the load");
            simulation.load(snapshot, new Float32Array(3 * n).fill(Number.NaN));
            assert.strictEqual(simulation.landedDrawn, null, "the load clears the slot landed before it");
            await stale;
        } finally {
            queue.submit = submit;
        }
        assert.strictEqual(simulation.landedDrawn, null, "the batch in flight across the load never lands");
        simulation.dispose();
    });

    it("reads the landed slot back in the batch's readback only when asked", async (t) => {
        requireGpu(t);
        const rowsOf = async (readBack: boolean): Promise<{ host: F32 | null; card: F32 }> => {
            const simulation = ringed(ctx, 3);
            simulation.load(snapshot, new Float32Array(3 * n).fill(Number.NaN));
            simulation.setDrawn({ slots: 2, rows: new Float32Array(4 * n).fill(1), readBack });
            simulation.setDrawnTransform(TRANSFORM);
            await simulation.step(2);
            await simulation.flush();
            const landed = simulation.landedDrawn;
            assert.ok(landed !== null);
            const result = { host: simulation.landedDrawnRows, card: await readF32(ctx, landed, 4 * n) };
            simulation.dispose();
            return result;
        };
        assert.strictEqual((await rowsOf(false)).host, null, "no readback unless asked");
        const { host, card } = await rowsOf(true);
        assert.ok(host !== null);
        expectBitwiseEqual(host, card, "the host rows are the landed slot");
    });

    it("reuses its readback buffers across landings, each landing's host rows still the slot it landed (issue #8801)", async (t) => {
        requireGpu(t);
        const simulation = ringed(ctx, 2);
        /**
         * Ten landings with two batches in flight, as a frame loop keeps them, over a freshly loaded graph.
         * @param graph - the graph to load
         * @returns how many distinct buffers the landed rows came in
         */
        const landings = async (graph: GraphSnapshot): Promise<number> => {
            const rows = graph.nodeCount;
            simulation.load(graph, new Float32Array(3 * rows).fill(Number.NaN));
            simulation.setDrawn({ slots: 2, rows: new Float32Array(4 * rows).fill(1), readBack: true });
            simulation.setDrawnTransform(TRANSFORM);
            const buffers = new Set<ArrayBufferLike>();
            for (let batch = 0; batch < 10; batch++) {
                const first = simulation.step(1);
                await simulation.step(1);
                await first;
                const host = simulation.landedDrawnRows;
                const landed = simulation.landedDrawn;
                assert.ok(host !== null && landed !== null);
                buffers.add(host.buffer);
                expectBitwiseEqual(host, await readF32(ctx, landed, 4 * rows), `landing ${String(batch)}`);
            }
            return buffers.size;
        };
        assert.isAtMost(
            await landings(snapshot),
            4,
            "the readbacks come from a few reused buffers, not one per landing",
        );
        // a load with more rows: the smaller spares are dropped, not kept while every landing allocates anew
        const grown = snapshotOf(pathEdges(4 * n + 50));
        assert.isAtMost(await landings(grown), 4, "after the graph grows the readbacks are reused again");
        simulation.dispose();
    });

    it("without a ring nothing is drawn and the positions are those of a run with one", async (t) => {
        requireGpu(t);
        const positions = async (ring: boolean): Promise<F32> => {
            const simulation = ringed(ctx, 2);
            const scene = new Float32Array(3 * n).fill(Number.NaN);
            simulation.load(snapshot, scene);
            if (ring) {
                simulation.setDrawn({ slots: 2, rows: new Float32Array(4 * n) });
            }
            await simulation.step(4);
            await simulation.flush();
            assert.strictEqual(simulation.landedDrawn !== null, ring);
            simulation.dispose();
            return scene;
        };
        expectBitwiseEqual(await positions(false), await positions(true), "the ring changes no position");
    });
});
