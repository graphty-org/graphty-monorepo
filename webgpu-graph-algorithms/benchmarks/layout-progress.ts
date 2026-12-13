/**
 * Per-iteration progress of the spring-electrical layout, counted rather than timed (issue #10577): lays out the
 * planted partition graph of the cosmos.gl comparison (graph-samples `plantedPartitionGraph`, seed 42, 100 equal
 * communities, 80% of each node's edges inside its own) from the comparison's random start (a square of side
 * 4 sqrt(n)), and after every `--every` iterations prints the community purity of the drawing and the share of the
 * speed limit the nodes moved at. Iterations are the unit, so a software adapter gives the same numbers as a card.
 *
 * - purity: for 500 sampled nodes, the share of each one's 10 nearest drawn nodes in its own community (0.01 is
 *   chance; benchmarks/compare/quality.js scores the same way).
 * - clampShare: the trace's mean displacement over `timeStep` (under `--cooling-iterations` it falls as the step cools). ngraph's integrator clamps a node's speed at 1, so a
 *   node moves at most `timeStep` a step; 1.0 means every node moved at that limit.
 *
 * Usage (from webgpu-graph-algorithms):
 *   GRAPHTY_GPU_ADAPTER=llvmpipe pnpm exec tsx benchmarks/layout-progress.ts --nodes 10000 --edges 100000
 *   pnpm exec tsx benchmarks/layout-progress.ts --nodes 100000 --edges 990000 --time-step 5 --gravity -12 --spring-coefficient 0.8
 *
 * Options: [--nodes 10000] [--edges 10 x nodes] [--iterations 600] [--every 100] [--time-step 0.5] [--gravity]
 * [--spring-coefficient] [--cooling-iterations] (gravity and spring coefficient left out: the package's size-scaled defaults; graphty-element passes -12 and
 * 0.8). Exits 1 on a non-finite position.
 */

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { fromEdgeArrays } from "@graphty/graph-format";
import { plantedPartitionGraph } from "@graphty/graph-samples/generators";

import { createSpringElectrical } from "../src/layouts/spring-electrical.js";
import { createNodeGpuContext } from "../src/node/index.js";
import { makeRandom } from "./harness.js";

/** The parsed command line. */
export interface LayoutProgressArgs {
    readonly nodes: number;
    readonly edges: number;
    readonly iterations: number;
    readonly every: number;
    readonly timeStep: number;
    readonly gravity: number | undefined;
    readonly springCoefficient: number | undefined;
    readonly coolingIterations: number | null;
}

/** The neighbors purity counts and the nodes it samples. */
const PURITY_K = 10;
const PURITY_SAMPLES = 500;

/**
 * Parses the command line.
 * @param argv - the arguments after the script name
 * @returns the arguments with their defaults
 */
export function parseLayoutProgressArgs(argv: readonly string[]): LayoutProgressArgs {
    const named = new Map<string, number>();
    const known = [
        "--nodes",
        "--edges",
        "--iterations",
        "--every",
        "--time-step",
        "--gravity",
        "--spring-coefficient",
        "--cooling-iterations",
    ];
    for (let i = 0; i < argv.length; i += 2) {
        const value = Number(argv[i + 1]);
        if (!known.includes(argv[i])) {
            throw new TypeError(`unknown option ${argv[i]}; known: ${known.join(" ")}`);
        }
        if (!Number.isFinite(value)) {
            throw new TypeError(`${argv[i]} expects a number, got ${String(argv[i + 1])}`);
        }
        named.set(argv[i], value);
    }
    const nodes = named.get("--nodes") ?? 10_000;
    const every = named.get("--every") ?? 100;
    if (!Number.isInteger(nodes) || nodes < 20 || !Number.isInteger(every) || every < 1) {
        throw new RangeError("--nodes expects an integer >= 20 and --every an integer >= 1");
    }
    return {
        nodes,
        edges: named.get("--edges") ?? 10 * nodes,
        iterations: named.get("--iterations") ?? 600,
        every,
        timeStep: named.get("--time-step") ?? 0.5,
        gravity: named.get("--gravity"),
        springCoefficient: named.get("--spring-coefficient"),
        coolingIterations: named.get("--cooling-iterations") ?? null,
    };
}

/**
 * Fills `nearC` with the communities of node i's nearest drawn nodes, nearest first (insertion into `nearD`, which
 * holds their squared distances).
 * @param positions - x, y, z per node
 * @param community - the community of each node
 * @param i - the sampled node
 * @param nearD - k squared distances, overwritten
 * @param nearC - k communities, overwritten
 */
function nearestCommunities(
    positions: Float32Array,
    community: ArrayLike<number>,
    i: number,
    nearD: Float64Array,
    nearC: Int32Array,
): void {
    const k = nearD.length;
    nearD.fill(Number.POSITIVE_INFINITY);
    for (let j = 0; j < community.length; j++) {
        const d = (positions[3 * j] - positions[3 * i]) ** 2 + (positions[3 * j + 1] - positions[3 * i + 1]) ** 2;
        if (j === i || d >= nearD[k - 1]) {
            continue;
        }
        let at = k - 1;
        while (at > 0 && nearD[at - 1] > d) {
            nearD[at] = nearD[at - 1];
            nearC[at] = nearC[at - 1];
            at -= 1;
        }
        nearD[at] = d;
        nearC[at] = community[j];
    }
}

/**
 * The community purity of a drawing: over `samples` seeded nodes, the mean share of each one's k nearest drawn nodes
 * (Euclidean over x and y) in its own community. Brute force, O(samples x n).
 * @param positions - x, y, z per node
 * @param community - the community of each node
 * @param samples - how many nodes to sample
 * @param k - the neighbors per sampled node
 * @returns the purity in [0, 1]
 */
export function communityPurity(
    positions: Float32Array,
    community: ArrayLike<number>,
    samples = PURITY_SAMPLES,
    k = PURITY_K,
): number {
    const n = community.length;
    const random = makeRandom(1910);
    const nearD = new Float64Array(k);
    const nearC = new Int32Array(k);
    let total = 0;
    for (let s = 0; s < samples; s++) {
        const i = Math.floor(random() * n);
        nearestCommunities(positions, community, i, nearD, nearC);
        let same = 0;
        for (let t = 0; t < k; t++) {
            same += nearC[t] === community[i] ? 1 : 0;
        }
        total += same / k;
    }
    return total / samples;
}

/**
 * Lays the graph out and prints the progress lines.
 * @returns the process exit code
 */
async function main(): Promise<number> {
    const args = parseLayoutProgressArgs(process.argv.slice(2));
    const groups = Math.min(100, Math.floor(args.nodes / 10));
    const size = Math.floor(args.nodes / groups);
    const degree = (2 * args.edges) / (groups * size);
    const g = plantedPartitionGraph({
        groups,
        groupSize: size,
        pIn: Math.min(1, (0.8 * degree) / (size - 1)),
        pOut: (0.2 * degree) / (groups * size - size),
        seed: 42,
    });
    const community = g.nodeColumns?.community as ArrayLike<number>;
    const n = g.nodeCount;
    const snapshot = fromEdgeArrays({ directed: false, nodeCount: n, src: g.src, dst: g.dst }, {});
    const positions = new Float32Array(3 * n);
    const random = makeRandom(7);
    const side = 4 * Math.sqrt(n);
    for (let i = 0; i < n; i++) {
        positions[3 * i] = (random() - 0.5) * side;
        positions[3 * i + 1] = (random() - 0.5) * side;
    }
    const ctx = await createNodeGpuContext({ adapter: process.env.GRAPHTY_GPU_ADAPTER, label: "layout-progress" });
    const sim = createSpringElectrical(ctx, {
        dim: 2,
        timeStep: args.timeStep,
        gravity: args.gravity ?? null,
        springCoefficient: args.springCoefficient ?? null,
        coolingIterations: args.coolingIterations,
    });
    try {
        console.log(
            `layout-progress: n=${n} m=${g.src.length} timeStep=${args.timeStep} gravity=${String(args.gravity ?? "scaled")} ` +
                `springCoefficient=${String(args.springCoefficient ?? "scaled")} coolingIterations=${String(args.coolingIterations)} adapter=${ctx.caps.vendor}/${ctx.caps.architecture}`,
        );
        console.log(`iteration=0 purity=${communityPurity(positions, community).toFixed(3)}`);
        sim.load(snapshot, positions);
        while (sim.iterationsDone < args.iterations && !sim.settled) {
            await sim.step(Math.min(args.every, args.iterations - sim.iterationsDone));
            await sim.flush();
            if (!positions.every((v) => Number.isFinite(v))) {
                console.error(`FAIL: a non-finite position after iteration ${sim.iterationsDone}`);
                return 1;
            }
            const { meanDisplacement: moved, rmsRadius } = sim.stats;
            console.log(
                `iteration=${sim.iterationsDone} purity=${communityPurity(positions, community).toFixed(3)} ` +
                    `clampShare=${(moved / args.timeStep).toFixed(3)} rmsRadius=${rmsRadius.toFixed(1)} settled=${String(sim.settled)}`,
            );
        }
        return 0;
    } finally {
        sim.dispose();
        ctx.release(snapshot);
        ctx.dispose();
    }
}

/** Runs main() and sets the exit code; an error is printed and exits 1. */
async function runMain(): Promise<void> {
    try {
        process.exitCode = await main();
    } catch (error: unknown) {
        console.error(error);
        process.exitCode = 1;
    }
}

// Run only as the entry script, never on import.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    // eslint-disable-next-line unicorn/prefer-top-level-await -- tsconfig module is ES2020, where tsc refuses top-level await (TS1378)
    void runMain();
}
