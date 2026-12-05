#!/usr/bin/env node
/**
 * bench:ab -- the paired benchmark of a pull request: the base commit against the candidate, on the same card, in
 * the same job, alternating.
 *
 * Why it exists: scripts/bench-compare.js compares a run against a baseline recorded on another day, on a card whose
 * SM clock drops to its idle state under sparse dispatches and drifts with temperature. Its thresholds (1.35x and
 * 2.5 ms) have to be that loose to stay quiet across that drift, so a 20-30 % slowdown passes, and a row under
 * 7.1 ms can more than double. Running both builds alternately removes the drift instead of tolerating it: whatever
 * the clock does to one round, it does to both builds of that round.
 *
 * What it does (run from webgpu-graph-algorithms, with the candidate already built):
 *   1. `git worktree add --detach` the base commit into a temporary directory, `pnpm install --frozen-lockfile` and
 *      build graph-format and this package there, then copy the candidate's benchmarks/harness.ts over the base's,
 *      so both builds are timed by the same instrument. The harness decides what happens around the timer (a garbage
 *      collection before each run or not, issue #7368), and that moves the GPU's idle time and clock: with each side
 *      on its own harness, the 32k exact-tier profiler row read 10 % slower against a release whose harness still
 *      collected before every run, while its wall row did not move (issue #8490); on an RTX 4070 SUPER the same
 *      pairing moved the small exact-tier wall rows to x0.6-0.9 with no change under src/, and back to x1.0 with one
 *      harness. The harness imports nothing from src/, so the base's own benchmark files run under it unchanged.
 *      Whether a row collects is still the row's own opt-in in each side's benchmark file, so the base also gets the
 *      candidate's choice row by row: the candidate's samples file records it per row, and the base runs with
 *      BENCH_AB_COLLECT_GARBAGE_ROWS naming a file of those choices. Without it a row opted in after the base was cut
 *      collected on one side only, and "bfs top-down at 1M/10M" read 18 % slower with identical GPU work (issue #9836).
 *   2. For R rounds, run `benchmarks/run.ts --no-save --runs N --samples-out <file>` once per build, candidate first in
 *      even rounds and base first in odd ones (ABBA), so a drift that is linear in time cancels. The candidate goes
 *      first in round 0 so its collection choices exist before the base's first run.
 *   3. Per row (group/name) and round, take the log of candidate minimum over base minimum (the minimum, because
 *      interference only ever makes a sample slower -- bench-compare.js's header has the argument). Report the
 *      geometric-mean ratio with a two-sided 95 % Student t interval over the rounds.
 *   4. A row is a REGRESSION when the LOWER bound of that interval is above the threshold (default 1.08): the data
 *      say, with 97.5 % confidence, that the candidate is at least 8 % slower. A row on one side only is "new" or
 *      "removed" and never fails. Any regression exits 1.
 *
 * Why 1.08: the interval already absorbs the noise that is left after pairing, so the threshold only has to cover what
 * pairing cannot see (a difference in memory layout or JIT state between two processes of the same code). The issue
 * that asked for this mode set the target at a 15 % slowdown; 1.08 sits halfway between no change and that.
 * test/bench-ab.test.ts proves on synthetic sub-millisecond samples with shared drift and idle-clock outliers that a
 * 15 % slowdown is flagged and an identical build passes.
 *
 * Usage:
 *   pnpm run bench:ab --base <rev> [--rounds 4] [--runs 5] [--threshold 1.08] [group ...]
 * With no groups every group runs. The base worktree is removed at the end, whatever happened.
 */

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The lower-bound factor above which a row is a regression (see the header). */
export const DEFAULT_THRESHOLD = 1.08;

/** The measuring instrument both sides run under: always the candidate's copy (see the header, step 1). */
const HARNESS = join("benchmarks", "harness.ts");

/** The harness's variable naming the file of the candidate's per-row collection choices (benchmarks/harness.ts). */
const COLLECT_GARBAGE_ROWS_ENV = "BENCH_AB_COLLECT_GARBAGE_ROWS";

/**
 * The candidate's per-row choice of a garbage collection before each timed run, for the base to follow.
 * @param {readonly import("./bench-ab.js").AbSample[]} samples - one candidate run's samples file
 * @returns {Record<string, boolean>} "group/name" to whether the candidate collected; rows that do not say are left out
 */
export function collectGarbageRows(samples) {
    /** @type {Record<string, boolean>} */
    const rows = {};
    for (const row of samples) {
        if (row.collectGarbage !== undefined) {
            rows[`${row.group}/${row.name}`] = row.collectGarbage;
        }
    }
    return rows;
}

/** Two-sided 95 % Student t quantiles (0.975) for 1..30 degrees of freedom; beyond 30 the normal 1.96. */
const T975 = [
    12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11,
    2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
];

/**
 * The per-round minimum of each row, per side, keyed by group/name in first-seen order.
 * @param {readonly import("./bench-ab.js").AbRound[]} rounds - the samples of every round
 * @returns {Map<string, { base: number[], candidate: number[] }>} the minima
 */
function roundMinima(rounds) {
    /** @type {Map<string, { base: number[], candidate: number[] }>} */
    const rows = new Map();
    for (const round of rounds) {
        for (const side of /** @type {const} */ (["base", "candidate"])) {
            for (const row of round[side]) {
                const key = `${row.group}/${row.name}`;
                const entry = rows.get(key) ?? { base: [], candidate: [] };
                entry[side].push(Math.min(...row.samples));
                rows.set(key, entry);
            }
        }
    }
    return rows;
}

/**
 * Compares the rounds of a paired run, row by row.
 * @param {readonly import("./bench-ab.js").AbRound[]} rounds - the samples of every round
 * @param {{ threshold?: number }} [options] - threshold: the lower-bound factor of a regression
 * @returns {import("./bench-ab.js").AbRow[]} one row per group/name, base order first, then rows new in the candidate
 */
export function compareRounds(rounds, options = {}) {
    const threshold = options.threshold ?? DEFAULT_THRESHOLD;
    const rows = roundMinima(rounds);
    const out = [];
    for (const [key, { base, candidate }] of rows) {
        if (candidate.length === 0 || base.length === 0) {
            out.push({
                key,
                status: candidate.length === 0 ? "removed" : "new",
                ratio: Number.NaN,
                low: Number.NaN,
                high: Number.NaN,
            });
            continue;
        }
        const n = Math.min(base.length, candidate.length);
        const logs = Array.from({ length: n }, (_, i) => Math.log(candidate[i] / base[i]));
        const mean = logs.reduce((a, b) => a + b, 0) / n;
        if (n < 2) {
            out.push({ key, status: "too few rounds", ratio: Math.exp(mean), low: Number.NaN, high: Number.NaN });
            continue;
        }
        const variance = logs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
        const half = (T975[n - 2] ?? 1.96) * Math.sqrt(variance / n);
        const low = Math.exp(mean - half);
        out.push({
            key,
            status: low > threshold ? "REGRESSION" : "ok",
            ratio: Math.exp(mean),
            low,
            high: Math.exp(mean + half),
        });
    }
    return out;
}

/**
 * Runs a command and throws when it fails.
 * @param {string} cmd - the program
 * @param {readonly string[]} args - its arguments
 * @param {string} cwd - where to run it
 * @param {Record<string, string>} [extra] - extra environment variables
 */
function run(cmd, args, cwd, extra = {}) {
    console.log(`\n$ (${cwd}) ${cmd} ${args.join(" ")}`);
    const result = spawnSync(cmd, args, { cwd, stdio: "inherit", env: { ...process.env, HUSKY: "0", ...extra } });
    if (result.status !== 0) {
        throw new Error(`${cmd} ${args.join(" ")} exited ${String(result.status ?? result.signal)}`);
    }
}

/**
 * Parses the command line.
 * @param {readonly string[]} argv - process.argv.slice(2)
 * @returns {{ base: string, rounds: number, runs: number, threshold: number, groups: string[] }} the options
 */
function parseArgs(argv) {
    const opts = { base: "", rounds: 4, runs: 5, threshold: DEFAULT_THRESHOLD, groups: /** @type {string[]} */ ([]) };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const value = argv[i + 1];
        if (a === "--") {
            continue;
        } else if (a === "--base") {
            opts.base = value ?? "";
            i += 1;
        } else if (a === "--rounds" || a === "--runs" || a === "--threshold") {
            const n = Number(value);
            if (!(n > 0) || (a !== "--threshold" && !Number.isInteger(n))) {
                throw new Error(`${a} expects a positive number, got ${String(value)}`);
            }
            opts[/** @type {"rounds" | "runs" | "threshold"} */ (a.slice(2))] = n;
            i += 1;
        } else if (a.startsWith("--")) {
            throw new Error(`unknown option ${a}; known: --base REV --rounds N --runs N --threshold F`);
        } else {
            opts.groups.push(a);
        }
    }
    if (opts.base === "") {
        throw new Error("--base <rev> is required");
    }
    if (opts.rounds < 2) {
        throw new Error("--rounds must be at least 2: one round has no interval");
    }
    return opts;
}

/**
 * Runs one side's benchmarks once and reads its samples.
 * @param {string} cwd - the side's package directory
 * @param {{ runs: number, groups: string[] }} opts - the timed runs per row and the groups
 * @param {string} file - where the samples go
 * @param {Record<string, string>} extra - extra environment variables
 * @param {string} label - the round and side, for the error
 * @returns {import("./bench-ab.js").AbSample[]} the samples
 */
function runSide(cwd, opts, file, extra, label) {
    const args = ["exec", "tsx", "benchmarks/run.ts", "--no-save", "--runs", String(opts.runs)];
    run("pnpm", [...args, "--samples-out", file, ...opts.groups], cwd, extra);
    if (!existsSync(file)) {
        throw new Error(`${label}: no samples written (a software adapter times nothing)`);
    }
    return JSON.parse(readFileSync(file, "utf8"));
}

/**
 * Runs the paired benchmark and prints the table.
 * @param {readonly string[]} argv - process.argv.slice(2)
 * @returns {number} the exit code
 */
function main(argv) {
    const opts = parseArgs(argv);
    const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const git = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: packageDir, encoding: "utf8" });
    const repo = git.stdout.trim();
    const scratch = mkdtempSync(join(tmpdir(), "bench-ab-"));
    const baseRepo = join(scratch, "base");
    try {
        run("git", ["worktree", "add", "--detach", baseRepo, opts.base], repo);
        run("pnpm", ["install", "--frozen-lockfile"], baseRepo);
        run(
            "pnpm",
            ["exec", "nx", "run-many", "-t", "build", "--projects=graph-format,webgpu-graph-algorithms"],
            baseRepo,
        );
        const sides = { base: join(baseRepo, relative(repo, packageDir)), candidate: packageDir };
        copyFileSync(join(packageDir, HARNESS), join(sides.base, HARNESS));
        const choices = join(scratch, "collect-garbage-rows.json");
        const rounds = [];
        for (let r = 0; r < opts.rounds; r++) {
            const order = r % 2 === 0 ? ["candidate", "base"] : ["base", "candidate"];
            /** @type {Record<string, import("./bench-ab.js").AbSample[]>} */
            const round = {};
            for (const side of order) {
                const file = join(scratch, `${side}-${String(r)}.json`);
                const extra = side === "base" ? { [COLLECT_GARBAGE_ROWS_ENV]: choices } : {};
                const cwd = sides[/** @type {"base"} */ (side)];
                round[side] = runSide(cwd, opts, file, extra, `round ${String(r)} ${side}`);
                if (side === "candidate") {
                    writeFileSync(choices, JSON.stringify(collectGarbageRows(round[side])));
                }
            }
            rounds.push({ base: round.base, candidate: round.candidate });
        }
        const rows = compareRounds(rounds, { threshold: opts.threshold });
        const width = Math.max(3, ...rows.map((r) => r.key.length));
        const f = (/** @type {number} */ x) => (Number.isNaN(x) ? "-" : `x${x.toFixed(3)}`).padStart(8);
        console.log(
            `\nbase ${opts.base}, ${String(opts.rounds)} ABBA rounds of ${String(opts.runs)} runs, flag above x${String(opts.threshold)}`,
        );
        console.log(
            `${"row".padEnd(width)}  ${"ratio".padStart(8)}  ${"95% low".padStart(8)}  ${"95% high".padStart(8)}  status`,
        );
        for (const row of rows) {
            console.log(`${row.key.padEnd(width)}  ${f(row.ratio)}  ${f(row.low)}  ${f(row.high)}  ${row.status}`);
        }
        return rows.some((r) => r.status === "REGRESSION") ? 1 : 0;
    } finally {
        spawnSync("git", ["worktree", "remove", "--force", baseRepo], { cwd: repo, stdio: "inherit" });
        rmSync(scratch, { recursive: true, force: true });
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    try {
        process.exitCode = main(process.argv.slice(2));
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    }
}
