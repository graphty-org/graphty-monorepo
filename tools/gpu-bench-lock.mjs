/**
 * gpu-bench-lock.mjs -- the machine-wide GPU benchmark lock, taken in arrival order, with a bounded wait, a cap
 * on each hold and a visible queue (issue #10342).
 *
 *   node tools/gpu-bench-lock.mjs [--wait <minutes>] [--cap <minutes>] <command...>
 *   node tools/gpu-bench-lock.mjs status
 *
 * GPU timing runs share one NVIDIA card, so they take turns on one lock file, <main checkout>/tmp/cosmos-impl/
 * gpu-bench.lock (GPU_BENCH_LOCK overrides). Plain `flock <lock> <cmd>` has no order, no limit on a hold and no
 * way to see who holds it: on 2026-11-27 it had 18 waiters and jobs waited for hours. This wrapper:
 *
 *  - Queues in arrival order: a ticket per run in <main checkout>/tmp/gpubench-slots (GRAPHTY_GPUBENCH_SLOTS_DIR
 *    overrides; tools/test-slots.mjs's ticket queue with one slot), holding the run's pid, command and since when.
 *    A ticket whose process is gone is removed by the next run that looks.
 *  - Then takes the same flock, so a run started with plain `flock <lock> ...` still excludes it and is excluded.
 *    Those runs do not queue in order; `status` lists them from /proc/locks.
 *  - Waits at most --wait minutes (default 30) in all: past it, it prints LOCK-TIMEOUT and exits 75 without
 *    running the command.
 *  - Ends the command (SIGTERM to its process group, SIGKILL 10 s later) once it has held the lock for --cap minutes
 *    (default 20), prints CAP and exits 124. The cap is a runaway guard so one hold cannot keep the card for an
 *    hour, not a test timeout: a run that needs longer passes a larger --cap.
 *  - Keeps a lease while it holds: <lock>.lease names its pid, the flock pid, the command, since when and its cap,
 *    with a heartbeat rewritten every 30 s (issue #11252). A waiting run judges the holder stale when its lease
 *    lapses: the heartbeat stopped (the wrapper died or hung, its command still holding the flock) or the hold ran
 *    past its cap. A holder with no lease (a plain `flock` user) is stale once it has been seen holding for
 *    PLAIN_LEASE_MIN (30; GPU_BENCH_PLAIN_LEASE_MIN overrides), counted from the first time a run or `status`
 *    saw it (<lock>.seen). A stale holder is never killed: the waiting run replaces the lock file with a new one,
 *    so it and later runs lock the new file while the old holder keeps the old one, and it appends a line naming
 *    the old holder and the reason to <lock>.log. Plain `flock` users already blocked on the old file stay blocked
 *    on it.
 *
 * Exit: the command's exit code, 75 on LOCK-TIMEOUT, 124 on CAP, 2 on a usage error.
 */
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { acquire, liveTickets, slotDir } from "./test-slots.mjs";

export const DEFAULT_WAIT_MIN = 30;
export const DEFAULT_CAP_MIN = 20;
export const LOCK_TIMEOUT_EXIT = 75;
export const CAP_EXIT = 124;
export const PLAIN_LEASE_MIN = 30;
const KILL_GRACE_MS = 10_000;
const POLL_MS = 1000;
const BEAT_MS = 30_000;
const BEAT_LAPSE_MS = 3 * BEAT_MS;

export const queueDir = () => slotDir("gpubench");
export const lockPath = () => process.env.GPU_BENCH_LOCK || join(dirname(queueDir()), "cosmos-impl/gpu-bench.lock");

const leasePath = (lock) => `${lock}.lease`;
const seenPath = (lock) => `${lock}.seen`;
export const takeoverLog = (lock = lockPath()) => `${lock}.log`;
const plainLeaseMs = () => Number(process.env.GPU_BENCH_PLAIN_LEASE_MIN || PLAIN_LEASE_MIN) * 60_000;

function readJson(file) {
    try {
        return JSON.parse(readFileSync(file, "utf8"));
    } catch {
        return null;
    }
}

const age = (ms) => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.round(ms / 60_000)}m`);

function cmdline(pid) {
    try {
        return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean).join(" ").slice(0, 160);
    } catch {
        return "?";
    }
}

// How long a process has run (/proc start time plus boot time), for the plain flock entries in `status`.
function ageOf(pid) {
    try {
        const ticks = Number(
            readFileSync(`/proc/${pid}/stat`, "utf8")
                .replace(/^.*\) /s, "")
                .split(" ")[19],
        );
        const boot = Number(/btime (\d+)/.exec(readFileSync("/proc/stat", "utf8"))[1]);
        return age(Date.now() - (boot * 1000 + ticks * 10));
    } catch {
        return "?";
    }
}

function parentOf(pid) {
    try {
        return Number(
            readFileSync(`/proc/${pid}/stat`, "utf8")
                .replace(/^.*\) /s, "")
                .split(" ")[1],
        );
    } catch {
        return null;
    }
}

/**
 * The processes holding and waiting on the lock's flock, from /proc/locks (Linux only).
 * @param lock the lock file
 * @returns `{ holder, waiters }` pids; empty when the file or /proc/locks is missing
 */
export function flockUsers(lock = lockPath()) {
    let ino;
    let text;
    try {
        ino = statSync(lock).ino;
        text = readFileSync("/proc/locks", "utf8");
    } catch {
        return { holder: null, waiters: [] };
    }
    let holder = null;
    const waiters = [];
    for (const line of text.split("\n")) {
        const m = /^\d+:\s+(->\s+)?FLOCK\s+\S+\s+\S+\s+(\d+)\s+[\da-f]+:[\da-f]+:(\d+)\s/.exec(line);
        if (!m || Number(m[3]) !== ino) continue;
        if (m[1]) waiters.push(Number(m[2]));
        else holder = Number(m[2]);
    }
    return { holder, waiters };
}

/**
 * Why the lock's holder is stale, or null while its lease holds.
 * @param o what is known of the holder
 * @param o.holder the pid holding the flock, from /proc/locks
 * @param o.lease the wrapper's lease `{ pid, holder, since, capMs, beat }`, or null
 * @param o.seen when a run first saw this holder `{ pid, first }`, or null
 * @param o.now the time
 * @param o.plainMs how long a holder with no lease may hold
 * @returns the reason, or null
 */
export function staleReason({ holder, lease, seen, now = Date.now(), plainMs = plainLeaseMs() }) {
    if (!holder) return null;
    if (lease?.holder === holder) {
        if (now - lease.beat > BEAT_LAPSE_MS)
            return `its wrapper (pid ${lease.pid}) stopped its heartbeat ${age(now - lease.beat)} ago`;
        if (now - lease.since > lease.capMs + KILL_GRACE_MS + BEAT_LAPSE_MS)
            return `held ${age(now - lease.since)}, past its ${age(lease.capMs)} cap`;
        return null;
    }
    if (seen?.pid === holder && now - seen.first > plainMs)
        return `no lease, seen holding for ${age(now - seen.first)} (plain holders get ${age(plainMs)})`;
    return null;
}

/**
 * The holder and why it is stale; records when this holder was first seen.
 * @param lock the lock file
 * @returns `{ holder, reason }`
 */
export function holderState(lock = lockPath()) {
    const { holder } = flockUsers(lock);
    if (!holder) return { holder, reason: null };
    let seen = readJson(seenPath(lock));
    if (seen?.pid !== holder) {
        seen = { pid: holder, first: Date.now() };
        try {
            writeFileSync(seenPath(lock), JSON.stringify(seen));
        } catch {
            // no directory: nothing to record
        }
    }
    return { holder, reason: staleReason({ holder, lease: readJson(leasePath(lock)), seen }) };
}

/**
 * Takes the lock over from a stale holder without touching its process: replaces the lock file, so the next
 * flock locks a new file, and logs the old holder and the reason.
 * @param lock the lock file
 * @param holder the stale holder's pid
 * @param reason why it is stale
 * @param label the command taking over
 * @returns the logged line
 */
export function takeOver(lock, holder, reason, label) {
    const line = `${new Date().toISOString()} took the lock over from pid ${holder} (${cmdline(holder)}): ${reason}; now: ${label}`;
    rmSync(lock, { force: true });
    rmSync(seenPath(lock), { force: true });
    rmSync(leasePath(lock), { force: true });
    try {
        writeFileSync(lock, "", { flag: "wx" });
    } catch {
        // a plain flock created it first: fine, it is the new file
    }
    appendFileSync(takeoverLog(lock), `${line}\n`);
    return line;
}

/**
 * `status`: the holder and the queue.
 * @param dir the ticket directory
 * @param lock the lock file
 * @returns lines
 */
export function statusLines(dir = queueDir(), lock = lockPath()) {
    let tickets = [];
    try {
        tickets = liveTickets(dir);
    } catch {
        // no directory yet: nobody queued
    }
    const { holder, waiters } = flockUsers(lock);
    const { reason } = holderState(lock);
    const holderParent = holder && parentOf(holder);
    const ours = new Set(tickets.map((t) => t.pid));
    const lines = [`gpu bench lock: ${lock}`];
    tickets.forEach((t, i) => {
        let state = `waits ${i}`;
        if (t.pid === holderParent) state = "holds";
        else if (i === 0) state = "next (waits on the flock)";
        lines.push(`${state}: pid ${t.pid} ${t.label} (${age(Date.now() - t.since)})`);
    });
    if (holder && !ours.has(holderParent))
        lines.push(`holds (plain flock): pid ${holder} (${ageOf(holder)}) ${cmdline(holder)}`);
    const plain = waiters.filter((p) => !ours.has(parentOf(p)));
    for (const p of plain) lines.push(`waits (plain flock, no order): pid ${p} (${ageOf(p)}) ${cmdline(p)}`);
    if (reason) lines.push(`stale holder: ${reason}; the next run through this wrapper takes the lock over`);
    if (lines.length === 1) lines.push("free: nobody holds or waits");
    return lines;
}

/**
 * Reads `[--wait m] [--cap m] <command...>`.
 * @param argv the arguments after the script
 * @returns `{ waitMin, capMin, cmd }`, or null on a usage error
 */
export function parseArgs(argv) {
    const out = { waitMin: DEFAULT_WAIT_MIN, capMin: DEFAULT_CAP_MIN, cmd: [] };
    let i = 0;
    for (; i < argv.length && argv[i].startsWith("--"); i += 2) {
        const key = { "--wait": "waitMin", "--cap": "capMin" }[argv[i]];
        const n = Number(argv[i + 1]);
        if (!key || Number.isNaN(n) || n <= 0) return null;
        out[key] = n;
    }
    out.cmd = argv.slice(i);
    return out.cmd.length ? out : null;
}

async function run({ waitMin, capMin, cmd }) {
    const say = (line) => process.stderr.write(`gpu-bench-lock: ${line}\n`);
    const deadline = Date.now() + waitMin * 60_000;
    const label = cmd.join(" ").slice(0, 200);
    const timedOut = () => {
        say(`LOCK-TIMEOUT after ${waitMin} min waiting; not run: ${label}. \`node tools/gpu-bench-lock.mjs status\``);
        process.exit(LOCK_TIMEOUT_EXIT);
    };
    const waitTimer = setTimeout(timedOut, waitMin * 60_000);
    const release = await acquire({
        label,
        dir: queueDir(),
        slots: 1,
        env: {},
        kind: "gpu-bench",
        poll: POLL_MS,
        log: () => say("queued behind another GPU timing run; `node tools/gpu-bench-lock.mjs status` shows the line"),
        idle: null,
    });
    clearTimeout(waitTimer);
    process.on("exit", (code) => release(code));
    // flock holds the lock on an fd every process under it inherits; fd 3 tells us the moment it is taken.
    // flock -n fails at once on a held lock, so the run polls, judging the holder's lease between tries.
    const script = 'echo held >&3; exec 3>&-; exec "$@"';
    const lock = lockPath();
    let child = null;
    const killGroup = (signal) => {
        try {
            if (child) process.kill(-child.pid, signal);
        } catch {
            // already gone
        }
    };
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
        process.on(sig, () => {
            killGroup("SIGTERM");
            process.exit(143);
        });
    }
    const hold = (onHeld) => {
        const flock = spawn("flock", ["-n", "-E", String(LOCK_TIMEOUT_EXIT), lock, "sh", "-c", script, "sh", ...cmd], {
            stdio: ["inherit", "inherit", "inherit", "pipe"],
            detached: true,
        });
        child = flock;
        let held = false;
        flock.stdio[3].once("data", () => {
            held = true;
            onHeld(flock);
        });
        flock.on("error", (err) => {
            say(err.message);
            process.exit(127);
        });
        return new Promise((resolve) => flock.on("exit", (code, signal) => resolve({ held, code, signal })));
    };
    let capped = false;
    const onHeld = (flock) => {
        const lease = { pid: process.pid, holder: flock.pid, label, since: Date.now(), capMs: capMin * 60_000 };
        const beat = () => {
            try {
                writeFileSync(leasePath(lock), JSON.stringify({ ...lease, beat: Date.now() }));
            } catch {
                // the lock's directory went away: nothing to judge us by
            }
        };
        beat();
        setInterval(beat, BEAT_MS).unref();
        process.on("exit", () => {
            if (readJson(leasePath(lock))?.pid === process.pid) rmSync(leasePath(lock), { force: true });
        });
        setTimeout(() => {
            capped = true;
            say(`CAP: held the lock for ${capMin} min, ending: ${label}. Pass --cap <minutes> for a longer run.`);
            killGroup("SIGTERM");
            setTimeout(() => killGroup("SIGKILL"), KILL_GRACE_MS).unref();
        }, capMin * 60_000).unref();
    };
    for (;;) {
        const { held, code, signal } = await hold(onHeld);
        if (capped) process.exit(CAP_EXIT);
        if (held || code !== LOCK_TIMEOUT_EXIT) process.exit(code ?? 128 + (signal === "SIGKILL" ? 9 : 15));
        if (Date.now() >= deadline) timedOut();
        const { holder, reason } = holderState(lock);
        if (reason) say(takeOver(lock, holder, reason, label));
        else await new Promise((r) => setTimeout(r, POLL_MS));
    }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
const cliArgs = process.argv.slice(2);
if (isMain && cliArgs[0] === "status") {
    for (const line of statusLines()) console.log(line);
} else if (isMain) {
    const args = parseArgs(cliArgs);
    if (!args) {
        console.error(
            "usage: node tools/gpu-bench-lock.mjs [--wait <minutes>] [--cap <minutes>] <command...> | status",
        );
        process.exit(2);
    }
    await run(args);
}
