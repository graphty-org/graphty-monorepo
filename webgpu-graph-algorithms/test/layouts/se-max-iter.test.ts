/**
 * The spring-electrical preset comes to rest at its `maxIter` on a graph with a node no edge holds (issue #11552).
 *
 * graphty-element draws its default force layout (ngraph) with this preset from 2,000 nodes and hands it ngraph's
 * 1,000-step cap. A node with no edges is pushed outward on every step, so on such a graph the settle rule alone never
 * fires: uncapped, the element's `layout.settle()` on a 50,000-node graph with random ties (about 2% of its nodes
 * have none) had not resolved after 23 minutes. Here the graph is that file's shape at full size on hardware (scaled
 * on a software adapter): the cap ends the run exactly at `maxIter`, and the same run uncapped is still moving there.
 *
 * run-twice exempt: it asserts iteration counts and the settled flag, never coordinates; se-settle.test.ts holds the
 * preset's bitwise repeat.
 */

import { type GraphSnapshot } from "@graphty/graph-format";

import { type GpuContext } from "../../src/context.js";
import { createSpringElectrical } from "../../src/layouts/spring-electrical.js";
import { type EdgeSpec, snapshotOf, xorshift } from "../helpers/graphs.js";
import { acquire, gpuScale, requireGpu } from "../setup/gpu.js";

/** graphty-element's cap for the stand-in (NGRAPH_MAX_STEPS). */
const CAP = 1000;

/**
 * The 50,000-node study file's shape (design/ui/studio/tool/files/big-50k.py): two ties per node, each to a node up
 * to 200 rows further on, with the last node left with none.
 * @param n - the node count
 * @returns the graph
 */
function staffLike(n: number): GraphSnapshot {
    const random = xorshift(79);
    const seen = new Set<number>();
    const edges: EdgeSpec[] = [];
    const tied = n - 1;
    while (edges.length < 2 * tied) {
        const a = Math.floor(random() * tied);
        const b = (a + 1 + Math.floor(random() * 200)) % tied;
        const key = Math.min(a, b) * n + Math.max(a, b);
        if (a === b || seen.has(key)) {
            continue;
        }
        seen.add(key);
        edges.push([a, b]);
    }
    return snapshotOf(edges, { nodeCount: n });
}

/**
 * Steps the preset in batches of 8 (a whole number of them make the cap) until it reports settled or has run twice the cap.
 * @param ctx - the context
 * @param s - the graph
 * @param maxIter - the cap, or null for none
 * @returns how many iterations it ran and whether it settled
 */
async function runTo(
    ctx: GpuContext,
    s: GraphSnapshot,
    maxIter: number | null,
): Promise<{ iterations: number; settled: boolean }> {
    const sim = createSpringElectrical(ctx, { seed: 1, maxIter, maxInFlight: 1 });
    try {
        sim.load(s, new Float32Array(3 * s.nodeCount).fill(Number.NaN));
        while (!sim.settled && sim.iterationsDone < 2 * CAP) {
            await sim.step(8);
        }
        return { iterations: sim.iterationsDone, settled: sim.settled };
    } finally {
        sim.dispose();
    }
}

describe("the spring-electrical preset on a graph with a node no edge holds (issue #11552)", () => {
    let ctx: GpuContext;

    beforeAll(async () => {
        ctx = await acquire({ label: "se-max-iter" });
    });

    it("comes to rest at maxIter, where the same run uncapped is still moving", async (t) => {
        requireGpu(t);
        const s = staffLike(Math.round(50_000 * gpuScale()));
        try {
            const capped = await runTo(ctx, s, CAP);
            const uncapped = await runTo(ctx, s, null);
            console.log(
                `[se-max-iter] ${s.nodeCount} nodes: capped ${capped.iterations} iterations (settled ${capped.settled}); ` +
                    `uncapped ${uncapped.iterations} iterations (settled ${uncapped.settled})`,
            );
            expect(capped.settled, "the cap ends the run").toBe(true);
            expect(capped.iterations).toBe(CAP);
            expect(uncapped.iterations, "uncapped, the settle rule has not fired by the cap").toBeGreaterThan(CAP);
        } finally {
            ctx.release(s);
        }
    });
});
