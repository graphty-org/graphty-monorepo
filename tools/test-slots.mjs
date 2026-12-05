/**
 * test-slots.mjs -- a machine-wide limit on how many test runs execute at once (issue #1316).
 *
 * Several sessions share one dev machine, each running test suites of its own, so the machine ran two to four times more test
 * work than it has cores and tests whose own work is a large part of their time limit failed at
 * random. Every vitest run therefore takes one of GRAPHTY_TEST_SLOTS slots before its tests start
 * (default: one per 8 of the machine's cores, at least 2 -- 4 on a 32-thread machine, whatever CPU
 * affinity the asking process has, so every run counts the same slots) and gives it back when it ends. A browser run and a Node run count the same. A Node run would fork one worker per
 * core by default, so four of them side by side asked for about 130 cores' work (load average 130
 * on 2026-10-12) and CPU-bound tests ran past their time limits; every Node run therefore gets at
 * most its share of the cores, workerShare() = cores / slots (8 on a 32-thread machine with 4
 * slots), never more than the cores it may use (1 under `taskset -c 0`), as its maxWorkers. A browser run is not lighter: Vitest opens
 * min(12, cores - 1) pages at once unless the project sets maxWorkers, and one page drawing a real
 * graphty-element through SwiftShader keeps about 1.75 cores busy, so an uncapped run on this
 * 32-thread machine asked for about 21 cores. Every browser project that runs files in parallel
 * therefore sets maxWorkers: 3 (what a 4-core CI runner gets), about 5 cores per run.
 *
 * How it is taken:
 *  - As a vitest globalSetup: every package's vitest config lists this file, so every `vitest run`
 *    in every package waits for a slot without anyone remembering to. Watch mode (an interactive
 *    developer) does not take one.
 *  - As a command wrapper: `node tools/test-slots.mjs <command...>` holds one slot for the whole
 *    command, so a command's several vitest runs
 *    share one slot and its wait does not count against its time limit.
 *  - In process: a script that runs tests under a time limit of its own (webgpu-graph-algorithms'
 *    scripts/run-browser-project.js) awaits acquire() before it starts the clock and passes HELD on.
 *
 * The GPU slot: `node tools/test-slots.mjs --gpu <command...>` holds the one machine-wide GPU slot
 * (<main checkout>/tmp/gpu-slots; this machine has one NVIDIA card) for the whole command INSTEAD of
 * a test slot, and marks the command's environment HELD so its vitest runs take no test slot either.
 * A run on the NVIDIA card goes that way, beside the CPU test shards: it waits on the card for most
 * of its run and uses under one core, so it should not keep a CPU test slot from them.
 *
 * The lint slot: `node tools/test-slots.mjs --lint <command...>` holds the one machine-wide lint slot
 * (<main checkout>/tmp/lint-slots) in its own queue, beside the test slots. graphty-element's lint
 * target runs its eslint under it (#5904): that eslint holds 6 to 7 GB (3.4 GB per worker), usually the
 * most of anything on this machine, and once available memory falls to about 8 GB a process on the host
 * sends SIGTERM to the largest process in this container. A probe caught it on 2026-11-05: si_pid 0 (outside
 * this PID namespace), si_uid 61876, SI_USER, with no kernel OOM kill. Four eslints from different worktrees
 * held 16 GB at that moment, the largest share of any kind of process. Its own queue, not a test slot, so a
 * lint of about two minutes never waits behind a test run of an hour.
 *
 * Mechanism: a directory of tickets (<main checkout>/tmp/test-slots, shared by every worktree), one
 * per run, named by arrival time and pid. A run proceeds once its ticket is among the oldest
 * GRAPHTY_TEST_SLOTS live tickets, so runs start in arrival order. A ticket whose process is gone
 * (killed, crashed) is removed by the next run that looks, so a killed run never keeps its slot.
 *
 * It never deadlocks:
 *  - A run inside a run that holds a slot (a test that runs vitest, a shard's second vitest
 *    command) does not take another: it finds GRAPHTY_TEST_SLOT_HELD in its environment, or, on
 *    Linux, an ancestor process holding a ticket. Only a holder ever waits on nothing else.
 *  - A shard that needs a browser takes the browser slot (tools/with-browser.sh) BEFORE this
 *    one, and nothing holding a test slot ever waits for a browser slot, so the two never wait on
 *    each other.
 *  - The GPU slot holder takes no test slot (HELD), and nothing holding a test slot waits for the
 *    GPU slot (the gate starts its NVIDIA step outside any test slot), so those never wait on each
 *    other either.
 *  - A run inside a run that holds the GPU or lint slot does not wait for that slot again: the holder sets
 *    GRAPHTY_GPU_SLOT_HELD (GRAPHTY_LINT_SLOT_HELD) to its pid for everything it runs, and a nested
 *    `--gpu` (`--lint`) whose environment names a live holder, or whose ancestor holds the slot, runs at
 *    once (#11288). `status` names a waiter that runs under the holder of the slot it waits for as
 *    deadlocked (an older checkout's copy of this file, which other worktrees run, may still queue).
 *  - A run that needs the GPU slot and a browser slot takes the GPU slot first: tools/with-browser.sh
 *    runs a `test-slots.mjs --gpu` command as `test-slots.mjs --gpu with-browser.sh ...` (#10979). A `--gpu`
 *    run that starts deeper inside a browser slot (graphty/acceptance/run.mjs under with-browser.sh) lends that
 *    slot while it waits: it writes its pid to <browser slot>.gpuwait, and the GPU slot's holder may run its
 *    browser on the loan, so the holder never waits on a slot whose holder waits for it (#11579).
 *  - Liveness is a signal-0 check of the pid plus its start time from /proc, never pgrep (whose
 *    pattern matches its own command line).
 *
 * Two lanes, by the first character of the ticket name, so the names sort in priority order:
 *  - the ordinary lane (no prefix);
 *  - the low lane ("~"): a run with GRAPHTY_SLOT_PRIORITY=low (tools/low-priority.sh) queues behind every
 *    ordinary run.
 * A waiting run's place is the number of runs that hold a slot (marked `granted` in their tickets) plus its
 * index among the waiting tickets, so a run that holds a slot keeps it whatever lane arrives later.
 *
 * Off on GitHub Actions (GITHUB_ACTIONS=true: one job per runner, nothing to share) and when
 * GRAPHTY_TEST_SLOTS=0. Not keyed on CI: tools/run-tests.sh sets CI=true for every local shard.
 */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, constants, cpus, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { logWait } from "./wait-log.mjs";

/** Set in the environment of everything a slot holder runs, so a nested run takes no second slot. */
export const HELD = "GRAPHTY_TEST_SLOT_HELD";

/**
 * The variable a slot holder sets to its pid for everything it runs: GRAPHTY_TEST_SLOT_HELD (HELD),
 * GRAPHTY_GPU_SLOT_HELD, GRAPHTY_LINT_SLOT_HELD.
 * @param kind "test", "gpu" or "lint"
 * @returns the variable's name
 */
export const heldVar = (kind) => `GRAPHTY_${kind.toUpperCase()}_SLOT_HELD`;

/** How long a written `.count` holds: 2 hours, four 30-minute rounds that did not rewrite it. */
export const COUNT_MAX_AGE_MS = 2 * 60 * 60 * 1000;

/**
 * How many runs may hold a slot at once: GRAPHTY_TEST_SLOTS, else the whole number in the ticket
 * directory's `.count` file (tmp/test-slots/.count, shared by every worktree, so writing it changes the
 * limit for every run on the machine at once), else one per 8 cores (at least 2). A `.count` last written more
 * than COUNT_MAX_AGE_MS ago is ignored: only the rounds' memory checks rewrite it, so a raised count whose
 * writer stopped must not outlive the measurement behind it.
 * @param env the environment (GRAPHTY_TEST_SLOTS, GRAPHTY_TEST_SLOTS_DIR)
 * @param cores the machine's cores: cpus(), not availableParallelism(), which follows this process's CPU
 *   affinity, and every process must count the same slots (#6001)
 * @param now the time to judge the `.count` file's age against (milliseconds since the epoch)
 * @returns the slot count; 0 means no limit
 */
export function slotCount(env = process.env, cores = cpus().length, now = Date.now()) {
    let set = env.GRAPHTY_TEST_SLOTS;
    let from = "GRAPHTY_TEST_SLOTS";
    if (set === undefined || set === "") {
        from = join(env.GRAPHTY_TEST_SLOTS_DIR || slotDir("test"), ".count");
        try {
            set = now - statSync(from).mtimeMs > COUNT_MAX_AGE_MS ? "" : readFileSync(from, "utf8").trim();
        } catch {
            set = "";
        }
    }
    if (set === "") {
        return Math.max(2, Math.floor(cores / 8));
    }
    const n = Number(set);
    if (!Number.isInteger(n) || n < 0) {
        throw new Error(`${from} must be a whole number (0 turns the limit off), not "${set}"`);
    }
    return n;
}

/**
 * The limits `recount` steps the count by (#8053). One slot holder peaks at about 5 GB (a vitest run and its
 * Chromium; 2.2 to 5.1 GB per holder's process tree measured 2026-11-14, 21 GB for 4 on 2026-11-13), and a host
 * process is killed once available memory falls to about 8 GB, so the floor is 10 GB. A step up needs one more
 * slot's peak plus a 2 GB margin above the floor (17 GB); the step down sits under the ~12 GB a raised count is
 * expected to leave, so a normal round does not flip back. MemAvailable is read at one instant, while holders
 * may be below their peak, so a raise also subtracts what each holder has yet to grow (`slotGB` less its tree's
 * RSS now).
 */
export const STEP = { max: 6, slotGB: 5, floorGB: 10, upGB: 17, downGB: 11, upSome300: 1, downSome60: 5 };

/**
 * The next slot count, one step at a time between the default and STEP.max: up one when every slot is held, a
 * run waits, `upGB` is available and memory pressure is low; straight to the default under the floor; down one
 * under `downGB` or on sustained stalling; else unchanged.
 * @param m the measurement
 * @param m.count the count now
 * @param m.min the default count (one per 8 cores)
 * @param m.held runs holding a slot
 * @param m.waiting runs waiting for one
 * @param m.availGB MemAvailable in GB
 * @param m.some60 `some avg60` of /proc/pressure/memory
 * @param m.some300 `some avg300` of /proc/pressure/memory
 * @param m.growthGB what the holders have yet to grow to their `slotGB` peak, summed
 * @returns the count to write; never below the default, so a hand-written 0 or 2 is lifted to it
 */
export function nextCount({ count, min, held, waiting, availGB, some60, some300, growthGB = 0 }) {
    if (availGB < STEP.floorGB) return min;
    if (availGB < STEP.downGB || some60 > STEP.downSome60) return Math.max(min, count - 1);
    const roomy = availGB - growthGB >= STEP.upGB && some300 < STEP.upSome300;
    if (roomy && held >= count && waiting > 0) return Math.min(STEP.max, Math.max(min, count + 1));
    return Math.min(STEP.max, Math.max(min, count));
}

/**
 * `node tools/test-slots.mjs recount`: measures memory and the queue, writes the next count to `.count` (every
 * round rewrites it, so it never lapses while a round runs) and says why.
 * @param dir the ticket directory
 * @returns the line to print
 */
function recount(dir = slotDir()) {
    const min = Math.max(2, Math.floor(cpus().length / 8));
    const count = slotCount({ ...process.env, GRAPHTY_TEST_SLOTS: "" });
    mkdirSync(dir, { recursive: true });
    const live = liveTickets(dir);
    const granted = live.filter((t) => t.granted);
    const held = granted.length;
    const kb = Number(/MemAvailable:\s+(\d+)/.exec(readFileSync("/proc/meminfo", "utf8"))[1]);
    const some = readFileSync("/proc/pressure/memory", "utf8").split("\n")[0]; // "some avg10=.. avg60=.. avg300=.."
    const avg = (n) => Number(new RegExp(String.raw`avg${n}=([\d.]+)`).exec(some)[1]);
    const m = {
        count,
        min,
        held,
        waiting: live.length - held,
        availGB: kb / 1048576,
        some60: avg(60),
        some300: avg(300),
        growthGB: granted.reduce((sum, t) => sum + Math.max(0, STEP.slotGB - (treeRssGB(t.pid) ?? STEP.slotGB)), 0),
    };
    const next = nextCount(m);
    writeFileSync(join(dir, ".count"), `${next}\n`);
    return (
        `test-slots: count ${count} -> ${next} (held ${m.held}, waiting ${m.waiting}, ` +
        `${m.availGB.toFixed(1)} GB available, ${m.growthGB.toFixed(1)} GB still to grow, ` +
        `some avg60 ${m.some60}, avg300 ${m.some300})`
    );
}

/**
 * How many workers one Node vitest run may use: its share of the machine, so that `slotCount()`
 * runs side by side ask for about one worker per core between them instead of one per core each.
 * Every package's vitest config sets it as the root `maxWorkers`; a browser project's own
 * `maxWorkers: 3` (or `fileParallelism: false`) still applies to that project, and `--maxWorkers`
 * on the command line still overrides it.
 * @param env the environment (GITHUB_ACTIONS, GRAPHTY_TEST_SLOTS)
 * @param cores the machine's cores
 * @param usable the cores this process may use: a run pinned to one core gains nothing from more workers
 * @returns max(1, min(usable, floor(cores / slots))), or undefined (Vitest's own default) when slots are off
 */
export function workerShare(env = process.env, cores = cpus().length, usable = availableParallelism()) {
    const slots = env.GITHUB_ACTIONS === "true" ? 0 : slotCount(env, cores);
    return slots === 0 ? undefined : Math.max(1, Math.min(usable, Math.floor(cores / slots)));
}

/**
 * This run's own Vite cache directory, so runs side by side in one checkout never share one. Every
 * browser config sets `optimizeDeps.force`, so each run deletes and re-bundles its dependencies when it
 * starts; in one shared directory a second run starting deleted the chunks the first was still loading,
 * and the first run's next test file failed with "Failed to fetch dynamically imported module"
 * (issues #3319, #9956). With GRAPHTY_TEST_SHARD set it is that shard's directory; otherwise it is this
 * process's, and the directories of runs no longer alive are removed here (not on exit: vitest already
 * holds ten exit listeners, and an eleventh prints a MaxListenersExceededWarning). `force` re-bundles every run anyway, so a directory of its own costs nothing. Set it as a vitest
 * config's `cacheDir`, at the root and on every inline project that does not extend the root.
 * @param env the environment (GRAPHTY_TEST_SHARD)
 * @param pid this run's process
 * @returns node_modules/.vite/shard-<shard>, or the absolute path of node_modules/.vite/run-<pid>
 */
export function shardCacheDir(env = process.env, pid = process.pid) {
    if (env.GRAPHTY_TEST_SHARD) {
        return `node_modules/.vite/shard-${env.GRAPHTY_TEST_SHARD}`;
    }
    const parent = join(process.cwd(), "node_modules/.vite");
    let names = [];
    try {
        names = readdirSync(parent);
    } catch {
        // No cache yet.
    }
    for (const name of names) {
        const owner = /^run-(\d+)$/.exec(name)?.[1];
        if (owner !== undefined && !alive({ pid: Number(owner), start: null })) {
            rmSync(join(parent, name), { recursive: true, force: true });
        }
    }
    return join(parent, `run-${pid}`);
}

/**
 * The ticket directory: GRAPHTY_TEST_SLOTS_DIR (GRAPHTY_GPU_SLOTS_DIR, GRAPHTY_LINT_SLOTS_DIR for the
 * others), else the main checkout's tmp/test-slots (tmp/gpu-slots, tmp/lint-slots; every worktree shares
 * it), else one under the system temp directory.
 * @param kind "test", "gpu" or "lint"
 * @returns an absolute path
 */
export function slotDir(kind = "test") {
    const set = process.env[`GRAPHTY_${kind.toUpperCase()}_SLOTS_DIR`];
    if (set) {
        return set;
    }
    try {
        const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
            cwd: dirname(fileURLToPath(import.meta.url)),
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
        }).trim();
        return join(dirname(common), `tmp/${kind}-slots`);
    } catch {
        return join(tmpdir(), `graphty-${kind}-slots`);
    }
}

/**
 * A process's fields from /proc/<pid>/stat after the command name.
 * @param pid the process
 * @returns the fields, or null off Linux or once it is gone
 */
function statOf(pid) {
    try {
        return readFileSync(`/proc/${pid}/stat`, "utf8")
            .replace(/^.*\) /s, "")
            .split(" ");
    } catch {
        return null;
    }
}

/**
 * A process's start time, so a reused pid is not taken for the holder.
 * @param pid the process
 * @returns clock ticks since boot, or null
 */
const startOf = (pid) => statOf(pid)?.[19] ?? null;

const TICK_MS = 10; // /proc reports CPU time in clock ticks, 100 a second on Linux

/**
 * Sums one number over a process and every process under it.
 * @param pid the root of the tree
 * @param value the number from one process's stat fields (after the command name)
 * @returns the sum, or null off Linux or once the process is gone
 */
function treeSum(pid, value) {
    const self = statOf(pid);
    if (!self) return null;
    const kids = new Map();
    for (const entry of readdirSync("/proc")) {
        const stat = /^\d+$/.test(entry) ? statOf(entry) : null;
        if (stat) kids.set(Number(entry), stat);
    }
    let sum = 0;
    const seen = new Set();
    for (const queue = [[pid, self]]; queue.length;) {
        const [p, stat] = queue.pop();
        if (seen.has(p)) continue;
        seen.add(p);
        sum += value(stat);
        for (const [k, s] of kids) if (Number(s[1]) === p) queue.push([k, s]);
    }
    return sum;
}

/**
 * The CPU time a process and every process under it have used, the reaped children of each included.
 * @param pid the root of the tree
 * @returns milliseconds of CPU, or null off Linux or once the process is gone
 */
export function treeCpuMs(pid) {
    // utime, stime, cutime, cstime: fields 14 to 17 of the stat line, 11 to 14 after the command name
    const ticks = treeSum(pid, (s) => Number(s[11]) + Number(s[12]) + Number(s[13]) + Number(s[14]));
    return ticks === null ? null : ticks * TICK_MS;
}

/**
 * The resident memory of a process and every process under it (shared pages counted once per process, as the
 * per-slot peak in STEP was measured).
 * @param pid the root of the tree
 * @returns gigabytes, or null off Linux or once the process is gone
 */
function treeRssGB(pid) {
    // rss in pages: field 24 of the stat line, 21 after the command name
    const pages = treeSum(pid, (s) => Number(s[21]));
    return pages === null ? null : (pages * 4096) / 1024 ** 3;
}

/**
 * When a test slot holder counts as stalled. A run that is getting somewhere uses the CPU: vitest, its workers
 * and its browser all do. One that waits on something that will never come (a page that never loads, a server
 * that never answers) sits near zero, and no test guard ends it when it is not a guarded vitest test: a command
 * wrapped by this file, a benchmark, a script (#8041: a load-time benchmark held a slot for over 90 minutes at
 * 25 s of CPU while 9 to 13 runs queued). So a holder whose whole process tree uses under `cpuMs` of CPU in
 * `ms` gives its slot back and is told; the run is never killed, so a long run that is busy keeps its slot
 * however long it takes. Sampled every `every`.
 */
export const IDLE = { ms: 10 * 60_000, cpuMs: 10_000, every: 60_000, cpu: treeCpuMs };

/**
 * Tracks one holder's CPU use.
 * @param cpu reads the tree's CPU time so far (milliseconds, or null when it cannot be read)
 * @param since when the hold began (epoch milliseconds)
 * @param limits the limits of IDLE
 * @param limits.ms how long a stall lasts before it counts
 * @param limits.cpuMs the CPU time under which the tree counts as stalled
 * @returns sample(now): true once the tree has used under `cpuMs` of CPU for `ms`
 */
export function progressWatch(cpu, since, { ms, cpuMs }) {
    let mark = cpu() ?? 0;
    let busyAt = since;
    return (now) => {
        const used = cpu();
        if (used === null) return false;
        if (used - mark >= cpuMs) busyAt = now;
        // A child that exited before its parent reaped it takes its time out of the sum: start counting again.
        if (used - mark >= cpuMs || used < mark) mark = used;
        return now - busyAt >= ms;
    };
}

/**
 * Whether a ticket's process still runs.
 * @param ticket a parsed ticket
 * @returns true while its process (the same one, not a reuse of its pid) is alive
 */
function alive(ticket) {
    try {
        process.kill(ticket.pid, 0);
    } catch (err) {
        if (err.code === "ESRCH") {
            return false;
        }
    }
    const start = startOf(ticket.pid);
    return ticket.start === null || start === null || start === ticket.start;
}

// The machine (ENFILE) or this process (EMFILE) is out of file handles: transient, so a look at the
// tickets that fails with one is tried again instead of failing the run (issue #2558).
const NO_HANDLES = new Set(["ENFILE", "EMFILE"]);
const HANDLE_TRIES = 30;

/**
 * The live tickets, oldest first; tickets of dead processes are removed.
 * @param dir the ticket directory
 * @returns `{ name, pid, start, label, since }` per ticket
 */
export function liveTickets(dir) {
    const live = [];
    for (const name of readdirSync(dir)
        .filter((f) => !f.startsWith("."))
        .sort()) {
        let ticket;
        try {
            ticket = { name, ...JSON.parse(readFileSync(join(dir, name), "utf8")) };
        } catch (err) {
            if (NO_HANDLES.has(err.code)) {
                throw err; // skipping a ticket we could not open would misplace us in the queue
            }
            continue; // removed under us
        }
        if (alive(ticket)) {
            live.push(ticket);
        } else {
            rmSync(join(dir, name), { force: true });
        }
    }
    return live;
}

/**
 * The pids of a process's ancestors.
 * @param pid the process
 * @returns its ancestors (empty off Linux)
 */
function ancestors(pid) {
    const out = new Set();
    for (let p = Number(statOf(pid)?.[1]); p > 1 && !out.has(p); p = Number(statOf(p)?.[1])) {
        out.add(p);
    }
    return out;
}

const LOW = "~"; // sorts after the digits of an ordinary ticket

/**
 * A ticket's place in line: the tickets that hold a slot, plus its index among the waiting ones (sorted by
 * name: ordinary tickets, then the low lane, each by arrival).
 * @param live the live tickets, sorted
 * @param name this run's ticket
 * @returns 0 for the first, -1 when the ticket is gone
 */
export function placeInLine(live, name) {
    if (!live.some((t) => t.name === name)) return -1;
    const waiting = live.filter((t) => !t.granted || t.name === name);
    return live.length - waiting.length + waiting.findIndex((t) => t.name === name);
}

/**
 * The lane prefix of a new ticket.
 * @param env the run's environment
 * @returns "" or "~"
 */
export const laneOf = (env) => (env.GRAPHTY_SLOT_PRIORITY === "low" ? LOW : "");

const age = (ms) => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.round(ms / 60_000)}m`);

/**
 * Gives a test slot back once its holder stops using the CPU (IDLE), and tells the holder.
 * @param hold the hold
 * @param hold.release the hold's release (and its `free`)
 * @param hold.kind the slot's kind: only a test slot is watched
 * @param hold.pid the holding process
 * @param hold.granted when the slot was granted (epoch milliseconds)
 * @param hold.idle the limits and the CPU reader (IDLE)
 * @param hold.label what the run is
 * @param hold.what its package or shard family, for the wait log
 * @param hold.log where the line telling the holder goes
 * @param hold.waitLog records the early release
 * @returns the release, which also stops the watch
 */
function watchIdle({ release, kind, pid, granted, idle, label, what, log, waitLog }) {
    if (kind !== "test" || !idle) return release;
    const stalled = progressWatch(() => idle.cpu(pid), granted, idle);
    const timer = setInterval(() => {
        if (!stalled(Date.now())) return;
        clearInterval(timer);
        release.free();
        log(
            `test-slots: ${label} used under ${idle.cpuMs / 1000} s of CPU in ${idle.ms / 60_000} minutes, ` +
                `so it gave its test slot back to the runs waiting for one. It keeps running without a ` +
                `slot; if it is hung (a page that never loads, a wait on nothing), end it.`,
        );
        waitLog({ kind: "test-slot-idle", start: granted, waiter: label, extra: { what } });
    }, idle.every);
    timer.unref();
    const stop = (code) => {
        clearInterval(timer);
        release(code);
    };
    stop.free = () => {
        clearInterval(timer);
        release.free();
    };
    return stop;
}

/**
 * Wait for a slot.
 * @param options the run
 * @param options.label what the run is, for the waiting message of others
 * @param options.dir the ticket directory
 * @param options.slots the slot count (0: no limit)
 * @param options.pid the holding process
 * @param options.env its environment (HELD; heldVar(kind) names a holder this run runs under)
 * @param options.poll milliseconds between looks
 * @param options.log where the one waiting line goes
 * @param options.list reads the live tickets (a test replaces it)
 * @param options.kind "test", "gpu" or "lint", for the wait log (tools/wait-log.mjs)
 * @param options.waitLog records a wait that happened, and each hold when it ends (a test replaces it)
 * @param options.what what holds the slot, for the hold's log line: a package or a shard family
 * @param options.idle when a test slot holder counts as stalled and gives its slot back (IDLE; null: never)
 * @returns a function that gives the slot back and logs the hold, `<kind>-slot-held` with `what` and the exit
 *   code it is called with (an exit listener's); its `free` gives the slot back without logging, for a teardown
 *   that runs before the exit code is known. A no-op when no slot was taken.
 */
export async function acquire({
    label,
    dir = slotDir(),
    slots = slotCount(),
    pid = process.pid,
    env = process.env,
    poll = 2000,
    log = (line) => process.stderr.write(`${line}\n`),
    list = liveTickets,
    kind = "test",
    waitLog = logWait,
    what,
    idle = IDLE,
}) {
    const none = () => {};
    if (slots === 0 || env[HELD]) {
        return none;
    }
    let short = 0;
    // The tickets; while the file table is full, waits for a free handle, polling, HANDLE_TRIES times in a row.
    const look = async () => {
        for (;;) {
            try {
                const live = list(dir);
                short = 0;
                return live;
            } catch (err) {
                if (!NO_HANDLES.has(err.code) || ++short > HANDLE_TRIES) {
                    throw err;
                }
                if (short === 1) {
                    log(`test-slots: no free file handle (${err.code}) to read ${dir}; trying again every ${poll} ms`);
                }
                await new Promise((r) => setTimeout(r, poll));
            }
        }
    };
    mkdirSync(dir, { recursive: true });
    const mine = ancestors(pid).add(pid);
    // A holder named by the environment counts as an ancestor, so a nested run of the same kind never waits
    // on the slot its own holder has, even where /proc does not show the chain (#11288).
    if (Number(env[heldVar(kind)]) > 0) mine.add(Number(env[heldVar(kind)]));
    if ((await look()).some((t) => mine.has(t.pid))) {
        return none; // this process or one it runs under already holds a slot
    }
    const lane = laneOf(env);
    const name = `${lane}${String(Date.now()).padStart(15, "0")}-${String(pid).padStart(8, "0")}`;
    const tmp = join(dir, `.${name}`);
    const ticket = { pid, start: startOf(pid), label, since: Date.now() };
    const writeTicket = (fields) => {
        writeFileSync(tmp, JSON.stringify(fields));
        renameSync(tmp, join(dir, name)); // whole or not at all, for readers
    };
    writeTicket(ticket);
    const free = () => rmSync(join(dir, name), { force: true });
    const start = Date.now();
    let holders = null;
    for (;;) {
        const live = await look();
        const at = placeInLine(live, name);
        if (at === -1) {
            // Our ticket is gone (a cleanup removed the directory): queue again at the back.
            return acquire({ label, dir, slots, pid, env, poll, log, list, kind, waitLog, what, idle });
        }
        if (at < slots) {
            // Marked held: placeInLine counts a low ticket that holds a slot (ordinary ones ignore the mark).
            writeTicket({ ...ticket, granted: true });
            if (holders) waitLog({ kind: `${kind}-slot`, start, waiter: label, heldBy: holders });
            const granted = Date.now();
            let logged = false;
            // Every local test run is a slot hold: the health dashboard's Local runs page counts them (#4478).
            const release = (code) => {
                free();
                if (logged) return;
                logged = true;
                const exit = typeof code === "number" ? code : null;
                waitLog({ kind: `${kind}-slot-held`, start: granted, waiter: label, extra: { what, exit } });
            };
            release.free = free;
            // A test slot holder that stops using the CPU gives its slot back (#8041); the run itself goes on.
            return watchIdle({ release, kind, pid, granted, idle, label, what, log, waitLog });
        }
        if (!holders) {
            holders = live.slice(0, slots).map((t) => `pid ${t.pid} ${t.label} (${age(Date.now() - t.since)})`);
            log(
                `test-slots: waiting for one of ${slots} machine-wide test slots, ${at - slots} run(s) ahead; ` +
                    `held by: ${holders.join("; ")}. GRAPHTY_TEST_SLOTS sets the count.`,
            );
        }
        await new Promise((r) => setTimeout(r, poll));
    }
}

/**
 * What this process is, for the message other runs print while they wait.
 * @param argv its command
 * @returns the directory and the command, shortened
 */
function labelOf(argv) {
    const words = argv.map((a) => basename(a)).join(" ");
    const short = words.length > 100 ? words.slice(0, 97) + "..." : words;
    return `${basename(process.cwd())}: ${short}`;
}

/**
 * The package a vitest run belongs to: its directory's package.json name, without the @graphty/ scope.
 * @param [dir] the run's directory
 * @returns the name, or the directory's name
 */
export function packageName(dir = process.cwd()) {
    try {
        const name = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name;
        if (typeof name === "string" && name) return name.replace(/^@graphty\//, "");
    } catch {
        // no package.json: the directory names it
    }
    return basename(dir);
}

/**
 * What a wrapped command runs: the shard family of `bash tools/run-tests.sh [--command] <shard> ...`, else the
 * command's name.
 * @param argv the command
 * @returns the shard family or the command
 */
export function commandWhat(argv) {
    const at = argv.findIndex((a) => basename(a) === "run-tests.sh");
    const shard = at === -1 ? undefined : argv.slice(at + 1).find((a) => !a.startsWith("--"));
    return shard ? shard.replace(/-\d+$/, "") : basename(argv[0]);
}

/**
 * Whether slots are off here (GitHub Actions: one job per runner, nothing to share).
 * @returns true on GitHub Actions
 */
export const off = () => process.env.GITHUB_ACTIONS === "true";

/**
 * The vitest globalSetup: hold a slot for the run, give it back at teardown or exit.
 * @param project the vitest TestProject
 * @returns the teardown
 */
export default async function setup(project) {
    if (off() || project?.vitest?.config?.watch) {
        return undefined;
    }
    const release = await acquire({ label: labelOf(["vitest", ...process.argv.slice(2)]), what: packageName() });
    process.on("exit", release);
    process.env[HELD] = String(process.pid);
    return release.free ?? release;
}

/**
 * `node tools/test-slots.mjs status`: every live ticket, holding or waiting, with its lane. A waiter that runs
 * under a holder of the same slot is named as deadlocked: it waits for a slot its own ancestor keeps (#11288).
 * @param dir the ticket directory
 * @param slots the slot count to print
 * @returns lines
 */
export function statusLines(dir = slotDir(), slots = slotCount()) {
    const lane = (n) => (n[0] === LOW ? "low" : "ordinary");
    let tickets = [];
    try {
        tickets = liveTickets(dir);
    } catch {
        // no directory yet: nothing runs
    }
    const holders = tickets.filter((t) => t.granted);
    const deadlock = (t) => {
        if (t.granted) return "";
        const up = ancestors(t.pid);
        const h = holders.find((x) => up.has(x.pid));
        return h ? ` -- DEADLOCKED: it runs under pid ${h.pid}, which holds this slot` : "";
    };
    return [
        `slots: ${slots} in ${dir}`,
        ...tickets.map(
            (t) =>
                `${t.granted ? "holds" : "waits"} (${lane(t.name)}): pid ${t.pid} ${t.label} (${age(Date.now() - t.since)})${deadlock(t)}`,
        ),
    ];
}

/**
 * Waits for a slot; a GPU slot wait inside a browser slot held by an ancestor (BROWSER_SLOT_FILE, tools/with-browser.sh)
 * lends that browser slot to the GPU slot's holder while it waits, by writing its pid to <slot>.gpuwait (#11579).
 * @param gpu whether the wait is for the GPU slot
 * @param take waits for the slot
 * @returns what take returns
 */
async function lendingBrowserSlot(gpu, take) {
    const slot = process.env.BROWSER_SLOT_FILE;
    let holder = Number.NaN;
    try {
        holder = Number(readFileSync(`${slot}.holder`, "utf8").split(" ")[0]);
    } catch {
        // no browser slot holder: nothing to lend
    }
    if (!gpu || process.env[heldVar("gpu")] || !ancestors(process.pid).has(holder)) return take();
    const mark = `${slot}.gpuwait`;
    const unmark = () => rmSync(mark, { force: true });
    writeFileSync(mark, String(process.pid));
    process.on("exit", unmark);
    try {
        return await take();
    } finally {
        unmark();
        process.off("exit", unmark);
    }
}

// The command wrapper: node tools/test-slots.mjs [--gpu | --lint] <command...>, or `status`
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    if (process.argv[2] === "status") {
        console.log(
            [
                ...statusLines(),
                ...statusLines(slotDir("gpu"), Math.min(1, slotCount())),
                ...statusLines(slotDir("lint"), Math.min(1, slotCount())),
            ].join("\n"),
        );
        // The GPU bench lock's holder and queue too (tools/gpu-bench-lock.mjs, #10342); its own process, so a
        // failure there never hides the slots above.
        const gpu = join(dirname(fileURLToPath(import.meta.url)), "gpu-bench-lock.mjs");
        spawnSync(process.execPath, [gpu, "status"], { stdio: "inherit" });
        process.exit(0);
    }
    if (process.argv[2] === "recount") {
        console.log(recount());
        process.exit(0);
    }
    const single = { "--gpu": "gpu", "--lint": "lint" }[process.argv[2]];
    const [cmd, ...args] = process.argv.slice(single ? 3 : 2);
    if (!cmd) {
        console.error("usage: node tools/test-slots.mjs [--gpu | --lint] <command...> | status | recount");
        process.exit(2);
    }
    const label = labelOf([cmd, ...args]);
    // The GPU and lint slots are one thing each, not a share of the cores: one holder, whatever
    // GRAPHTY_TEST_SLOTS says (0 still turns every limit off), and HELD (a test slot) does not stand in for them;
    // only their own variable, heldVar(kind), set by a holder of the same slot, does.
    const take = single
        ? () =>
              acquire({
                  label,
                  dir: slotDir(single),
                  slots: Math.min(1, slotCount()),
                  env: { [heldVar(single)]: process.env[heldVar(single)] },
                  kind: single,
                  what: commandWhat([cmd, ...args]),
              })
        : () => acquire({ label, what: commandWhat([cmd, ...args]) });
    const release = off() ? () => {} : await lendingBrowserSlot(single === "gpu", take);
    process.on("exit", release);
    // A nested run that took no slot passes on the holder it runs under, so the variable always names the holder.
    const outer = single && !off() && process.env[heldVar(single)];
    const holder = outer && liveTickets(slotDir(single)).some((t) => t.pid === Number(outer)) ? outer : process.pid;
    const held = { [HELD]: String(process.pid), ...(single ? { [heldVar(single)]: String(holder) } : {}) };
    const child = spawn(cmd, args, { stdio: "inherit", env: { ...process.env, ...held } });
    child.on("error", (err) => {
        console.error(`test-slots: ${err.message}`);
        process.exit(127);
    });
    child.on("exit", (code, signal) => {
        if (signal) {
            // Said out loud: a shell would have printed "Terminated", and this is the only trace of why it ended.
            // The exit code also reaches the hold's line in tmp/waits.jsonl, which outlives the job's output.
            const exit = 128 + constants.signals[signal];
            console.error(`test-slots: ${basename(cmd)} was killed by ${signal} (exit ${exit})`);
            if (process.platform === "linux") {
                console.error(`test-slots: ${/MemAvailable:.*/.exec(readFileSync("/proc/meminfo", "utf8"))?.[0]}`);
            }
            process.exit(exit);
        }
        process.exit(code ?? 1);
    });
}
