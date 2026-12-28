#!/usr/bin/env node
// The issue-group ledger (design/ci/issue-grouping.md): which open issues are fixed together on one branch, why, and
// where each group is in its life. issue-round routes issues into groups with it and takes its jobs from it.
//
// The ledger is a local cache, tmp/issue-round/groups.json in the checkout that holds this tool (ISSUE_GROUPS_LEDGER
// overrides the path). It is not the record of truth for started work: the `pipeline-round:` markers on the issues
// are, and `check --fix` brings the ledger back in line with them and with each pull request's state. Proposed groups
// (nobody working on them yet) live only here and are re-judged by every free-queue scan.
//
//   seed <file> [--force]                  load a ledger file (the first ledger, or a rebuilt one)
//   show [<group>|<issue>] [--json]        one group, the group holding an issue, or the summary line
//   create <lead> [<n>:<test>[:<with>]...] --why <reason> [--files <path>...] [--class docs|tests|source]
//                                          a proposed group; tests are T1, T1-fold, T2, T3, T4, T5, T6; <with> is
//                                          the member the test holds against (the lead when left out)
//   add <group> <n> --test <T#> [--with <n>] [--class <c>] [--why <reason>]
//                                          a member for a proposed group, or a join to a ready branch (2 at most)
//   route <n> [--to <group> --test <T#> [--with <n>]] [--class <c>] [--why <reason>]
//                                          puts an issue where the target's state says: in it, waiting on it, in
//                                          its follow-up group, or in a new group of its own
//   import-scan [<free-queue.json>]        replaces the proposed groups with the free-queue scan's jobs
//   start <group> <branch> | ready <group> <sha> | freeze <group> <pr> | close <group> --merged|--unmerged
//   release <group> <n> --why <reason>     a member that turned out not to belong (never routed back there)
//   wait <n> --on <group|branch|#pr> [--x9 <sha>] [--due <ISO time>] --why <reason>
//                                          --due: past it the wait no longer holds the issue and check --fix ends it;
//                                          on a live wait with the same target, --due sets its due time and why
//   wait <n> --on <target> --end --why <reason>
//                                          ends a live wait (one nothing else will end)
//   archive                                moves groups closed or dissolved over 7 days ago to groups-archive.jsonl
//   compact                                archive, plus drops stale proposals, settled waits and old history
//   check [--fix] [--json]                 drift against GitHub: markers, labels, pull request states
//   jobs [--json]                          the jobs to start, from the ledger (issue-queue.mjs jobs while empty)
//   combine-plan [--link <a>:<b>:<T#>...] [--json]
//                                          families of ready, unopened branches that may be merged into one new
//                                          branch from master and opened as one pull request
//   metrics [--append] [--json]            throughput and guardrails over the last 7 days
//   folds-only <class> --issue <n> | --end the class's jobs hold only a lead and its T1 folds until issue <n> (its
//                                          second guardrail breach in a week) closes; check --fix ends it then
//   idle [--json]                          whether the issue-round session sits idle while jobs are startable
//                                          (exit 1 when it does: start jobs); writes idle.json beside the ledger
//
// Exit codes: 0 done, 1 refused (the reason is printed), 2 usage, 3 the ledger is busy (run it again).
import { execFileSync } from "node:child_process";
import {
    appendFileSync,
    mkdirSync,
    openSync,
    readFileSync,
    renameSync,
    unlinkSync,
    writeFileSync,
    closeSync,
} from "node:fs";
import { cpus, loadavg } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import {
    afterNote,
    blockHolds,
    claimsCommand,
    describe,
    familyBatches,
    fetchOpen,
    gh,
    ghAllowed,
    guardPaths,
    mainRoot,
    markOverlaps,
    queue,
    roundDir,
    runCli,
    trustedText,
} from "./issue-queue.mjs";
import { liveTickets, slotCount, slotDir } from "./test-slots.mjs";
import { syncWorkspace } from "./workspace-sync.mjs";

const REPO = "graphty-org/graphty-monorepo";
// Resolved from git's common directory (issue-queue.mjs mainRoot), so a copy of this tool run from elsewhere reads the
// main checkout's ledger.
const defaultLedger = () => join(roundDir(), "groups.json");

// The cap of a source group; docs and tests groups carry more (CAPS). Set from the 2026-11-16 measurement of
// first-run failures per class, lowered 2026-11-29 (#10646), 2026-11-30 (#10795) and 2026-12-10
// (#11940) on guardrail breaches (design/ci/issue-grouping.md section 1, "Size cap").
export const MAX_ISSUES = 2;
export const MAX_POINTS = 2;
// When each class's cap last changed: its guardrails count only pull requests opened since, so a cap is judged on
// its own data and a 7-day window of the old cap cannot breach again after the fix (#10795).
export const CAP_SINCE = { source: "2026-12-10T08:13:00Z" };
/** Risk classes, least risky first. A group's class is its riskiest member's. */
export const CLASSES = ["docs", "tests", "source"];
export const CAPS = {
    docs: { issues: 10, points: Infinity },
    tests: { issues: 8, points: 12 },
    source: { issues: MAX_ISSUES, points: MAX_POINTS },
};
export const MAX_JOINS = 2;
const HOUR = 3_600_000;
const ARCHIVE_AFTER_MS = 7 * 24 * HOUR;
const PROPOSED_TTL_MS = 24 * HOUR; // a proposal no scan has confirmed in a day is dropped; the next scan re-judges it
const SCAN_STALE_MS = 2 * HOUR;
const WAIT_LIMIT_MS = 24 * HOUR;
const RED_PR_IDLE_MS = 6 * HOUR;
const HISTORY_KEEP = 30;
const CLASS_GUARD_MIN = 10;
// Grouping by the rubric went live at this time; pull requests grouped before it are left out of the grouped stats.
const RUBRIC_LIVE = "2026-11-16T21:00:00Z";
const POINTS = { low: 1, medium: 2, high: 3 };
const TESTS = ["T1", "T1-fold", "T2", "T3", "T4", "T5", "T6"];
const LIVE = new Set(["proposed", "started", "ready", "frozen"]);
// Labels that keep an issue out of every group (rubric X3 owner-only, X7 tracker).
const OWNER_LABELS = ["needs-decision", "hold", "blocked", "ux-owner"];
const TRACKER_LABELS = ["tracking"];
const FOLLOW_UP_WAIT = /^(T[1-5]|X8)/;
const STATE_MARKER = /^pipeline-round: (taken|ready|opened|released|restarted)\b(.*)/;

/** A command refused for a reason the caller can act on (exit code 1). */
export class Refused extends Error {}

// ---------------------------------------------------------------------------------------------------------------
// The ledger file: read, and change under a lock with an atomic write.

/**
 * A ledger with no groups.
 * @returns the ledger
 */
export const emptyLedger = () => ({ builtAt: null, scannedAt: null, groups: [], waits: [], foldsOnly: {} });

/**
 * The ledger at a path. A missing file is an empty ledger; a file that does not parse is an error, never "no groups".
 * @param path the ledger file
 * @returns the ledger
 */
export function readLedger(path) {
    let text;
    try {
        text = readFileSync(path, "utf8");
    } catch (error) {
        if (error.code === "ENOENT") return emptyLedger();
        throw error;
    }
    const ledger = JSON.parse(text);
    if (!Array.isArray(ledger.groups)) throw new Error(`${path} has no groups list`);
    ledger.waits ??= [];
    ledger.foldsOnly ??= {};
    return ledger;
}

const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const alive = (pid) => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error.code === "EPERM";
    }
};

// Takes the lock file: O_EXCL create; a dead holder's lock is broken; a live holder is retried for about 2 s.
const acquire = (lock) => {
    let attempt = 0;
    for (;;) {
        try {
            return openSync(lock, "wx");
        } catch (error) {
            if (error.code !== "EEXIST") throw error;
        }
        const holder = lockHolder(lock);
        if (holder && !alive(holder)) breakLock(lock);
        else if (attempt++ >= 100) {
            throw Object.assign(new Error(`the ledger is busy (lock ${lock} held by ${holder})`), { busy: true });
        } else sleepMs(20);
    }
};

const lockHolder = (lock) => {
    try {
        return Number(readFileSync(lock, "utf8"));
    } catch {
        return 0; // the holder removed it between our open and our read
    }
};

const breakLock = (lock) => {
    try {
        unlinkSync(lock);
    } catch {
        // another process broke it first
    }
};

/**
 * Changes the ledger under an exclusive lock file and writes it atomically (a temporary file, then a rename). A lock
 * left by a dead process is broken; a live holder is retried for about two seconds, then the call fails with Busy.
 * @param path the ledger file
 * @param change `(ledger) => result`; it mutates the ledger it is given
 * @returns the change's result
 */
export function mutate(path, change) {
    mkdirSync(dirname(path), { recursive: true });
    const lock = `${path}.lock`;
    const fd = acquire(lock);
    try {
        writeFileSync(fd, String(process.pid));
        const ledger = readLedger(path);
        const result = change(ledger);
        const tmp = `${path}.${process.pid}.tmp`;
        writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`);
        renameSync(tmp, path);
        return result;
    } finally {
        closeSync(fd);
        unlinkSync(lock);
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Groups and their sizes.

const counted = (m) => !String(m.test).startsWith("X7");
export const isLive = (g) => LIVE.has(g.state);

/**
 * A group's size against the cap: trackers never count, a T1 fold counts no points.
 * @param group a group
 * @returns `{ issues, points }`
 */
export function size(group) {
    const members = group.members.filter((m) => counted(m));
    return {
        issues: members.length,
        points: members.reduce((t, m) => t + (m.test === "T1-fold" ? 0 : (m.points ?? 2)), 0),
    };
}

// Docs: Markdown, READMEs and non-code files under design/. Tests: test files, fixtures and test helpers. Always
// source: the rounds' own instructions (.claude/, CLAUDE.md) and code under design/. A change to doc or code comments
// inside a source file reads as source from its path; the scan declares it with `class`.
const SOURCE_FILE = /^\.claude\/|(^|\/)CLAUDE(\.local)?\.md$|^design\/.*\.([cm]?[jt]sx?|sh|py)$/i;
const DOC_FILE = /\.md$|^design\/|(^|\/)README[^/]*$/i;
const TEST_FILE =
    /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)(test|tests|__tests__|fixtures?)\/|(^|\/)test-?helpers?([./-]|$)/i;

const fileClass = (f) => {
    if (TEST_FILE.test(f)) return "tests";
    if (SOURCE_FILE.test(f)) return "source";
    return DOC_FILE.test(f) ? "docs" : "source";
};

/**
 * The risk class of a change from the files it touches: docs, tests or source (no files reads as source).
 * @param files paths
 * @returns the class
 */
export function classOf(files) {
    return files?.length ? riskiest(files.map((f) => fileClass(f))) : "source";
}

// An unknown class reads as source, the strictest.
const riskiest = (classes) =>
    CLASSES[Math.max(0, ...classes.map((c) => (CLASSES.includes(c) ? CLASSES.indexOf(c) : CLASSES.length - 1)))];

/**
 * A group's risk class: its riskiest member's (a member with no class of its own reads its group's files).
 * @param group a group
 * @returns docs, tests or source
 */
export function groupClass(group) {
    const members = group.members.filter((m) => counted(m));
    return members.length ? riskiest(members.map((m) => m.cls ?? classOf(group.files))) : "source";
}

const fitsWith = (group, member) => {
    const { issues, points } = size(group);
    const extra = member.test === "T1-fold" ? 0 : member.points;
    const cls = riskiest([groupClass(group), member.cls ?? classOf(group.files)]);
    if (cls === "source" && [...group.members, member].some((m) => m.test === "T6")) {
        return `not docs or tests: T6 holds only between docs or tests changes, and the group would be source`;
    }
    const cap = CAPS[cls];
    if (issues + 1 > cap.issues) return `full: ${issues} issues already (${cls} cap ${cap.issues})`;
    if (points + extra > cap.points) return `full: ${points} + ${extra} effort points (${cls} cap ${cap.points})`;
    return null;
};

/**
 * The live group holding an issue as a member.
 * @param ledger the ledger
 * @param n an issue number
 * @returns the group, or undefined
 */
export function groupOf(ledger, n) {
    return ledger.groups.find((g) => isLive(g) && g.members.some((m) => m.n === n));
}

const groupById = (ledger, id) => {
    const g = ledger.groups.find((x) => x.id === id);
    if (!g) throw new Refused(`no group ${id}`);
    return g;
};

/**
 * The group a wait or an argument names: a group id, a branch (or an old branch name of a batch), or `#<pr>`.
 * @param ledger the ledger
 * @param on the name, for example `g8189`, `fix/8246-dash-lengths (#8263)` or `#8263`
 * @returns the group, or undefined
 */
export function resolveTarget(ledger, on) {
    const text = String(on);
    const byId = ledger.groups.find((g) => g.id === text);
    if (byId) return byId;
    const pr = /#(\d+)/.exec(text);
    const branch = text.split(" ")[0];
    const newest = (list) => list.find((g) => isLive(g)) ?? list.at(-1);
    return newest(
        ledger.groups.filter(
            (g) => (pr && g.pr === Number(pr[1])) || g.branch === branch || (g.aliases ?? []).includes(branch),
        ),
    );
}

const event = (group, at, name, extra = {}) => {
    group.history.push({ at, event: name, by: process.env.CLAUDE_CODE_SESSION_ID ?? "cli", ...extra });
};

const freshId = (ledger, lead) => {
    let id = `g${lead}`;
    let k = 2;
    while (ledger.groups.some((g) => g.id === id)) id = `g${lead}-${k++}`;
    return id;
};

/**
 * Points for an issue from its effort label: low 1, medium 2, high 3, none 2.
 * @param labels label names
 * @returns points
 */
export function pointsOf(labels) {
    const effort = Object.keys(POINTS).find((e) => labels.includes(`effort:${e}`));
    return effort ? POINTS[effort] : 2;
}

/**
 * Why an issue may not be in any group (rubric X3 owner-only, X7 tracker), or null.
 * @param facts `{ labels }`
 * @returns the reason, or null
 */
export function excluded(facts) {
    const owner = OWNER_LABELS.find((l) => facts.labels.includes(l));
    if (owner) return `X3 owner-only (label ${owner})`;
    if (TRACKER_LABELS.some((l) => facts.labels.includes(l)))
        return "X7 tracker (name it with Refs, never as a member)";
    return null;
}

const critical = (facts) => facts.labels.includes("priority:critical");

const checkTest = (test) => {
    if (!TESTS.includes(test)) throw new Refused(`test must be one of ${TESTS.join(", ")} (got ${test ?? "none"})`);
};

const checkClass = (cls) => {
    if (cls != null && !CLASSES.includes(cls)) throw new Refused(`class must be one of ${CLASSES.join(", ")}`);
};

/**
 * A member record from GitHub facts. Each member keeps its own reason: its test, the member it holds against
 * (`with`) and its own words (`why`), never the group's summary.
 * @param n the issue
 * @param test its rubric test, or "lead"
 * @param facts `{ labels }`
 * @param own `{ with, cls, why }`; with no `cls`, the member takes its group's class from the group's files
 * @returns the member
 */
const memberOf = (n, test, facts, own = {}) => ({
    n,
    test,
    with: test === "lead" ? null : (own.with ?? null),
    cls: own.cls ?? null, // none given: the group's files decide (groupClass)
    why: test === "lead" ? null : own.why?.trim() || null,
    points: pointsOf(facts.labels),
    triage: false,
    unreadable: false,
});

/**
 * Creates a proposed group.
 * @param ledger the ledger
 * @param spec `{ lead, members: [{ n, test, with?, why? }], why, files, cls?, now, facts }`, facts a Map of issue ->
 *   `{ labels }`; `with` is an earlier member (the lead when left out), `cls` the class of every member (default
 *   from the files)
 * @returns the new group
 */
export function createGroup(ledger, spec) {
    const { lead, members = [], why, files = [], now, facts } = spec;
    if (!why?.trim()) throw new Refused("--why is required: the rubric test and the reason the issues belong together");
    checkClass(spec.cls);
    const cls = spec.cls ?? classOf(files);
    const all = [{ n: lead, test: "lead" }, ...members.map((m) => ({ ...m, with: m.with ?? lead }))];
    for (const [k, m] of all.entries()) checkNewMember(ledger, m, all.slice(0, k), facts);
    const group = {
        id: freshId(ledger, lead),
        branch: null,
        aliases: [],
        lead,
        state: "proposed",
        lane: null,
        batch: false,
        members: [],
        files,
        why,
        pr: null,
        prState: null,
        held: null,
        parked: null,
        followUp: null,
        after: null,
        joins: 0,
        created: new Date(now).toISOString(),
        refreshed: new Date(now).toISOString(),
        started: null,
        readySince: null,
        frozen: null,
        closed: null,
        history: [],
    };
    for (const m of all) {
        const member = memberOf(m.n, m.test, facts.get(m.n), { with: m.with, cls, why: m.why });
        checkCritical(member, group, facts);
        const full = group.members.length ? fitsWith(group, member) : null;
        if (full) throw new Refused(`#${m.n}: ${full}`);
        group.members.push(member);
    }
    event(group, group.created, "create", { why, members: all.map((m) => m.n) });
    ledger.groups.push(group);
    return group;
}

// A member of a group being created: an earlier member to hold against, in no other group, readable, not excluded.
const checkNewMember = (ledger, m, earlier, facts) => {
    if (earlier.length && !earlier.some((x) => x.n === m.with)) {
        throw new Refused(`#${m.n}: holds against #${m.with}, which is not an earlier member`);
    }
    const other = groupOf(ledger, m.n);
    if (other) throw new Refused(`#${m.n} is already in ${other.id} (${other.state})`);
    const f = facts.get(m.n);
    if (!f) throw new Refused(`#${m.n} could not be read`);
    const reason = excluded(f);
    if (reason) throw new Refused(`#${m.n}: ${reason}`);
    if (m.test !== "lead") checkTest(m.test);
};

// Rubric X2: a critical issue joins, or takes members, only through T1 or T2.
const checkCritical = (member, group, facts) => {
    if (member.test === "lead" || !group.members.length) return;
    const isCritical = (n) => n != null && critical(facts.get(n) ?? { labels: [] });
    if (
        [group.lead, member.n, member.with].some((n) => isCritical(n)) &&
        !["T1", "T1-fold", "T2"].includes(member.test)
    ) {
        throw new Refused(`#${member.n}: a critical issue groups only through T1 or T2 (rubric X2)`);
    }
};

/**
 * Adds a member: to a proposed group, or as a join to a ready branch (at most MAX_JOINS over its life, which makes
 * it started again until its joiner writes `ready`). Started, frozen, closed and dissolved groups never take members.
 * The test may hold against any current member (`with`, the lead when left out); in a follow-up group it names a
 * member of the open pull request's group.
 * @param ledger the ledger
 * @param id the group
 * @param spec `{ n, test, with, cls, why, now, facts }`
 * @returns `{ group, joined }`
 */
export function addMember(ledger, id, spec) {
    const { n, test, why, now, facts } = spec;
    checkTest(test);
    checkClass(spec.cls);
    const group = groupById(ledger, id);
    const w = spec.with ?? group.lead;
    if (!group.after && !group.members.some((m) => m.n === w && counted(m))) {
        throw new Refused(`#${n} holds against #${w}, which is not a member of ${group.id}`);
    }
    const other = groupOf(ledger, n);
    if (other) throw new Refused(`#${n} is already in ${other.id} (${other.state})`);
    if (wasReleased(group, n)) throw new Refused(`#${n} was released from ${group.id}; it is never routed back there`);
    const f = facts.get(n);
    if (!f) throw new Refused(`#${n} could not be read`);
    const reason = excluded(f);
    if (reason) throw new Refused(`#${n}: ${reason}`);
    if (group.held) throw new Refused(`${group.id} is held (${group.held})`);
    const member = memberOf(n, test, f, { with: w, cls: spec.cls, why });
    checkCritical(member, group, facts);
    const full = fitsWith(group, member);
    if (full) throw new Refused(`${group.id} is ${full}`);
    const at = new Date(now).toISOString();
    if (group.state === "proposed") {
        group.members.push(member);
        group.refreshed = at;
        event(group, at, "add", { issue: n, test, with: w, why });
        return { group, joined: false };
    }
    if (group.state === "ready") {
        if (group.joins >= MAX_JOINS) throw new Refused(`${group.id} has had ${group.joins} joins (cap ${MAX_JOINS})`);
        group.members.push(member);
        group.joins += 1;
        group.state = "started";
        event(group, at, "join", { issue: n, test, with: w, why });
        return { group, joined: true };
    }
    throw new Refused(`${group.id} is ${group.state}: it takes no members (route the issue instead)`);
}

const wasReleased = (group, n) => group.history.some((h) => h.event === "release" && h.issue === n);

// Why an issue may never be routed to this group again: it was released from it, or its wait on it expired.
const barred = (ledger, target, n) => {
    if (wasReleased(target, n)) return `released from ${target.id} before`;
    const expired = ledger.waits.some((w) => w.issue === n && w.expired && resolveTarget(ledger, w.on) === target);
    return expired ? `its wait on ${target.id} expired before` : null;
};

const refuseExcluded = (n, facts, suffix = "") => {
    const f = facts.get(n);
    if (!f) throw new Refused(`#${n} could not be read`);
    const reason = excluded(f);
    if (reason) throw new Refused(`#${n}: ${reason}${suffix}`);
    return f;
};

const liveWaits = (ledger) => ledger.waits.filter((w) => !w.ended && !w.expired);
// A wait with a due time stops holding its issue once the time passes (2026-11-18: waits for "a recurrence" or "a
// measurement" held critical and high issues for days with nothing ever ending them).
const pastDue = (w, now) => Boolean(w.due) && Date.parse(w.due) <= now;

/**
 * Routes an issue (design section "Routing a new issue"). With no target, or a closed or dissolved one, it starts a
 * new group of its own. A proposed target takes it; a started or ready one makes it wait (a ready branch takes it as a
 * join only with `join`, which the round passes only after checking the join rule of issue-round step 4); a frozen
 * one (its pull request open) puts it in that group's single follow-up group, which starts when the pull request
 * merges.
 * @param ledger the ledger
 * @param spec `{ n, to, test, why, now, facts, join }`
 * @returns one line saying where it went
 */
export function route(ledger, spec) {
    const { n, to, test, why, now, facts, join = false } = spec;
    const own = { with: spec.with, cls: spec.cls };
    const at = new Date(now).toISOString();
    const already = groupOf(ledger, n);
    if (already) return `#${n} is already in ${already.id} (${already.state})`;
    refuseExcluded(n, facts, "; not routed");
    const alone = (note) => {
        const g = createGroup(ledger, { lead: n, why: why || note, cls: spec.cls, now, facts });
        return `#${n} starts ${g.id} (${note})`;
    };
    if (!to) return alone("no group fits");
    checkTest(test);
    const target = resolveTarget(ledger, to);
    if (!target || !isLive(target)) return alone(`${to} is ${target?.state ?? "unknown"}`);
    const before = barred(ledger, target, n);
    if (before) return alone(before);
    const spec2 = { n, test, why, now, facts, at, own: alone, ...own };
    if (target.state === "frozen") return routeToFrozen(ledger, target, spec2);
    const waiting = liveWaits(ledger).filter((w) => w.issue === n && resolveTarget(ledger, w.on) === target);
    if (target.state === "started" || (target.state === "ready" && !join))
        return waitOn(ledger, target, spec2, waiting);
    try {
        const { joined } = addMember(ledger, target.id, { n, test, why, now, facts, ...own });
        for (const w of waiting) w.ended = `${at} joined`;
        const against = spec.with ? ` with #${spec.with}` : "";
        return `#${n} ${joined ? "joins ready" : "added to"} ${target.id} (${test}${against})`;
    } catch (error) {
        if (!(error instanceof Refused)) throw error;
        return alone(error.message);
    }
}

// A started branch, or a ready one the round did not join: the issue waits (one live wait per issue and branch).
const waitOn = (ledger, target, spec, waiting) => {
    const { n, test, why, at } = spec;
    if (!waiting.length) {
        const w = spec.with ?? null;
        ledger.waits.push({
            issue: n,
            on: target.id,
            test,
            with: w,
            since: at,
            why: why ?? "",
            ended: null,
            expired: null,
        });
    }
    const until = target.state === "started" ? "is ready" : "merges, or a join (route --join) takes it";
    return `#${n} waits on ${target.id} (${test}): it goes on once ${target.branch} ${until}`;
};

// A frozen group's pull request is open and never takes another issue: the issue goes to its single follow-up group.
const routeToFrozen = (ledger, target, spec) => {
    const { n, test, why, now, facts, at, own } = spec;
    let follow = target.followUp ? ledger.groups.find((g) => g.id === target.followUp && isLive(g)) : undefined;
    if (follow) {
        if (follow.state !== "proposed") return own(`follow-up ${follow.id} of ${target.id} already ${follow.state}`);
        try {
            addMember(ledger, follow.id, { n, test, why, now, facts, with: spec.with, cls: spec.cls });
        } catch (error) {
            if (!(error instanceof Refused)) throw error;
            throw new Refused(`#${n}: follow-up full (${follow.id} of ${target.id}: ${error.message})`);
        }
    } else {
        const note = `follow-up of ${target.id} (${test})`;
        follow = createGroup(ledger, { lead: n, why: why || note, cls: spec.cls, now, facts });
        follow.after = target.id;
        target.followUp = follow.id;
    }
    ledger.waits.push({ issue: n, on: target.id, test, since: at, why: why ?? "", ended: null, expired: null });
    return `#${n} waits on ${target.id} (#${target.pr}) in follow-up ${follow.id}`;
};

// ---------------------------------------------------------------------------------------------------------------
// State changes.

const needState = (group, states, verb) => {
    if (!states.includes(group.state)) throw new Refused(`${group.id} is ${group.state}: cannot ${verb}`);
};

/**
 * Moves the named members of a proposed group into a group of their own, so a job that took only some of a group
 * takes only those. When they are all its counted members, the group itself is returned; otherwise the named members
 * go to a new proposed group (a fresh id, led by the first of them) and the rest stay under the old id, which takes
 * its next member as lead when it lost its lead.
 * @param ledger the ledger
 * @param group a proposed group
 * @param numbers the issues taken
 * @param at ISO time
 * @returns the group holding exactly the named issues (and, when it is the whole group, its trackers)
 */
const splitOff = (ledger, group, numbers, at) => {
    const want = new Set(numbers);
    for (const n of want) if (!group.members.some((m) => m.n === n)) throw new Refused(`#${n} is not in ${group.id}`);
    if (group.members.filter((m) => counted(m)).every((m) => want.has(m.n))) return group;
    const taken = group.members.filter((m) => want.has(m.n));
    group.members = group.members.filter((m) => !want.has(m.n));
    if (want.has(group.lead)) group.lead = group.members.find((m) => counted(m)).n;
    const part = {
        ...createShell(ledger, taken[0].n, group, at),
        members: taken,
        history: [{ at, event: "split", by: process.env.CLAUDE_CODE_SESSION_ID ?? "cli", from: group.id }],
    };
    ledger.groups.push(part);
    event(group, at, "split", { issues: [...want], to: part.id });
    return part;
};

/**
 * proposed -> started: a job took issues of the group on a branch. Only the issues the job took start; the other
 * members stay proposed under the group's id (see splitOff). A started group may be recorded again on its own branch.
 * @param ledger the ledger
 * @param id the group
 * @param branch the branch
 * @param now ms
 * @param issues the issues the job took; default every member
 * @returns the started group
 */
export function start(ledger, id, branch, now, issues = null) {
    let group = groupById(ledger, id);
    needState(group, ["proposed", "started"], "start");
    const at = new Date(now).toISOString();
    if (group.state === "started") {
        if (group.branch !== branch) throw new Refused(`${group.id} is started on ${group.branch}, not ${branch}`);
        const outside = (issues ?? []).filter((n) => !group.members.some((m) => m.n === n));
        if (outside.length) throw new Refused(`${hashes(outside)} not in ${group.id}`);
        return group;
    }
    if (issues?.length) group = splitOff(ledger, group, issues, at);
    group.state = "started";
    group.branch = branch;
    group.started ??= at;
    event(group, at, "start", { branch, issues: group.members.map((m) => m.n) });
    return group;
}

/**
 * started -> ready: the branch's work is finished and pushed. Issues waiting on the branch stop waiting, so the next
 * route can join them.
 * @param ledger the ledger
 * @param id the group
 * @param sha the finished commit
 * @param now ms
 * @returns the issues whose wait ended
 */
export function ready(ledger, id, sha, now) {
    const group = groupById(ledger, id);
    needState(group, ["started", "ready"], "be ready");
    const at = new Date(now).toISOString();
    group.state = "ready";
    group.readySince ??= at;
    event(group, at, "ready", { sha });
    return endWaits(ledger, group, at, "ready");
}

const endWaits = (ledger, group, at, why) => {
    const ended = liveWaits(ledger).filter((w) => resolveTarget(ledger, w.on) === group && !isX9(w));
    for (const w of ended) w.ended = `${at} ${why}`;
    return ended.map((w) => w.issue);
};

const isX9 = (w) => String(w.test).startsWith("X9");

/**
 * ready (or started) -> frozen: its pull request opened. Members never change after this. Issues waiting on the
 * started branch move to its follow-up group.
 * @param ledger the ledger
 * @param id the group
 * @param pr the pull request number
 * @param now ms
 * @param facts issue facts, for the follow-up group's points
 * @returns the group
 */
export function freeze(ledger, id, pr, now, facts = new Map()) {
    const group = groupById(ledger, id);
    needState(group, ["proposed", "started", "ready"], "freeze");
    const at = new Date(now).toISOString();
    group.state = "frozen";
    group.pr = pr;
    group.frozen = at;
    event(group, at, "freeze", { pr });
    const waits = liveWaits(ledger).filter((x) => resolveTarget(ledger, x.on) === group && !isX9(x));
    toFollowUp(ledger, group, waits, now, facts);
    return group;
}

// Waits on a group that just froze move to its follow-up group (a wait that cannot go there expires). An issue
// already in another group (an `X6` wait recorded for a member of its own proposed group) is not moved: its wait
// stays live, so jobs keeps it out until the pull request merges or closes (#11231: ending it as moved left the issue
// free in its own proposed group while the pull request was still open).
const toFollowUp = (ledger, group, waits, now, facts = new Map()) => {
    const at = new Date(now).toISOString();
    for (const w of waits) {
        const home = groupOf(ledger, w.issue);
        if (home && home.after !== group.id) continue;
        w.ended = `${at} moved to the follow-up group`;
        try {
            route(ledger, { n: w.issue, to: group.id, test: w.test, why: w.why, now, facts: withFallback(facts) });
        } catch (error) {
            if (!(error instanceof Refused)) throw error;
            w.ended = null;
            w.expired = `${at} ${error.message}`;
        }
    }
};

const withFallback = (facts) => ({ get: (n) => facts.get(n) ?? { labels: [] } });

/**
 * frozen -> closed (merged) or -> dissolved (closed unmerged). A merge ends every wait on it and makes its follow-up
 * group startable; closing unmerged dissolves the follow-up group and expires the waits, so all of them are routed
 * again.
 * @param ledger the ledger
 * @param id the group
 * @param merged whether the pull request merged
 * @param now ms
 * @returns one line
 */
export function close(ledger, id, merged, now) {
    const group = groupById(ledger, id);
    needState(group, ["proposed", "started", "ready", "frozen"], "close");
    const at = new Date(now).toISOString();
    group.state = merged ? "closed" : "dissolved";
    group.closed = at;
    event(group, at, merged ? "merged" : "closed-unmerged");
    const follow = group.followUp && ledger.groups.find((g) => g.id === group.followUp);
    const waiting = liveWaits(ledger).filter((w) => resolveTarget(ledger, w.on) === group && !isX9(w));
    for (const w of waiting) {
        if (merged) w.ended = `${at} merged`;
        else w.expired = `${at} base closed unmerged`;
    }
    if (follow && isLive(follow)) {
        if (merged) {
            follow.after = null;
            event(follow, at, "startable", { why: `${group.id} merged` });
        } else {
            follow.state = "dissolved";
            follow.closed = at;
            event(follow, at, "dissolve", { why: `${group.id} closed unmerged` });
        }
    }
    let fate = "";
    if (follow) fate = merged ? "; follow-up startable" : "; follow-up dissolved";
    return `${group.id} ${group.state}; ${waiting.length} waits settled${fate}`;
}

/**
 * Removes a member that does not belong (the split). It is never routed back to this group. A group left with no
 * member dissolves; a proposed group that lost its lead takes its next member as lead.
 * @param ledger the ledger
 * @param id the group
 * @param n the issue
 * @param why the reason
 * @param now ms
 * @returns the group
 */
export function release(ledger, id, n, why, now) {
    const group = groupById(ledger, id);
    needState(group, ["proposed", "started", "ready"], "release a member");
    if (!group.members.some((m) => m.n === n)) throw new Refused(`#${n} is not in ${group.id}`);
    const at = new Date(now).toISOString();
    group.members = group.members.filter((m) => m.n !== n);
    event(group, at, "release", { issue: n, why });
    if (!group.members.some((m) => counted(m))) {
        group.state = "dissolved";
        group.closed = at;
        event(group, at, "dissolve", { why: "every member released" });
    } else if (group.lead === n && group.state === "proposed") {
        group.lead = group.members.find((m) => counted(m)).n;
    }
    return group;
}

/**
 * Records that an issue waits on another branch or pull request (rubric X6, X8 or X9). On a live wait with the same
 * issue and target, a due time updates that wait's due time and why; `end` ends it instead.
 * @param ledger the ledger
 * @param spec `{ n, on, x9, why, now, due, end }`
 * @returns one line
 */
export function addWait(ledger, spec) {
    const { n, on, x9, why, now, due, end } = spec;
    if (!on) throw new Refused("--on is required");
    if (!why?.trim()) throw new Refused("--why is required");
    if (due !== undefined && Number.isNaN(Date.parse(due))) throw new Refused(`--due ${due} is not a time`);
    // a wait due before it starts never holds its issue (#11660: #3608's wait copied a scan due time already past)
    if (due !== undefined && !end && Date.parse(due) <= now) throw new Refused(`--due ${due} has already passed`);
    const test = x9 ? `X9 ${x9}` : "X6";
    const at = new Date(now).toISOString();
    const live = liveWaits(ledger).find((w) => w.issue === n && w.on === on);
    if (end) {
        if (!live) throw new Refused(`#${n} has no live wait on ${on}`);
        live.ended = `${at} ${why}`;
        return `#${n} no longer waits on ${on}`;
    }
    if (live && due) {
        Object.assign(live, { due, why });
        return `#${n} waits on ${on} until ${due}`;
    }
    if (live) return `#${n} already waits on ${on}`;
    const wait = { issue: n, on, test, since: at, why, ...(due ? { due } : {}), ended: null, expired: null };
    ledger.waits.push(wait);
    const until = due ? ` until ${due}` : "";
    return `#${n} waits on ${on} (${test})${until}${labelNote(ledger, wait)}`;
}

// A target that is no #<n>, branch or group is a plain label that nothing follows: say what ends it (#12041).
const labelNote = (ledger, w) => {
    if (isX9(w) || resolveTarget(ledger, w.on) || waitPrRef(ledger, w)) return "";
    const ends = w.due ? "only its due time or wait --end ends it" : "only wait --end ends it (give --due)";
    return `: ${w.on} is no #<n>, branch or group, so ${ends}`;
};

/**
 * Moves groups closed or dissolved more than 7 days ago out of the ledger.
 * @param ledger the ledger
 * @param now ms
 * @returns the groups moved out
 */
export function archive(ledger, now) {
    const old = (g) => !isLive(g) && g.closed && now - Date.parse(g.closed) > ARCHIVE_AFTER_MS;
    const out = ledger.groups.filter((g) => old(g));
    ledger.groups = ledger.groups.filter((g) => !old(g));
    return out;
}

/**
 * Archive, then: drop proposed groups no scan has confirmed in a day, drop waits settled more than 7 days ago, and
 * keep each group's newest history events only.
 * @param ledger the ledger
 * @param now ms
 * @returns `{ archived, dropped, waits }`
 */
export function compact(ledger, now) {
    const archived = archive(ledger, now);
    const stale = (g) =>
        g.state === "proposed" && !g.after && now - Date.parse(g.refreshed ?? g.created) > PROPOSED_TTL_MS;
    const dropped = ledger.groups.filter((g) => stale(g)).map((g) => g.id);
    ledger.groups = ledger.groups.filter((g) => !stale(g));
    const settledAt = (w) => Date.parse(String(w.ended || w.expired).split(" ")[0]);
    const before = ledger.waits.length;
    ledger.waits = ledger.waits.filter((w) => !(w.ended || w.expired) || now - settledAt(w) <= ARCHIVE_AFTER_MS);
    for (const g of ledger.groups) g.history = g.history.slice(-HISTORY_KEEP);
    return { archived, dropped, waits: before - ledger.waits.length };
}

/**
 * Replaces every proposed group with the free-queue scan's jobs. Members already in a started, ready or frozen group
 * are left out; a job over its class's cap is cut into consecutive groups. A member joins only with a reason of its
 * own (its `why`, never the job's) and a test against a member already in the group (`with`, the lead when left
 * out); one without starts a group of its own.
 * @param ledger the ledger
 * @param scan the parsed free-queue.json: `{ builtAt, jobs: [{ issues, files, why, members?: [{ n, test, with,
 *   class, why, points }] }] }`
 * @param now ms
 * @returns `{ groups, issues, unreasoned, waiting }`: counts, and the scanned issues left out for a live wait
 */
export function importScan(ledger, scan, now) {
    if (!Array.isArray(scan?.jobs)) throw new Refused("the scan has no jobs list");
    const keep = ledger.groups.filter((g) => g.state !== "proposed" || g.after);
    const taken = new Set(keep.filter((g) => isLive(g)).flatMap((g) => g.members.map((m) => m.n)));
    const waiting = new Set(liveWaits(ledger).map((w) => w.issue));
    for (const n of waiting) taken.add(n);
    ledger.groups = keep;
    const scanned = new Set(scan.jobs.flatMap((j) => j.issues ?? []));
    const counts = { groups: 0, issues: 0, unreasoned: 0, waiting: [...waiting].filter((n) => scanned.has(n)) };
    for (const job of scan.jobs) importJob(ledger, job, taken, now, counts);
    // A block blocked again keeps its earlier due time while that is still ahead, so a scan that writes "now + N"
    // each time cannot push it on
    const dueBefore = new Map(
        (ledger.blocked ?? []).filter((b) => blockHolds(b, now) && b.due).map((b) => [b.issue, b.due]),
    );
    ledger.blocked = (Array.isArray(scan.blocked) ? scan.blocked : []).map((b) => {
        const old = dueBefore.get(b.issue);
        return old && b.due && Date.parse(old) < Date.parse(b.due) ? { ...b, due: old } : b;
    });
    ledger.scannedAt = scan.builtAt ?? new Date(now).toISOString();
    return counts;
}

// One scan job into consecutive proposed groups: a member rides in the group being filled only with a reason of its
// own, a test against a member already placed in this chain of groups (the group being filled, or one cut from the
// same job at the cap, which shares its origin), and room under the cap.
const importJob = (ledger, job, taken, now, counts) => {
    const given = new Map((job.members ?? []).map((m) => [m.n, m]));
    const summary = (job.why ?? "").trim();
    let current = null;
    let chain = new Set();
    for (const n of [...new Set(job.issues ?? [])].filter((x) => !taken.has(x))) {
        const member = scanMember(n, given.get(n) ?? {}, job, current);
        const holds = ridesAlong(member, summary, current, chain, counts);
        if (holds && !fitsWith(current, member)) {
            current.members.push(member);
        } else {
            chain = holds ? chain : new Set();
            current = startPart(ledger, job, member, holds ? current : null, now);
            counts.groups += 1;
        }
        chain.add(n);
        taken.add(n);
        counts.issues += 1;
    }
};

// Whether a scan member rides in the group being filled: a reason of its own (counted when missing) and a `with`
// already placed in this chain of groups.
const ridesAlong = (member, summary, current, chain, counts) => {
    if (!current) return false;
    const reasoned = Boolean(member.why) && member.why !== summary;
    if (!reasoned) counts.unreasoned += 1;
    return reasoned && chain.has(member.with);
};

// A new proposed group led by this member: the next part of a job cut at the cap (`from`), or a group of its own.
const startPart = (ledger, job, member, from, now) => {
    const shell = createShell(ledger, member.n, job, new Date(now).toISOString());
    shell.origin = from ? (from.origin ?? from.id) : null;
    const part = { ...shell, members: [{ ...member, test: "lead", with: null, why: null }] };
    ledger.groups.push(part);
    return part;
};

const scanMember = (n, m, job, current) => ({
    n,
    test: m.test ?? "scan",
    with: m.with ?? current?.lead ?? null,
    cls: CLASSES.includes(m.class) ? m.class : classOf(job.files ?? []),
    why: m.why?.trim() || null,
    points: m.points ?? 2,
    triage: false,
    unreadable: false,
});

const createShell = (ledger, lead, job, at) => ({
    id: freshId(ledger, lead),
    origin: null,
    branch: null,
    aliases: [],
    lead,
    state: "proposed",
    lane: null,
    batch: false,
    files: job.files ?? [],
    why: job.why ?? "",
    pr: null,
    prState: null,
    held: null,
    parked: null,
    followUp: null,
    after: null,
    joins: 0,
    created: at,
    refreshed: at,
    started: null,
    readySince: null,
    frozen: null,
    closed: null,
    history: [{ at, event: "scan", by: "free-queue scan" }],
});

/**
 * Checks a ledger file before it replaces the ledger: every group has an id, a known state and members, and no
 * issue is in two live groups.
 * @param ledger the parsed file
 * @returns problems, empty when it may be loaded
 */
export function validate(ledger) {
    const problems = [];
    if (!Array.isArray(ledger?.groups)) return ["no groups list"];
    const where = new Map();
    for (const g of ledger.groups) {
        if (!g.id || !Array.isArray(g.members) || !Array.isArray(g.history)) problems.push(`${g.id}: malformed`);
        if (!["proposed", "started", "ready", "frozen", "closed", "dissolved"].includes(g.state)) {
            problems.push(`${g.id}: unknown state ${g.state}`);
        }
        if (!isLive(g)) continue;
        for (const m of g.members ?? []) {
            if (where.has(m.n)) problems.push(`#${m.n} is in ${where.get(m.n)} and ${g.id}`);
            where.set(m.n, g.id);
        }
    }
    return problems;
}

// ---------------------------------------------------------------------------------------------------------------
// Jobs.

// The rubric's precondition: a group of two or more opens only once pr-open.sh writes Fixes for every member and
// pr-review.sh reviews every member's issue (design/ci/issue-grouping.md section 8, step 1, owner-guarded). Until then
// a group's job holds its lead and its T1 folds, and every other member is a job of its own. True since that change
// (pull request #8525): pr-open.sh refuses a branch closing an issue besides its own unless the review judged every
// member, so a group opened before master runs the new pr-review.sh stops at pr-open instead of closing unreviewed.
export const EVERY_MEMBER_REVIEWED = true;

const reviewable = (members, everyMemberReviewed = EVERY_MEMBER_REVIEWED) => {
    if (everyMemberReviewed) return [members];
    const [lead, ...rest] = members;
    const folds = rest.filter((m) => m.test === "T1-fold");
    return [[lead, ...folds], ...rest.filter((m) => m.test !== "T1-fold").map((m) => [m])];
};

// Issues no job may take now: members of started, ready, frozen and held groups, of follow-up groups whose base is
// still live, members recorded under an exclusion (a test starting with X: owner-only, tracker, unmerged cause), and
// issues with a live wait.
const busyIssues = (ledger, now) => {
    const busy = new Set(
        liveWaits(ledger)
            .filter((w) => !pastDue(w, now))
            .map((w) => w.issue),
    );
    for (const g of ledger.groups.filter((x) => isLive(x))) {
        const base = g.after && ledger.groups.find((x) => x.id === g.after);
        const blocked = g.state !== "proposed" || g.held || (base && isLive(base));
        for (const m of g.members) if (blocked || /^X/.test(m.test)) busy.add(m.n);
    }
    return busy;
};

// A class with a second guardrail breach in a week groups only by T1 folds until its issue closes: its jobs split
// as they would before every member was reviewed.
const splitRule = (ledger, g, options) => {
    const cls = groupClass(g);
    const until = ledger.foldsOnly?.[cls];
    return {
        everyMemberReviewed: (options.everyMemberReviewed ?? EVERY_MEMBER_REVIEWED) && !until,
        splitWhy: until
            ? "split: " + cls + " groups only by T1 folds until #" + until + " closes"
            : "split until every member is reviewed",
    };
};

/**
 * The jobs a round may start, from the ledger and the live queue (in the queue's order). A proposed group is a job of
 * its members still in the queue; members of started, ready and frozen groups, held groups, follow-up groups whose
 * base is still open, and issues with a live wait are not offered. A top-10 queue issue in no group is offered alone,
 * marked `unscanned`, and named in `rescan`; an issue the last scan listed as blocked is never offered, in a group or
 * not, until its due time passes or the work it names ends; the rescan is also asked for
 * when the last scan is over 2 hours old.
 * @param ledger the ledger
 * @param q the queue, from issue-queue.mjs queue()
 * @param now ms
 * Pipeline jobs come first among jobs of their priority, when check --fix has stored the open pull requests
 * (`ledger.openPrs`): `fix-red` for each graphty-agent pull request red or conflicting with no head commit for 6 hours,
 * and `open` for each ready branch whose ready commit is not on master and that has had no pull request for 2 hours.
 * Neither is offered while a live claim holds its branch, nor `fix-red` after a fix attempt in the last 6 hours or an
 * `inherited` marker (it waits on master's fix). Every one is listed and counted as startable: how many start this
 * round is the round's start rate, never this list (#9136: capping the list at half the free test slots hid 35 of
 * 36 red pull requests whenever the slots were busy, and idle read the queue as drained).
 * Jobs no agent can start go in `held` with their reason, listed by jobLines but never counted as startable (#9710):
 * `open` for a group whose every member has a live wait, `fix-red` for a pull request failing only owner-only checks
 * (PR Integrity), whose newest marker is `owner-review`, whose newest `released` marker says it waits on the owner's
 * review, or whose newest auto-merge marker turned auto-merge off for the app dry run (markerWait), or whose newest
 * marker is `inherited` with its cause issue still open (inheritedWait).
 * @param options `{ everyMemberReviewed, claims, isAncestor, urgent, diff, heads, open }`: the claims sweep's claims
 *   (state.json), git ancestry on origin/master, the open critical and high issue numbers, in progress or not (default:
 *   those of q), `(branch) => files` its diff against origin/master: an `open` job touching `ledger.redLane` (check
 *   --fix reads it) is held, as the subagent rules hold it until the red full run clears (#10758), and
 *   `(branches) => Map branch -> ms` each red candidate's head commit time read now, since the stored pull requests
 *   can be 30 minutes old (#11413), and the open issue numbers (default: those of q)
 * @returns `{ jobs, held, rescan, stale, unjustified, openEnded }`, unjustified the critical and high issues the scan
 *   blocked with no `due` time and none of the reasons in JUSTIFIED_BLOCK, openEnded the critical and high issues a
 *   live wait with no `due` time holds
 */
export function ledgerJobs(ledger, q, now, options = {}) {
    const pos = new Map(q.map((i, k) => [i.number, k]));
    const byNumber = new Map(q.map((i) => [i.number, i]));
    const busy = busyIssues(ledger, now);
    const live = liveClaims(options.claims);
    // a block naming live work (an open pull request, a branch, a claim, a group) lasts while that work does, past its
    // due time (#10254: #3454's collision with open #8465 passed its due and was offered as unscanned)
    const holding = (ledger.blocked ?? []).filter(
        (b) => blockActive(ledger, b, live, now) && (namesLiveWork(b) || blockHolds(b, now)),
    );
    // a scan-blocked issue is never offered, in a group or not (#11660: routed blocked issues became 30 jobs)
    const blocked = new Set(holding.map((b) => b.issue));
    const seen = new Set();
    const out = [];
    for (const g of ledger.groups.filter((x) => x.state === "proposed")) {
        const members = g.members
            .filter((m) => counted(m) && pos.has(m.n) && !busy.has(m.n) && !blocked.has(m.n) && !seen.has(m.n))
            .sort((a, b) => pos.get(a.n) - pos.get(b.n));
        if (!members.length) continue;
        for (const m of members) seen.add(m.n);
        const { everyMemberReviewed, splitWhy } = splitRule(ledger, g, options);
        for (const part of reviewable(members, everyMemberReviewed)) {
            const lead = part[0].n;
            out.push({
                group: g.id,
                lead,
                priority: byNumber.get(lead).priority,
                issues: part.map((m) => m.n),
                tests: part.map((m) => (m.with && m.with !== g.lead ? `${m.test}@${m.with}` : m.test)),
                class: groupClass(g),
                files: g.files ?? [],
                why: part.length < members.length ? `${g.why ?? ""} (${splitWhy})` : (g.why ?? ""),
            });
        }
    }
    // an issue with a live wait is not free, scanned or not (#9764: a recorded wait still offered #9768)
    const waiting = new Set(
        liveWaits(ledger)
            .filter((w) => !w.due || Date.parse(w.due) > now)
            .map((w) => w.issue),
    );
    const free = q
        .map((i) => i.number)
        .filter((n) => !seen.has(n) && !busy.has(n) && !blocked.has(n) && !waiting.has(n));
    const unjustified = holding
        .filter((b) => URGENT.has(byNumber.get(b.issue)?.priority) && !b.due)
        .filter((b) => !JUSTIFIED_BLOCK.test(b.reason ?? "") && !namesLiveWork(b))
        .map((b) => b.issue);
    const urgent = options.urgent ?? new Set(q.filter((i) => URGENT.has(i.priority)).map((i) => i.number));
    const openEnded = [
        ...new Set(
            liveWaits(ledger)
                .filter((w) => !w.due && urgent.has(w.issue))
                .map((w) => w.issue),
        ),
    ].sort((a, b) => a - b);
    const top = new Set(q.slice(0, 10).map((i) => i.number));
    let rescan = free.filter((n) => top.has(n));
    if (!rescan.length && !out.length && free.length) rescan = [free[0]];
    for (const issues of familyBatches(rescan, byNumber)) {
        out.push({
            group: null,
            lead: issues[0],
            priority: byNumber.get(issues[0]).priority,
            issues,
            tests: issues.map(() => "lead"),
            files: [],
            why: "",
            unscanned: true,
        });
    }
    const age = now - Date.parse(ledger.scannedAt ?? 0);
    const stale =
        Number.isNaN(age) || age > SCAN_STALE_MS ? `the last scan is older than 2 hours (${ledger.scannedAt})` : null;
    out.sort((a, b) => pos.get(a.lead) - pos.get(b.lead));
    // two proposed groups sharing a file stay two jobs, the later waiting on the earlier (#11475)
    markOverlaps(out);
    const pipe = pipeJobs(ledger, q, now, options, live);
    return {
        jobs: withPipeJobs(
            out,
            pipe.filter((j) => !j.held),
        ),
        held: pipe.filter((j) => j.held),
        rescan,
        stale,
        unjustified,
        openEnded,
    };
}

const URGENT = new Set(["critical", "high"]);

// The reasons a critical or high issue may stay blocked with no end time (issue-round step 2): anything else needs a
// `due` time in the scan, or the round sends the issue a diagnosis job.
// The scan writes its own forms too (X6/X7/X9 exclusions, trackers, collisions and dependencies naming a pull
// request, a T-test with an open group). A wait for a recurrence is not here: it needs a `due` like a measurement.
// ponytail: a named #m is not checked for still being open; the scan is rebuilt from the open pull requests every 2 h
const JUSTIFIED_BLOCK =
    /^(owner-only|needs-decision|in flight|X[3-9]\b)|\btracker\b|waits on (armable )?#\d+|collision\b.*#\d+|depends on .*#\d+|\bT\d+ with open group/i;

// A block naming a pull request, branch, claim or group ends when that does (blockActive), so it needs no due time.
const namesLiveWork = (b) => Boolean(b.prs?.length || b.pr || b.branch || b.claim || b.group);

const PRIORITIES = ["critical", "high", "medium", "low"];
const prank = (p) => (PRIORITIES.includes(p) ? PRIORITIES.indexOf(p) : PRIORITIES.length);
const BLOCK_TTL_MS = 2 * HOUR;
const OPEN_AFTER_MS = 2 * HOUR;
// Checks only the owner can clear (his code-owner review); a pull request failing only these is no fix-red job.
const OWNER_CHECKS = new Set(["PR Integrity"]);

// A branch is held only by a claim live from session activity; one live only because a pull request or branch names
// its issue (byWork) holds the issue, never the branch, so that pull request's fix-red and open jobs still run.
const liveClaims = (claims = []) => {
    const live = claims.filter((c) => c.live);
    const active = live.filter((c) => !c.byWork);
    return { branches: new Set(active.map((c) => c.branch).filter(Boolean)), issues: new Set(live.map((c) => c.n)) };
};

// A scan's blocked entry holds its issue only while what blocks it lasts: a pull request still open, a branch with an
// open pull request or a live claim, a claim still live, a group still live. One naming none of those expires two
// hours after the scan that wrote it, or at its due time when it has one. Pull requests are known only once check
// --fix stored them.
const blockActive = (ledger, b, live, now) => {
    const open = ledger.openPrs?.prs;
    const prs = [...(b.prs ?? []), ...(b.pr ? [b.pr] : [])];
    if (prs.length) return !open || prs.some((n) => open.some((p) => p.number === n));
    if (b.branch) return (open ?? []).some((p) => p.branch === b.branch) || live.branches.has(b.branch);
    if (b.claim) return live.issues.has(b.claim);
    const g = b.group && ledger.groups.find((x) => x.id === b.group);
    if (g) return isLive(g);
    // a due time ends it, not the scan's age (#11660: a block due in 5 h lapsed 2 h after its scan)
    if (Date.parse(b.due) > now) return true;
    const age = now - Date.parse(ledger.scannedAt ?? 0);
    return Number.isNaN(age) || age <= BLOCK_TTL_MS;
};

const bestPriority = (labelLists) =>
    PRIORITIES.find((p) => labelLists.some((ls) => ls.includes(`priority:${p}`))) ?? "none";

// The red agent pull requests and the finished branches no pull request opened (pipeline-round's old steps 8 and 9).
const pipeJobs = (ledger, q, now, options, live) => {
    const prs = ledger.openPrs?.prs;
    if (!prs || prsNote(ledger, now)) return [];
    const out = [...redJobs(ledger, prs, q, now, live, options), ...openJobs(ledger, prs, now, options, live)];
    return out.sort((a, b) => prank(a.priority) - prank(b.priority));
};

// An agent pull request, not a draft, revert or held one, red or conflicting, its head idle and no live claim on it.
const idleRed = (p, now, live) => {
    if (p.author !== "graphty-agent" || p.draft || p.branch.startsWith("revert/") || p.labels.includes("hold"))
        return false;
    const red = ["FAILURE", "ERROR"].includes(p.checks) || p.mergeable === "CONFLICTING";
    return red && now - Date.parse(p.headAt) >= RED_PR_IDLE_MS && !live.branches.has(p.branch);
};

const redJobs = (ledger, prs, q, now, live, options) => {
    const byNumber = new Map(q.map((i) => [i.number, i]));
    const out = [];
    const idle = prs.filter((p) => idleRed(p, now, live));
    // the stored list can be 30 minutes old: re-read each candidate's head just before offering it, so a push since
    // the list was read is no idle head (#11413: three jobs offered on heads pushed minutes before)
    const heads = idle.length ? (options.heads?.(idle.map((p) => p.branch)) ?? new Map()) : new Map();
    for (const stored of idle) {
        const headAt = new Date(Math.max(Date.parse(stored.headAt), heads.get(stored.branch) ?? 0)).toISOString();
        if (now - Date.parse(headAt) < RED_PR_IDLE_MS) continue;
        const p = { ...stored, headAt };
        // red only from a registry timeout in the pnpm setup (fetchAgentPrs sets it only on an unconflicted one): an
        // outside cause, re-run once and never a fix attempt (#11219: #10904 and #10715 were closed after two
        // "attempts" at reds none of their tests caused)
        if (p.outside) {
            out.push(rerunJob(p, now));
            continue;
        }
        // only the attempts naming this pull request's own branch: an issue's markers also carry an earlier branch's
        // attempts (#11791: #11773 read "3 fix attempts: close it" from #11284's, a merged branch for the same issue)
        const attempts = p.markers.filter((m) => m.kind === "fix attempt" && m.text?.split(/\s+/)[3] === p.branch);
        if (attempts.some((m) => now - m.at < RED_PR_IDLE_MS)) continue;
        // only the owner's code-owner review clears PR Integrity; an owner-review marker says the rest waits on him
        const ownerOnly =
            p.mergeable !== "CONFLICTING" && p.failing?.length && p.failing.every((n) => OWNER_CHECKS.has(n));
        const blocks = (ledger.blocked ?? [])
            .filter((b) => (b.prs ?? []).includes(p.number) && byNumber.has(b.issue))
            .map((b) => b.issue);
        const rank = Math.min(prank(p.priority), ...blocks.map((n) => prank(byNumber.get(n).priority)));
        const why = [
            p.checks === "FAILURE" || p.checks === "ERROR" ? "checks red" : "",
            p.mergeable === "CONFLICTING" ? "conflicts" : "",
        ]
            .filter(Boolean)
            .join(", ");
        out.push({
            kind: "fix-red",
            pr: p.number,
            branch: p.branch,
            priority: PRIORITIES[rank] ?? "none",
            issues: p.issues,
            blocks,
            attempts: attempts.length,
            why: `${why}, head ${Math.round((now - Date.parse(p.headAt)) / HOUR)} h old`,
            held:
                ownerOnly || p.markers.at(-1)?.kind === "owner-review"
                    ? "owner review"
                    : (inheritedWait(p, options.open ?? new Set(q.map((i) => i.number))) ?? markerWait(p)),
        });
    }
    return out;
};

// A fix-red no agent can move, from its markers (#11457): the newest `released` says it waits on the owner's review (an
// owner-guarded file: #9676 was offered every round after its job released it so), or the newest auto-merge marker
// turned it off until the app dry run passes (#11284). A conflict is agent work either way: never held for these.
const markerWait = (p) => {
    if (p.mergeable === "CONFLICTING") return null;
    const released = p.markers.findLast((m) => m.kind === "released");
    if (/owner's (code-owner )?review/i.test(released?.text ?? "")) return "owner review";
    const auto = p.markers.findLast((m) => m.kind.startsWith("auto-merge"));
    return auto?.kind === "auto-merge off" && /dry run/i.test(auto.text ?? "") ? "app dry run" : null;
};

// A fix-red red on an inherited break waits on master's fix while its cause is open: its newest marker past the claim
// ones (taken, released) is `inherited`, and the `waits on #N` it names is an open issue (#11538: #11386 was offered
// and counted startable with #11498 open). Its cause closed, merging master is agent work again; so is a conflict.
const inheritedWait = (p, open) => {
    if (p.mergeable === "CONFLICTING") return null;
    const m = p.markers.findLast((x) => x.kind !== "taken" && x.kind !== "released");
    if (m?.kind !== "inherited") return null;
    const cause = /\bwaits on #(\d+)/.exec(m.text ?? "")?.[1];
    if (!cause) return "inherited";
    return open.has(Number(cause)) ? `inherited: waits on #${cause}` : null;
};

// One re-run per head commit: a `rerun` marker after the head was committed holds the pull request instead.
const rerunJob = (p, now) => {
    const done = p.markers.some((m) => m.kind === "rerun" && m.at >= Date.parse(p.headAt));
    return {
        kind: "rerun",
        pr: p.number,
        branch: p.branch,
        priority: p.priority ?? "none",
        issues: p.issues,
        runs: p.outside.runs,
        why: `setup network error in ${p.outside.checks.join(", ")}, head ${Math.round((now - Date.parse(p.headAt)) / HOUR)} h old`,
        held: done ? "setup network error again after its one re-run" : null,
    };
};

const openJobs = (ledger, prs, now, options, live) => {
    const out = [];
    for (const g of ledger.groups.filter((x) => x.state === "ready" && x.branch)) {
        const ev = g.history.findLast((h) => h.event === "ready");
        const since = Date.parse(ev?.at ?? g.readySince);
        if (Number.isNaN(since) || now - since < OPEN_AFTER_MS || prs.some((p) => p.branch === g.branch)) continue;
        if (live.branches.has(g.branch) || (ev?.sha && options.isAncestor?.(ev.sha))) continue;
        const { issues, points } = size(g);
        if (issues > CAPS[groupClass(g)].issues || points > CAPS[groupClass(g)].points) continue; // over-cap: split first
        // the subagent rules hold a branch touching a red full run's failing lane until it clears (#10758)
        const inLane = laneHits(ledger.redLane, options.diff, g.branch);
        // pr-open refuses a branch whose every issue waits on another pull request (#9710: #9083 on #8596)
        const waits = g.members.map((m) =>
            liveWaits(ledger)
                .filter((w) => w.issue === m.n)
                .map((w) => w.on),
        );
        out.push({
            kind: "open",
            group: g.id,
            branch: g.branch,
            priority: PRIORITIES.find((p) => g.members.some((m) => m.priority === p)) ?? "none",
            issues: g.members.map((m) => m.n),
            why: `ready ${ev?.sha ?? "?"} ${Math.round((now - since) / HOUR)} h ago, no pull request`,
            held: openHeld(waits, inLane, ledger),
        });
    }
    return out;
};

const openHeld = (waits, inLane, ledger) => {
    if (waits.every((w) => w.length)) return `waits on ${[...new Set(waits.flat())].join(" ")}`;
    // a red master build holds every branch until it is fixed (#11376)
    if (masterRed(ledger)) return `red master build ${ledger.masterBuild.sha ?? ""}`.trim();
    return inLane.length ? `red full run lane ${hashes(ledger.redLane.issues)}: ${inLane.join(" ")}` : null;
};
// Only a failed build holds: unknown or unreadable holds nothing back, as for the lane.
const masterRed = (ledger) => ledger.masterBuild?.conclusion === "failure";

/**
 * Master's newest verdict: the newest success or failure among its 100 newest completed push builds of ci.yml, one
 * gh call (a canceled build is no verdict).
 * @param list `(args) => runs`, the `gh run list --json` rows
 * @returns `{ conclusion, sha }`, conclusion null when none of them reached a verdict
 */
export function fetchMasterBuild(list = ghRunList) {
    const runs = list(["--workflow", "ci.yml", "--branch", "master", "--event", "push", "--status", "completed"]);
    const v = runs.find((r) => r.conclusion === "success" || r.conclusion === "failure");
    return { conclusion: v?.conclusion ?? null, sha: v?.headSha?.slice(0, 9) ?? null };
}
const ghRunList = (args) => {
    ghAllowed();
    const out = execFileSync(
        "gh",
        ["run", "list", "-R", REPO, ...args, "--limit", "100", "--json", "conclusion,headSha"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    return JSON.parse(out);
};
const inLanePath = (file, paths) => paths.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p));
const laneHits = (lane, diff, branch) =>
    lane?.paths?.length && diff ? diff(branch).filter((f) => inLanePath(f, lane.paths)) : [];

const PRS_STALE_MS = 30 * 60_000;

/**
 * Why no fix-red or open job comes from the stored open pull requests: none stored, or stored over 30 minutes ago
 * (#11223: a 502 kept 22:19's list, and jobs offered fix-red jobs for pull requests fixed since).
 * @param ledger the ledger
 * @param now ms
 * @returns the note, or null when the list is fresh
 */
export function prsNote(ledger, now) {
    if (!ledger.openPrs) return "pull requests unknown: run check --fix (no fix-red or open jobs)";
    const age = now - Date.parse(ledger.openPrs.at);
    if (age <= PRS_STALE_MS) return null;
    const mins = Math.round(age / 60_000);
    let shown = mins < 120 ? `${mins} min` : `${Math.round(age / HOUR)} h`;
    if (Number.isNaN(age)) shown = "unknown age";
    return `pull requests stale ${shown}: check --fix could not read them (no fix-red or open jobs)`;
}

/**
 * Why the red full run's lane holds nothing back, or null when it was read whole.
 * @param ledger the ledger
 * @returns the note
 */
export function laneNote(ledger) {
    const lane = ledger.redLane;
    if (!lane) return "red full run lane unknown: run check --fix (finished branches in it still count as startable)";
    if (lane.error)
        return `red full run lane unreadable (${lane.error}): finished branches in it still count as startable`;
    if (lane.unknown?.length)
        return `red full run lane of ${hashes(lane.unknown)} unknown: no lane comment since its newest failed run`;
    return null;
}

// Pipeline jobs go before the issue jobs of their own and lower priorities.
const withPipeJobs = (issueJobs, pipe) => {
    const out = [];
    const rest = [...pipe];
    for (const j of issueJobs) {
        while (rest.length && prank(rest[0].priority) <= prank(j.priority)) out.push(rest.shift());
        out.push(j);
    }
    return [...out, ...rest];
};

const hashes = (numbers) => numbers.map((n) => `#${n}`).join(" ");
const ascii = (s) => s.replaceAll(/[^\x20-\x7e\n\t]/g, "?");

/**
 * The `jobs` lines, in the shape of `issue-queue.mjs jobs` plus the group and each member's test.
 * @param result from ledgerJobs()
 * @returns lines
 */
export function jobLines(result) {
    const held = (result.held ?? []).map((j) => `${jobLine(j)}; held: ${j.held}`);
    const lines = [...result.jobs.map((j) => jobLine(j)), ...held];
    const work = result.jobs.filter((j) => !j.kind);
    const issues = work.reduce((t, j) => t + j.issues.length, 0);
    const grouped = work.filter((j) => j.issues.length > 1).length;
    const red = result.jobs.filter((j) => j.kind === "fix-red").length;
    const open = result.jobs.filter((j) => j.kind === "open").length;
    const rerun = result.jobs.filter((j) => j.kind === "rerun").length;
    const pipe = (red || open ? `; ${red} fix-red, ${open} open` : "") + (rerun ? `; ${rerun} rerun` : "");
    const heldNote = held.length ? `; ${held.length} held` : "";
    lines.push(`${work.length} jobs, ${issues} issues, ${grouped} grouped${pipe}${heldNote}`);
    if (result.unjustified?.length) {
        lines.push(
            `unjustified blocks: ${hashes(result.unjustified)} -- critical/high blocked with no due time and no allowed reason: diagnose each, or rescan with a due time`,
        );
    }
    if (result.openEnded?.length) {
        lines.push(
            `open-ended waits: ${hashes(result.openEnded)} -- critical/high held by a wait with no due time: check its branch or pull request still moves, then wait again with --due or release it`,
        );
    }
    if (result.rescan.length || result.stale) {
        const why = result.stale ?? "not in the ledger";
        lines.push(`rescan: ${hashes(result.rescan) || "(none unscanned)"} -- start the free-queue scan (${why})`);
    }
    return lines;
}

const jobLine = (j) => {
    if (j.kind === "fix-red") {
        const close =
            j.attempts >= 2 ? `; ${j.attempts} fix attempts: close it, branch kept` : `; attempts ${j.attempts}`;
        const blocks = j.blocks.length ? `; blocks ${hashes(j.blocks)}` : "";
        return ascii(
            `fix-red #${j.pr} ${j.priority} ${j.branch} -- ${j.why}${blocks}; issues ${hashes(j.issues) || "none"}${close}`,
        );
    }
    if (j.kind === "rerun") {
        const cmds = j.runs.map((r) => `gh run rerun ${r} --failed`).join("; ");
        return ascii(
            `rerun #${j.pr} ${j.priority} ${j.branch} -- ${j.why}; issues ${hashes(j.issues) || "none"}; ${cmds}; then write pipeline-round: rerun ${j.branch} -- <reason> on the pull request; not a fix attempt`,
        );
    }
    if (j.kind === "open")
        return ascii(`open ${j.branch} ${j.priority} ${j.group} -- ${j.why}; issues ${hashes(j.issues)}`);
    if (j.unscanned) return `job ${hashes(j.issues)} ${j.priority} unscanned -- in no group of the ledger`;
    const pairs = j.issues.map((n, k) => n + ":" + j.tests[k]).join(" ");
    const tests = j.issues.length > 1 ? ` tests ${pairs}` : "";
    const why = j.why || "no reason given";
    return ascii(
        `job ${hashes(j.issues)} ${j.priority} ${j.group}${tests} -- ${why}; files ${j.files.join(" ") || "none named"}${afterNote(j)}`,
    );
};

// ---------------------------------------------------------------------------------------------------------------
// Drift against GitHub.

const parseMarker = (id, kind, rest) => {
    const words = rest.trim().split(/\s+/);
    const marker = { id, kind, text: rest.trim(), branch: null, sha: null, pr: null };
    if (kind === "taken") marker.branch = /branch ([^,\s]+)/.exec(rest)?.[1] ?? null;
    else if (kind !== "released") marker.branch = words[0] || null;
    if (kind === "ready") marker.sha = words[1] ?? null;
    if (kind === "opened") marker.pr = Number(/\/pull\/(\d+)/.exec(rest)?.[1]) || null;
    return marker;
};

/**
 * The newest state-changing `pipeline-round:` marker among trusted comments, ordered by comment databaseId (never
 * by time, so every reader picks the same one).
 * @param comments GraphQL IssueComment nodes with databaseId, author, editor, lastEditedAt, body
 * @param skip a marker kind to pass over (for the newest marker before a `released`)
 * @returns `{ id, kind, branch, sha, pr, text }`, or null
 */
export function newestMarker(comments, skip = null) {
    let best = null;
    for (const c of comments) {
        if (!trustedText(c)) continue;
        const m = STATE_MARKER.exec((c.body ?? "").split("\n")[0]);
        if (!m || (best && best.id > c.databaseId)) continue;
        if (m[1] === skip) continue;
        const marker = parseMarker(c.databaseId, m[1], m[2]);
        best = marker;
    }
    return best;
}

/**
 * What differs between the ledger and GitHub, each with the fix `check --fix` applies (or none, to report only).
 * @param ledger the ledger
 * @param facts `{ issues: Map n -> { state, labels, comments }, prs: Map pr -> { state, mergeable, headAt, checks },
 *   diffs?: Map branch -> [path], landed?: (sha) => boolean, branchLanded?: (branch, sinceMs) => boolean }` (diffs
 *   of ready branches against master; landed: on master but not on its first-parent line)
 * @param now ms
 * @param isAncestor `(sha) => boolean`: whether a commit is on origin/master
 * @returns `[{ group, issue?, kind, detail, fix? }]`, fix one of the transition descriptors applied by applyFix()
 */
export function drift(ledger, facts, now, isAncestor = () => false) {
    const out = [];
    const seen = new Map();
    for (const g of ledger.groups.filter((g) => isLive(g))) {
        for (const m of g.members) {
            if (seen.has(m.n))
                out.push({ group: g.id, issue: m.n, kind: "two-groups", detail: `also in ${seen.get(m.n)}` });
            seen.set(m.n, g.id);
        }
        out.push(...overCap(g, facts.diffs));
        if (g.state === "frozen") {
            out.push(...frozenDrift(ledger, g, facts.prs.get(g.pr), now));
            continue;
        }
        const landed = readyLanded(g, facts);
        if (landed) {
            out.push(landed);
            continue;
        }
        out.push(...memberDrift(g, facts.issues));
    }
    out.push(...prWaitDrift(ledger, facts), ...foldsOnlyDrift(ledger, facts));
    for (const w of liveWaits(ledger).filter((x) => pastDue(x, now))) {
        const why = `due ${w.due} passed`;
        out.push({ group: null, issue: w.issue, kind: "wait-due", detail: why, fix: { op: "end-wait", wait: w, why } });
    }
    for (const w of liveWaits(ledger).filter((w) => isX9(w))) {
        const sha = String(w.test).split(" ")[1];
        if (sha && isAncestor(sha)) {
            out.push({
                group: null,
                issue: w.issue,
                kind: "x9-landed",
                detail: `${sha} is on master`,
                fix: { op: "end-wait", wait: w },
            });
        }
    }
    return out;
}

// A class's folds-only period ends when its breach issue closes.
const foldsOnlyDrift = (ledger, facts) =>
    Object.entries(ledger.foldsOnly ?? {})
        .filter(([, n]) => facts.issues.get(n)?.state === "CLOSED")
        .map(([cls, n]) => ({
            group: null,
            issue: n,
            kind: "folds-only-closed",
            detail: `${cls} groups normally again`,
            fix: { op: "end-folds-only", cls },
        }));

// A wait target that names a pull request leads with it: `#N`, `pr:N`, `PR #N`, `pull request N`, maybe followed by
// prose ("pull request 8596 (member answers) merging"). A `#N` later in prose is a mention, never the target (#10171:
// "the next NeonLine failure, which now names the pixel (#9759)" ended when #9759 merged, and jobs offered #9739).
const PR_TARGET = /^(?:#|pr[:\s]\s*#?|pull request\s+#?)(\d+)\b/i;
const BRANCH_TARGET = /^(?:branch[:\s]\s*)?([\w.-]+\/[\w./-]+)(?:\s|$)/i;
// A name holding a date is a label, never a branch (#12041: "fullrun/2026-12-13T12" was followed as a branch, and its
// "2026-" read as the branch's issue failed every check's GraphQL query on issue 2026).
const DATED = /\d{4}-\d{2}-\d{2}/;

/**
 * The pull request a wait names outside a frozen group (a frozen group's merge or close settles its own waits):
 * `{ pr }` for a target that leads with a pull request, `{ branch }` for one that leads with a branch name
 * (`branch:` or `branch ` allowed), else null (a group id, or prose that only its due time ends).
 * @param ledger the ledger
 * @param w the wait
 * @returns `{ pr }`, `{ branch }` or null
 */
export function waitPrRef(ledger, w) {
    if (isX9(w) || resolveTarget(ledger, w.on)?.state === "frozen") return null;
    const text = String(w.on).trim();
    const pr = PR_TARGET.exec(text);
    if (pr) return { pr: Number(pr[1]) };
    const branch = BRANCH_TARGET.exec(text);
    return branch && !DATED.test(branch[1]) ? { branch: branch[1] } : null;
}

// A READY group whose branch reached master another way (combined into a branch that merged): its ready commit is on
// master but not on master's first-parent line. Only ready groups, and only by the ready commit: worktree-new.sh
// pushes a new branch at master's own commit, so a started group's tip on master means nothing yet.
const readyLanded = (g, facts) => {
    if (g.state !== "ready" || !facts.landed) return null;
    const sha = g.history.findLast((h) => h.event === "ready")?.sha;
    if (!sha || !facts.landed(sha)) return null;
    const detail = `${g.branch} ready at ${sha}, which is on master`;
    return { group: g.id, kind: "branch-merged", detail, fix: { op: "close", merged: true } };
};

// The issue a branch belongs to, from its name (`fix/11211-hover-after-zoom` -> 11211), or null. The number must be
// followed by a topic, so the year of a date (`x/2026-12-13`) is never read as an issue (#12041).
const branchIssue = (branch) => Number(/^[\w.-]+\/(\d+)-(?!\d)/.exec(branch ?? "")?.[1]) || null;

// Whether the branch's job was released after `since`: the newest marker on its issue is a `released` written then.
const branchReleased = (facts, branch, since) => {
    const comments = facts.issues.get(branchIssue(branch))?.comments ?? [];
    const m = newestMarker(comments);
    if (m?.kind !== "released") return false;
    return Date.parse(comments.find((c) => c.databaseId === m.id)?.createdAt) > since;
};

// Waits on a pull request that merged or closed end: nothing is left to wait for. A wait on a branch ends only on what
// happened after it began -- its newest pull request merging or closing, a commit reaching master another way, or its
// job being released -- since an older closed pull request of the branch says nothing about the job now on it (#11582:
// #11503's wait on fix/11211-hover-after-zoom ended twice on #11363, closed hours before the wait, while a new job ran).
const prWaitDrift = (ledger, facts) =>
    liveWaits(ledger).flatMap((w) => {
        const ref = waitPrRef(ledger, w);
        const since = Date.parse(w.since);
        let pr = ref?.pr ? facts.prs.get(ref.pr) : ref?.branch && facts.branchPrs?.get(ref.branch);
        // a missing closedAt parses to NaN, which is never after the wait
        const closedAfter = Date.parse(pr?.closedAt) > since;
        if (ref?.branch && !closedAfter) pr = null;
        const landed = ref?.branch && facts.branchLanded?.(ref.branch, since);
        const released = ref?.branch && branchReleased(facts, ref.branch, since);
        if (pr?.state !== "MERGED" && pr?.state !== "CLOSED" && !landed && !released) return [];
        let why = landed ? `${ref.branch} landed on master` : `${ref.branch} job released`;
        if (pr?.state === "MERGED" || pr?.state === "CLOSED")
            why = `#${pr.number ?? ref.pr} ${pr.state === "MERGED" ? "merged" : "closed unmerged"}`;
        return [
            {
                group: null,
                issue: w.issue,
                kind: "wait-target-done",
                detail: why,
                fix: { op: "end-wait", wait: w, why },
            },
        ];
    });

// A ready branch's class is read from its diff too, so a group declared docs that changed source is over the source
// cap, and the round splits it rather than open it.
const overCap = (g, diffs) => {
    const diff = g.branch ? diffs?.get(g.branch) : null;
    const cls = diff?.length ? riskiest([groupClass(g), classOf(diff)]) : groupClass(g);
    const { issues, points } = size(g);
    if (issues <= CAPS[cls].issues && points <= CAPS[cls].points) return [];
    const read = cls === groupClass(g) ? "" : `, read from the diff of ${g.branch}`;
    return [{ group: g.id, kind: "over-cap", detail: `${issues} issues, ${points} points (${cls}${read})` }];
};

const frozenDrift = (ledger, g, pr, now) => {
    if (!pr) return [{ group: g.id, kind: "unreadable", detail: `pull request #${g.pr} could not be read` }];
    if (pr.state === "MERGED")
        return [{ group: g.id, kind: "merged", detail: `#${g.pr} merged`, fix: { op: "close", merged: true } }];
    if (pr.state === "CLOSED") {
        return [
            { group: g.id, kind: "closed", detail: `#${g.pr} closed unmerged`, fix: { op: "close", merged: false } },
        ];
    }
    // Only waits for a frozen group to merge expire this way (follow-up waits, X8); an X6 or X9 wait is a dependency.
    const waiting = liveWaits(ledger).filter((w) => resolveTarget(ledger, w.on) === g && FOLLOW_UP_WAIT.test(w.test));
    if (!waiting.length) return [];
    const heldLong = g.held && now - Date.parse(g.frozen ?? g.created) > WAIT_LIMIT_MS;
    const stuck = pr.checks === "FAILURE" || pr.mergeable === "CONFLICTING";
    const red = !g.held && stuck && now - Date.parse(pr.headAt) > RED_PR_IDLE_MS;
    if (!heldLong && !red) return [];
    const reason = heldLong ? "owner-held over 24 hours" : "red or conflicting with no new commit in 6 hours";
    return waiting.map((w) => ({
        group: g.id,
        issue: w.issue,
        kind: "wait-expired",
        detail: reason,
        fix: { op: "expire-wait", wait: w, reason },
    }));
};

// One member's own finding (unreadable, closed, released), or its newest state-changing marker for the group.
const memberFinding = (g, m, f) => {
    if (!f) return { finding: { group: g.id, issue: m.n, kind: "unreadable", detail: "issue could not be read" } };
    if (f.state === "CLOSED") {
        const fix = g.state === "proposed" ? { op: "release", issue: m.n, why: "issue closed" } : undefined;
        return { finding: { group: g.id, issue: m.n, kind: "member-closed", detail: `#${m.n} closed`, fix } };
    }
    // A proposed member's markers count only while a claim holds it: old markers of a finished job are history.
    if (g.state === "proposed" && !f.labels.includes("in-progress")) return {};
    const marker = newestMarker(f.comments ?? []);
    if (marker?.kind !== "released") return { marker };
    if (g.state === "proposed") return {};
    // A released member leaves; what the job did before it (for example `opened` with Refs) still moves the group.
    const fix = { op: "release", issue: m.n, why: marker.text };
    const finding = { group: g.id, issue: m.n, kind: "released", detail: marker.text, fix };
    return { finding, marker: newestMarker(f.comments, "released") };
};

// The state change the group's newest marker asks for. A started or ready group folds into another branch's group
// only when every member's newest marker is that branch's `ready` or `opened` (a combined branch finished, or a job
// continued on a new branch): a `taken` alone may still be abandoned, and one member re-taken elsewhere is not the
// group moving. Anything short of that is reported only (`branch`).
const markerFinding = (g, newest, unanimous) => {
    const detail = `newest marker: ${newest.kind} ${newest.text}`;
    const { branch } = newest;
    const moved = ["started", "ready"].includes(g.state) && branch && g.branch && branch !== g.branch;
    if (moved && unanimous && ["ready", "opened"].includes(newest.kind)) {
        const fix = { op: "fold", branch, marker: newest.kind, sha: newest.sha, pr: newest.pr };
        return { group: g.id, kind: "combined", detail: `${detail}; ${g.branch} goes into ${branch}`, fix };
    }
    if (moved) return { group: g.id, kind: "branch", detail: `ledger says ${g.branch}; ${detail}` };
    if (newest.kind === "opened" && newest.pr) {
        return { group: g.id, kind: "opened", detail, fix: { op: "freeze", pr: newest.pr, branch } };
    }
    if (newest.kind === "ready" && g.state !== "ready") {
        return { group: g.id, kind: "ready", detail, fix: { op: "ready", sha: newest.sha, branch } };
    }
    if (newest.kind !== "ready" && g.state === "proposed" && branch) {
        return { group: g.id, kind: "started", detail, fix: { op: "start", branch } };
    }
    return null;
};

// The members of a proposed group a job took: those whose own newest marker (counted only while a claim holds them)
// names the same branch. A `taken` marker is written on every issue of its job, so this is the job's issue list, and
// a join (`taken ... joins ready <branch>` on one member) takes that member alone.
const markerIssues = (g, newest, issues) =>
    g.members
        .filter((m) => counted(m))
        .filter((m) => {
            const marker = memberFinding(g, m, issues.get(m.n)).marker;
            return marker && marker.branch === newest.branch;
        })
        .map((m) => m.n);

const memberDrift = (g, issues) => {
    const out = [];
    let newest = null;
    const staying = [];
    for (const m of g.members.filter((x) => counted(x))) {
        const { finding, marker } = memberFinding(g, m, issues.get(m.n));
        if (finding) out.push(finding);
        if (!finding || finding.kind !== "released") staying.push(marker);
        if (marker && (!newest || marker.id > newest.id)) newest = marker;
    }
    const finished = (x) => x?.branch === newest.branch && ["ready", "opened"].includes(x.kind);
    const unanimous = Boolean(newest) && staying.every((x) => finished(x));
    const last = newest && markerFinding(g, newest, unanimous);
    if (last?.fix) last.fix.issues = g.state === "proposed" ? markerIssues(g, newest, issues) : null;
    if (last) out.push(last);
    return out;
};

/**
 * Applies one drift finding's fix.
 * @param ledger the ledger
 * @param finding from drift()
 * @param now ms
 * @returns one line
 */
export function applyFix(ledger, finding, now) {
    const { fix } = finding;
    if (fix.op === "close") return close(ledger, finding.group, fix.merged, now);
    if (fix.op === "release")
        return `${release(ledger, finding.group, fix.issue, fix.why, now).id} released #${fix.issue}`;
    if (fix.op === "end-wait" || fix.op === "expire-wait") return settleWait(ledger, fix, now);
    if (fix.op === "end-folds-only") return foldsOnly(ledger, fix.cls, null);
    const group = groupById(ledger, finding.group);
    if (fix.op === "fold") return fold(ledger, group, fix, now);
    const host = ledger.groups.find(
        (g) => g !== group && isLive(g) && ((fix.branch && g.branch === fix.branch) || (fix.pr && g.pr === fix.pr)),
    );
    if (host) return absorb(ledger, host, group, now, fix.issues);
    if (fix.op === "start")
        return `${start(ledger, group.id, fix.branch, now, fix.issues).id} started on ${fix.branch}`;
    // A proposed group whose job already finished: only the issues the job took move on.
    const moved = group.state === "proposed" ? start(ledger, group.id, fix.branch, now, fix.issues) : group;
    if (fix.branch && !moved.branch) moved.branch = fix.branch;
    if (fix.op === "ready") {
        ready(ledger, moved.id, fix.sha, now);
        return `${moved.id} ready at ${fix.sha}`;
    }
    if (fix.op === "freeze") return `${freeze(ledger, moved.id, fix.pr, now).id} frozen on #${fix.pr}`;
    throw new Error(`unknown fix ${fix.op}`);
}

// One job took issues of several ledger groups on one branch (its taken marker is on each of them), or an issue
// joined a ready branch: the branch's group takes in only the issues the job took (every member when `issues` is
// null), as it is, cap or not (check reports a group over the cap). The rest of a proposed group stays proposed.
const absorb = (ledger, host, group, now, issues, how = "same branch") => {
    const at = new Date(now).toISOString();
    const part = issues?.length && group.state === "proposed" ? splitOff(ledger, group, issues, at) : group;
    const taken = part.members.map((m) => m.n);
    host.members.push(...part.members.map((m) => ({ ...m, test: m.test === "lead" ? "legacy" : m.test })));
    event(host, at, "absorb", { why: `${part.id} was taken on the ${how}`, issues: taken });
    part.state = "dissolved";
    part.closed = at;
    event(part, at, "dissolve", { why: `absorbed into ${host.id} (${how})` });
    const rest = part === group ? "" : `; ${group.id} keeps ${hashes(group.members.map((m) => m.n))}`;
    return `${part.id} (${hashes(taken)}) absorbed into ${host.id} (${how})${rest}`;
};

// Issues of a started or ready group went on to another branch (combined from several finished branches, or a job
// continued on a new one): they move to that branch's group, made on the first fold, which keeps the old branches
// as aliases and takes over their waits. The old group is dissolved with its history and `supersededBy`; the
// marker's state (taken, ready, opened) then applies to the new group.
const fold = (ledger, group, fix, now) => {
    const at = new Date(now).toISOString();
    let host = ledger.groups.find((g) => g !== group && isLive(g) && g.branch === fix.branch);
    if (!host) {
        const lead = Number(/\/(\d+)-/.exec(fix.branch)?.[1]) || group.lead;
        host = { ...createShell(ledger, lead, { why: `combined branch ${fix.branch}` }, at), members: [] };
        Object.assign(host, { state: "started", branch: fix.branch, started: at });
        host.history = [{ at, event: "combine", by: process.env.CLAUDE_CODE_SESSION_ID ?? "cli", branch: fix.branch }];
        ledger.groups.push(host);
    }
    const line = absorb(ledger, host, group, now, null, `combined branch ${fix.branch}`);
    group.supersededBy = host.id;
    event(group, at, "superseded", { by: host.id, branch: fix.branch });
    host.aliases = [...new Set([...host.aliases, group.branch, ...(group.aliases ?? [])])];
    host.files = [...new Set([...host.files, ...(group.files ?? [])])];
    const moved = liveWaits(ledger).filter((w) => w.on === group.id || w.on === group.branch);
    for (const w of moved) w.on = host.id;
    // A later old group of a branch that already opened: its waits go to the follow-up group, as freeze moved the rest.
    if (host.state === "frozen")
        toFollowUp(
            ledger,
            host,
            moved.filter((w) => !isX9(w)),
            now,
        );
    if (fix.marker === "ready" && host.state === "started") ready(ledger, host.id, fix.sha, now);
    if (fix.marker === "opened" && fix.pr && host.state !== "frozen") freeze(ledger, host.id, fix.pr, now);
    return `${line}; ${host.id} ${host.state}`;
};

const settleWait = (ledger, fix, now) => {
    const at = new Date(now).toISOString();
    const w = ledger.waits.find(
        (x) => x.issue === fix.wait.issue && x.on === fix.wait.on && x.since === fix.wait.since,
    );
    const ending = fix.op === "end-wait";
    if (w && ending) w.ended = `${at} ${fix.why ?? "landed"}`;
    if (w && !ending) w.expired = `${at} ${fix.reason}`;
    return `wait of #${fix.wait.issue} on ${fix.wait.on} ${ending ? "ended" : "expired"}`;
};

// ---------------------------------------------------------------------------------------------------------------
// Combining finished branches.

const originOf = (g) => g.origin ?? g.history.find((h) => h.event === "split" && h.from)?.from ?? g.id;

// The area a docs or tests change belongs to, for T6: its design/ or tools/ subfolder, else its package (top-level
// folder), else the repository root.
const areaOf = (file) => {
    const parts = file.split("/");
    if (parts.length > 2 && ["design", "tools"].includes(parts[0])) return `${parts[0]}/${parts[1]}`;
    return parts.length > 1 ? parts[0] : ".";
};

// Whether a trusted `taken` marker for exactly this branch says the job fixes the red.
const isRedFix = (comments, branch) =>
    comments.some((c) => {
        const line = trustedText(c) ? (c.body ?? "").split("\n")[0] : "";
        const taken = line.startsWith("pipeline-round: taken") && /branch ([^,\s]+)/.exec(line)?.[1] === branch;
        return taken && /fixes the red/i.test(line);
    });

// One member of a branch to combine: `{ reason }` when it keeps the branch out, else `{ sha }` of its ready marker.
const memberRefusal = (n, f, branch) => {
    const out = f && excluded(f);
    if (out) return { reason: `#${n}: ${out}` };
    const comments = f?.comments ?? [];
    if (isRedFix(comments, branch)) return { reason: "a red-master fix (it opens on its own)" };
    const newest = newestMarker(comments);
    if (!newest || newest.kind === "released") return {};
    if (newest.kind !== "ready") return { reason: `running (newest marker on #${n} is ${newest.kind})` };
    if (newest.branch !== branch) return { reason: `#${n} is ready on ${newest.branch}, not ${branch}` };
    return { sha: newest.sha };
};

// Why a ready group's branch may not be combined now, or null.
const combineRefusal = (g, facts) => {
    if (!g.branch) return "no branch";
    if (g.held || g.parked) return `held (${g.held ?? g.parked})`;
    const pr = facts.openPrs.get(g.branch);
    if (pr) return `open pull request #${pr}`;
    let readySha = null;
    for (const m of g.members.filter((x) => counted(x))) {
        const r = memberRefusal(m.n, facts.issues.get(m.n), g.branch);
        if (r.reason) return r.reason;
        readySha = r.sha ?? readySha;
    }
    const tip = facts.tips.get(g.branch);
    if (!tip) return "not on origin";
    if (!readySha || !(tip.startsWith(readySha) || readySha.startsWith(tip))) {
        return "its tip is not its ready marker's commit (a job may be running)";
    }
    return null;
};

/**
 * Families of finished, unopened branches that may be merged into one new branch from master and opened as one
 * pull request (design/ci/issue-grouping.md section 4, "Combining finished branches"). Branches are linked when they
 * came from one ledger group, when T6 holds (both docs or tests, in one package, design/ or tools/ subfolder), or by
 * a rubric test the round judged (`links`). A family stays within its class's cap and never mixes a branch that
 * touches the owner-guarded files with one that does not. Branches with an open pull request, a red-master fix, a
 * running job or a moved tip are refused.
 * @param ledger the ledger (after check --fix)
 * @param facts `{ issues: Map n -> { labels, comments }, openPrs: Map branch -> pr|null, tips: Map branch -> sha,
 *   diffs: Map branch -> [path] }`
 * @param options `{ links: [{ a, b, test }] (issue numbers), guard: RegExp of GUARD_PATHS }`
 * @returns `{ families, refused, judge }`
 */
export function combinePlan(ledger, facts, options = {}) {
    const { links = [], guard = null } = options;
    const refused = [];
    const pool = [];
    for (const g of ledger.groups.filter((x) => x.state === "ready")) {
        const reason = combineRefusal(g, facts);
        if (reason) refused.push({ group: g.id, branch: g.branch, reason });
        else pool.push(candidate(g, facts, guard));
    }
    pool.sort((x, y) => String(x.g.readySince).localeCompare(String(y.g.readySince)));
    const families = [];
    const rest = [...pool];
    while (rest.length) {
        const family = growFamily(rest.shift(), rest, links);
        if (family) families.push(family);
    }
    return { families, refused, judge: judgePairs(pool, families) };
}

const candidate = (g, facts, guard) => {
    const diff = facts.diffs.get(g.branch) ?? [];
    return {
        g,
        diff,
        cls: riskiest([groupClass(g), classOf(diff)]),
        guarded: Boolean(guard && diff.some((f) => guard.test(f))),
        critical: g.members.some((m) => critical(facts.issues.get(m.n) ?? { labels: [] })),
        areas: new Set(diff.map((f) => areaOf(f))),
    };
};

const holds = (x, n) => x.g.members.some((m) => m.n === n);

// Why two ready branches belong together: one ledger group, a test the round judged, or T6. A critical branch links
// only by its group or by T1 or T2 (rubric X2).
const linkBetween = (a, b, links) => {
    if (originOf(a.g) === originOf(b.g)) return { test: "same group", why: `both from ${originOf(a.g)}` };
    const given = links.find((l) => (holds(a, l.a) && holds(b, l.b)) || (holds(a, l.b) && holds(b, l.a)));
    const critical = a.critical || b.critical;
    if (given && (!critical || ["T1", "T1-fold", "T2"].includes(given.test))) {
        return { test: given.test, why: `#${given.a} and #${given.b}` };
    }
    const shared = [...a.areas].filter((x) => b.areas.has(x));
    if (a.cls !== "source" && b.cls !== "source" && !critical && shared.length) {
        return { test: "T6", why: shared.join(" ") };
    }
    return null;
};

// The family's class when it fits that class's cap, else null.
const familyClass = (family) => {
    const cls = riskiest(family.map((x) => x.cls));
    const issues = family.reduce((t, x) => t + size(x.g).issues, 0);
    const points = family.reduce((t, x) => t + size(x.g).points, 0);
    return issues <= CAPS[cls].issues && points <= CAPS[cls].points ? cls : null;
};

// A family grown from its oldest branch: each branch added links to one already in, shares its guarded-ness, and
// keeps the family within the cap; a T6 link holds only while the family stays docs or tests. Null for a lone branch.
const growFamily = (seed, rest, links) => {
    const family = [seed];
    const edges = [];
    for (let grew = true; grew;) {
        grew = false;
        for (const x of [...rest]) {
            const cls = x.guarded === seed.guarded && familyClass([...family, x]);
            const from = cls && family.find((f) => linkBetween(f, x, links));
            const edge = from && { from: from.g.branch, to: x.g.branch, ...linkBetween(from, x, links) };
            if (!edge || (cls === "source" && [...edges, edge].some((e) => e.test === "T6"))) continue;
            edges.push(edge);
            family.push(x);
            rest.splice(rest.indexOf(x), 1);
            grew = true;
        }
    }
    if (family.length < 2) return null;
    // Named after the seed's lead, never the name of a branch already in the family (an earlier combined branch).
    const used = new Set(family.flatMap((x) => [x.g.branch, ...(x.g.aliases ?? [])]));
    const base = `${seed.g.branch.split("/")[0]}/${seed.g.lead}-batch`;
    let branch = base;
    let k = 1;
    while (used.has(branch)) branch = `${base}-${++k}`;
    return {
        class: familyClass(family),
        groups: family.map((x) => x.g.id),
        branches: family.map((x) => x.g.branch),
        issues: family.flatMap((x) => x.g.members.filter((m) => counted(m)).map((m) => m.n)),
        links: edges,
        branch,
    };
};

// Pairs of ready branches in different families that change the same file: the round judges whether a rubric test
// holds and passes it back with --link.
const judgePairs = (pool, families) => {
    const together = new Map(families.flatMap((f) => f.branches.map((b) => [b, f])));
    const out = [];
    for (const [k, a] of pool.entries()) {
        for (const b of pool.slice(k + 1)) {
            const same = together.has(a.g.branch) && together.get(a.g.branch) === together.get(b.g.branch);
            const files = a.diff.filter((f) => b.diff.includes(f));
            if (!same && files.length) out.push({ a: a.g.branch, b: b.g.branch, files, leads: [a.g.lead, b.g.lead] });
        }
    }
    return out;
};

/**
 * The `combine-plan` lines.
 * @param plan from combinePlan()
 * @returns lines
 */
export function combineLines(plan) {
    const lines = plan.families.map((f) => {
        const links = f.links.map((l) => `${l.from}~${l.to} ${l.test} (${l.why})`).join("; ");
        return `family ${f.class} ${hashes(f.issues)} -- branches ${f.branches.join(" ")}; links ${links}; combine into ${f.branch}`;
    });
    for (const r of plan.refused) lines.push(`refused ${r.branch ?? r.group}: ${r.reason}`);
    for (const j of plan.judge) {
        lines.push(
            `judge ${j.a} ${j.b}: both change ${j.files.join(" ")} (when a rubric test holds, run again with --link ${j.leads[0]}:${j.leads[1]}:<T#>)`,
        );
    }
    lines.push(
        `${plan.families.length} families, ${plan.families.reduce((t, f) => t + f.branches.length, 0)} branches`,
    );
    return ascii(lines.join("\n")).split("\n");
}

/**
 * Starts or ends a class's T1-folds-only period (design/ci/issue-grouping.md section 9, "Two breaches in a week").
 * @param ledger the ledger
 * @param cls docs, tests or source
 * @param n the breach issue, or null to end it
 * @returns one line
 */
export function foldsOnly(ledger, cls, n) {
    if (!CLASSES.includes(cls)) throw new Refused(`class must be one of ${CLASSES.join(", ")}`);
    ledger.foldsOnly ??= {};
    if (n === null) {
        delete ledger.foldsOnly[cls];
        return `${cls} groups normally again`;
    }
    ledger.foldsOnly[cls] = n;
    return `${cls} groups only by T1 folds until #${n} closes`;
}

// ---------------------------------------------------------------------------------------------------------------
// Metrics.

const median = (xs, q = 0.5) => {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};
const share = (part, whole) => (whole ? Number((part / whole).toFixed(3)) : null);

/**
 * Throughput and guardrails (design section "Monitoring") from the ledger and the pull requests closed in the window.
 * A pull request is grouped when it closes two or more issues or its ledger group has two or more members; one
 * grouped before `groupedSince` (the rubric going live) counts as neither grouped nor single.
 * @param ledger the ledger
 * @param prs `[{ number, state, createdAt, mergedAt, closedAt, closes, lastCommitAt }]`
 * @param now ms
 * @param groupedSince ISO time or ms
 * @param capSince class -> ISO time its cap last changed: a class's guardrails count only pull requests opened since
 * @returns the metrics record
 */
export function metrics(ledger, prs, now, groupedSince = RUBRIC_LIVE, capSince = CAP_SINCE) {
    const groupedPr = new Set(ledger.groups.filter((g) => g.pr && size(g).issues >= 2).map((g) => g.pr));
    const multi = (p) => p.closes >= 2 || groupedPr.has(p.number);
    const isGrouped = (p) => multi(p) && Date.parse(p.createdAt) >= new Date(groupedSince).getTime();
    const stats = (list) => {
        const merged = list.filter((p) => p.mergedAt);
        const unmerged = list.filter((p) => !p.mergedAt);
        const hours = merged.map((p) => (Date.parse(p.mergedAt) - Date.parse(p.createdAt)) / HOUR);
        const late = list.filter((p) => p.lastCommitAt && Date.parse(p.lastCommitAt) > Date.parse(p.createdAt));
        return {
            n: list.length,
            merged: merged.length,
            closedUnmergedRate: share(unmerged.length, list.length),
            p75MergeHours: hours.length ? Number(median(hours, 0.75).toFixed(2)) : null,
            commitAfterOpenShare: share(late.length, list.length),
        };
    };
    const grouped = stats(prs.filter((p) => isGrouped(p)));
    const single = stats(prs.filter((p) => !multi(p)));
    // A grouped pull request outside the ledger counts as source, the strictest class.
    const prClass = new Map(ledger.groups.filter((g) => g.pr).map((g) => [g.pr, groupClass(g)]));
    const byClass = Object.fromEntries(
        CLASSES.map((cls) => [
            cls,
            stats(
                prs.filter(
                    (p) =>
                        isGrouped(p) &&
                        (prClass.get(p.number) ?? "source") === cls &&
                        Date.parse(p.createdAt) >= Date.parse(capSince[cls] ?? 0),
                ),
            ),
        ]),
    );
    const merged = prs.filter((p) => p.mergedAt);
    const count = (state) => ledger.groups.filter((g) => g.state === state).length;
    const waits = liveWaits(ledger);
    const releases = ledger.groups.flatMap((g) =>
        g.history.filter((h) => h.event === "release" && /not part/.test(h.why ?? "")),
    );
    const memberCount = ledger.groups.reduce((t, g) => t + g.members.filter((m) => counted(m)).length, 0);
    // The guardrail counts only the waits grouping makes (an issue waiting for a group's branch or pull request, T1 to
    // T5 or X8). An X6 wait is a dependency the issue has grouped or not (the owner, another branch, a measurement):
    // counted beside it, never a breach (#10795: all 96 waits over 24 hours were X6).
    const over24h = waits.filter((w) => now - Date.parse(w.since) > WAIT_LIMIT_MS && !isX9(w));
    const oldWaits = over24h.filter((w) => FOLLOW_UP_WAIT.test(w.test)).length;
    const ledgerStats = {
        proposed: count("proposed"),
        started: count("started"),
        ready: count("ready"),
        frozen: count("frozen"),
        parked: ledger.groups.filter((g) => isLive(g) && g.parked).length,
        waiting: waits.length,
        waitsOver24h: oldWaits,
        dependencyWaitsOver24h: over24h.length - oldWaits,
        releasedNotPartShare: share(releases.length, releases.length + memberCount),
    };
    // Each class's guardrails apply once that class has 10 grouped pull requests in the window (fewer is "not yet
    // measured"; docs and tests rarely reach 20 in a week); a breach lowers that class's cap.
    const perClass = CLASSES.flatMap((cls) => {
        const s = byClass[cls];
        const applies = s.n >= CLASS_GUARD_MIN;
        const guard = (name, value, ok) => ({
            name: `${name}, grouped, ${cls}`,
            class: cls,
            value,
            applies: applies && value !== null,
            breach: applies && value !== null && !ok,
        });
        return [
            guard(
                "closed-unmerged rate",
                s.closedUnmergedRate,
                s.closedUnmergedRate <= Math.min(0.03, 2 * (single.closedUnmergedRate ?? 1)),
            ),
            guard("commit after opening", s.commitAfterOpenShare, s.commitAfterOpenShare <= 0.3),
            guard("75th percentile hours to merge", s.p75MergeHours, s.p75MergeHours <= 4),
        ];
    });
    const guard = (name, value, ok) => ({ name, value, applies: value !== null, breach: value !== null && !ok });
    const guardrails = [
        ...perClass,
        {
            ...guard(
                "members released as not part",
                ledgerStats.releasedNotPartShare,
                ledgerStats.releasedNotPartShare <= 0.15,
            ),
            applies: memberCount >= 20,
            breach: memberCount >= 20 && ledgerStats.releasedNotPartShare > 0.15,
        },
        { name: "grouping waits over 24 hours", value: oldWaits, applies: true, breach: oldWaits > 0 },
    ];
    return {
        at: new Date(now).toISOString(),
        windowDays: 7,
        // How many merges the two ratios cover: a window with too few is too few to judge, not a bad ratio (#12049).
        mergedPrs: merged.length,
        issuesPerMergedPr: merged.length
            ? Number((merged.reduce((t, p) => t + p.closes, 0) / merged.length).toFixed(2))
            : null,
        multiFixShare: share(merged.filter((p) => p.closes >= 2).length, merged.length),
        grouped,
        byClass,
        single,
        ledger: ledgerStats,
        guardrails,
        breaches: guardrails.filter((g) => g.breach).map((g) => g.name),
    };
}

/**
 * The one-line summary the round's last line carries.
 * @param ledger the ledger
 * @returns the line
 */
export function summary(ledger) {
    const c = (s) => ledger.groups.filter((g) => g.state === s).length;
    const waiting = liveWaits(ledger).length;
    const parked = ledger.groups.filter((g) => isLive(g) && g.parked).length;
    const grouped = ledger.groups.filter((g) => g.state === "frozen" && size(g).issues >= 2).length;
    // owner waits stay (only he ends them) but are named, so they never read as running work
    const owner = liveWaits(ledger).filter((w) => /^owner/.test(String(w.on))).length;
    const held = owner ? `; ${owner} owner-blocked` : "";
    const folds = Object.entries(ledger.foldsOnly ?? {}).map(([cls, n]) => `; ${cls} T1 folds only (#${n})`);
    return `groups: ${c("started")} started, ${c("ready")} ready, ${waiting} waiting, ${c("frozen")} frozen, ${parked} parked, ${grouped} grouped PRs open; ${c("proposed")} proposed${held}${folds.join("")}`;
}

// ---------------------------------------------------------------------------------------------------------------
// GitHub.

function graphql(query) {
    ghAllowed();
    try {
        const out = execFileSync("gh", ["api", "graphql", "-f", `query=${query}`], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            maxBuffer: 1 << 28,
        });
        return JSON.parse(out).data;
    } catch (error) {
        throw ghError(error);
    }
}

/**
 * A failed `gh api graphql` as an error whose message is gh's own text (execFileSync's message starts with the whole
 * query, which cut gh's reason off every one-line report, #11385), carrying the partial `data` and the GraphQL
 * `errors` GitHub answered with, when it answered.
 * @param error execFileSync's error
 * @returns the error
 */
export function ghError(error) {
    let body;
    try {
        body = JSON.parse(error.stdout ?? "");
    } catch {
        body = undefined;
    }
    const said = String(error.stderr ?? "").trim() || body?.errors?.map((e) => e.message).join("; ");
    const out = new Error(`gh api graphql: ${(said || String(error.message).split("\n")[0]).replaceAll("\n", " ")}`);
    out.data = body?.data;
    out.errors = body?.errors;
    return out;
}

const ACTOR = "{ __typename login }";
const [OWNER, NAME] = REPO.split("/");

// A pull request node's state, mergeability and head commit (an issue's number read as a pull request has no fields).
const prFact = (v) => {
    const head = v.commits?.nodes?.[0]?.commit;
    return {
        state: v.state,
        mergeable: v.mergeable,
        headAt: head?.committedDate ?? null,
        checks: head?.statusCheckRollup?.state ?? null,
    };
};

// One aliased node of fetchFacts' query into its map: `i` an issue, `p` a pull request, `h` a branch's newest one.
const storeFact = (out, key, v, branchList) => {
    if (key.startsWith("h")) {
        if (v.nodes?.[0]) out.branchPrs.set(branchList[Number(key.slice(1))], v.nodes[0]);
    } else if (key.startsWith("i")) {
        out.issues.set(v.number, {
            state: v.state,
            labels: v.labels.nodes.map((l) => l.name),
            comments: v.comments?.nodes ?? [],
        });
    } else if (v.number) out.prs.set(v.number, prFact(v));
};

/**
 * Issue and pull request facts in batches of 40 per GraphQL query (aliases), never one call per issue.
 * @param numbers issue numbers
 * @param prNumbers pull request numbers
 * @param run `(query) => data`
 * @param comments whether to read each issue's last 30 comments (for markers)
 * @param branches branch names whose newest pull request (any state) to read
 * @param unread when given, a query GitHub answered in part keeps what it read and pushes each error's message here
 *   instead of failing (check: one bad wait target must not stop the round, #12041)
 * @returns `{ issues: Map, prs: Map, branchPrs: Map branch -> { number, state, closedAt } }`
 */
export function fetchFacts(numbers, prNumbers, run = graphql, comments = false, branches = [], unread = null) {
    const out = { issues: new Map(), prs: new Map(), branchPrs: new Map() };
    const branchList = [...new Set(branches)].filter((b) => /^[\w./-]+$/.test(b));
    const commentPart = comments
        ? `comments(last: 30) { nodes { databaseId createdAt body author ${ACTOR} editor ${ACTOR} lastEditedAt } }`
        : "";
    const items = [
        ...[...new Set(numbers)].map(
            (n) => `i${n}: issue(number: ${n}) { number state labels(first: 30) { nodes { name } } ${commentPart} }`,
        ),
        ...[...new Set(prNumbers)].map(
            (n) =>
                `p${n}: issueOrPullRequest(number: ${n}) { ... on PullRequest { number state mergeable commits(last: 1) { nodes { commit { committedDate statusCheckRollup { state } } } } } }`,
        ),
        ...branchList.map(
            (b, i) =>
                `h${i}: pullRequests(headRefName: "${b}", first: 1, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { number state closedAt } }`,
        ),
    ];
    for (let k = 0; k < items.length; k += 40) {
        const query = `query { repository(owner: "${OWNER}", name: "${NAME}") { ${items.slice(k, k + 40).join("\n")} } }`;
        let data;
        try {
            data = run(query);
        } catch (error) {
            if (!unread || !error.data?.repository || !error.errors?.length) throw error;
            data = error.data;
            unread.push(...error.errors.map((e) => e.message));
        }
        for (const [key, v] of Object.entries(data?.repository ?? {})) if (v) storeFact(out, key, v, branchList);
    }
    return out;
}

const SEARCH_QUERY = (q, after) => {
    const page = after ? `, after: "${after}"` : "";
    return `query { search(query: "${q}", type: ISSUE, first: 100${page}) {
  pageInfo { hasNextPage endCursor }
  nodes { ... on PullRequest { number state createdAt mergedAt closedAt closingIssuesReferences(first: 20) { nodes { number } }
    commits(last: 50) { nodes { commit { committedDate message parents { totalCount } } } } } } } }`;
};

// A merge of master into the branch (to clear a conflict or an inherited failure) is not a change to the work.
const isMasterMerge = (c) => c.parents?.totalCount >= 2 && /\bmaster\b/.test(c.message.split("\n")[0]);
const FIXES_LINE = /\b(?:fix(?:e[sd])?|close[sd]?|resolve[sd]?)\s+#(\d+)/gi;

/**
 * One search result as a metrics() record: `closes` counts the issues closed by the body's closing links and by the
 * Fixes/Closes/Resolves lines of the commit messages; `lastCommitAt` skips merges of master.
 * @param p the search node
 * @returns the record
 */
export function prRecord(p) {
    const commits = (p.commits?.nodes ?? []).map((n) => n.commit).filter((c) => !isMasterMerge(c));
    const closes = new Set((p.closingIssuesReferences?.nodes ?? []).map((i) => i.number));
    for (const c of commits) for (const m of c.message.matchAll(FIXES_LINE)) closes.add(Number(m[1]));
    const dates = commits.map((c) => c.committedDate).sort();
    return {
        number: p.number,
        state: p.state,
        createdAt: p.createdAt,
        mergedAt: p.mergedAt,
        closedAt: p.closedAt,
        closes: closes.size,
        lastCommitAt: dates.at(-1) ?? null,
    };
}

/**
 * Pull requests closed (merged or not) in the last 7 days, one paged search. The search takes only a date, so it
 * reaches back to the start of that day; a pull request closed before the window's start is dropped (#12049).
 * @param now ms
 * @param run `(query) => data`
 * @returns records for metrics()
 */
export function fetchClosedPrs(now, run = graphql) {
    const since = new Date(now - ARCHIVE_AFTER_MS).toISOString().slice(0, 10);
    const q = `repo:${REPO} is:pr is:closed closed:>=${since}`;
    const out = [];
    let after;
    do {
        const page = run(SEARCH_QUERY(q, after)).search;
        for (const p of page.nodes) {
            if (p?.number && Date.parse(p.closedAt) >= now - ARCHIVE_AFTER_MS) out.push(prRecord(p));
        }
        after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined;
    } while (after);
    return out;
}

// The steps that only fetch pnpm and the dependencies, and the network errors that make their failure an outside
// cause; a check that fails because those did (All Checks Pass) adds nothing (#11219).
const SETUP_STEP = /pnpm\/action-setup|setup-pnpm|^Install dependencies$/;
const NETWORK_ERROR = /\b(EIDLETIMEOUT|ETIMEDOUT|ECONNRESET|EAI_AGAIN)\b/;
const DERIVED_CHECKS = new Set(["All Checks Pass"]);
// The steps and workflow run of failing check runs, by node id (#11223: the steps of all 100 check runs of one pull
// request took GitHub over 10 s, and it answered HTTP 502).
const STEP_NODES = (items) =>
    `query { ${items
        .map(
            ([
                k,
                id,
            ]) => `c${k}: node(id: "${id}") { ... on CheckRun { id databaseId checkSuite { workflowRun { databaseId } }
    steps(first: 80) { nodes { name conclusion } } } }`,
        )
        .join("\n  ")} }`;

/**
 * Whether a red pull request's head failed only because the pnpm setup hit a network error: every failing check is
 * either derived (All Checks Pass) or a job whose failed steps are all setup steps, with a network error code in its
 * log, and at least one is such a job.
 * @param node the pull request node: its head rollup, failing check runs carrying steps and workflow run (STEP_NODES)
 * @param jobLog `(jobId) => log text`
 * @returns `{ checks, runs }` (the setup jobs' names and workflow run ids), or null
 */
export function setupNetworkRed(node, jobLog) {
    const last = new Map();
    for (const c of node?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [])
        last.set(c.name ?? c.context, c);
    const failing = [...last.values()].filter((c) => FAILED.has(c.conclusion ?? c.state));
    const jobs = failing.filter((c) => !DERIVED_CHECKS.has(c.name));
    if (!jobs.length) return null;
    for (const c of jobs) {
        const failed = (c.steps?.nodes ?? []).filter((st) => st.conclusion === "FAILURE");
        if (!c.databaseId || !failed.length || !failed.every((st) => SETUP_STEP.test(st.name))) return null;
        if (!NETWORK_ERROR.test(jobLog(c.databaseId) ?? "")) return null;
    }
    const runs = [...new Set(jobs.map((c) => c.checkSuite?.workflowRun?.databaseId).filter(Boolean))];
    return runs.length ? { checks: jobs.map((c) => c.name), runs } : null;
}

// A job's log; empty when GitHub has none (expired, or not readable).
function ghJobLog(id) {
    ghAllowed();
    try {
        return execFileSync("gh", ["api", `repos/${REPO}/actions/jobs/${id}/logs`], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            maxBuffer: 1 << 28,
        });
    } catch {
        return "";
    }
}

/**
 * The open pull request of each branch, batched 40 per GraphQL query.
 * @param branches branch names
 * @param run `(query) => data`
 * @returns Map branch -> pull request number, or null
 */
export function fetchOpenPrs(branches, run = graphql) {
    const out = new Map();
    const safe = [...new Set(branches)].filter((b) => /^[\w./-]+$/.test(b));
    for (let k = 0; k < safe.length; k += 40) {
        const part = safe.slice(k, k + 40);
        const items = part.map(
            (b, i) =>
                `b${i}: ref(qualifiedName: "refs/heads/${b}") { associatedPullRequests(states: OPEN, first: 1) { nodes { number } } }`,
        );
        const data = run(`query { repository(owner: "${OWNER}", name: "${NAME}") { ${items.join("\n")} } }`);
        for (const [i, b] of part.entries()) {
            out.set(b, data?.repository?.[`b${i}`]?.associatedPullRequests?.nodes?.[0]?.number ?? null);
        }
    }
    return out;
}

const MARKER_KINDS =
    /^pipeline-round: (fix attempt|inherited|taken|released|owner-review|rerun|auto-merge off|auto-merge on)\b/;
const FAILED = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
// The head commit's failing check names; a name run more than once counts by its newest result.
const failingChecks = (rollup) => {
    const last = new Map();
    for (const c of rollup?.contexts?.nodes ?? []) last.set(c.name ?? c.context, c.conclusion ?? c.state);
    return [...last].filter(([, r]) => FAILED.has(r)).map(([n]) => n);
};
const PR_TEXT = `createdAt body author ${ACTOR} editor ${ACTOR} lastEditedAt`;
// The light page: what every open pull request needs (#11223: the check contexts and the comments of 20 pull requests
// per page made GitHub answer HTTP 502; they are read only for the pull requests that need them, below).
const AGENT_PRS = (after) => `query { repository(owner: "${OWNER}", name: "${NAME}") {
  pullRequests(states: OPEN, first: 50${after ? `, after: "${after}"` : ""}) { pageInfo { hasNextPage endCursor }
    nodes { number headRefName isDraft createdAt mergeable author { login } labels(first: 20) { nodes { name } }
      commits(last: 1) { nodes { commit { committedDate statusCheckRollup { state } } } }
      closingIssuesReferences(first: 5) { nodes { number labels(first: 20) { nodes { name } } } } } } } }`;
// The heavy part, for red or conflicting graphty-agent pull requests only: check contexts and the comments for markers.
const PR_DETAILS = (numbers) => `query { repository(owner: "${OWNER}", name: "${NAME}") {
  ${numbers
      .map(
          (n) => `p${n}: pullRequest(number: ${n}) { commits(last: 1) { nodes { commit { statusCheckRollup {
    contexts(first: 100) { nodes { ... on CheckRun { id name conclusion } ... on StatusContext { context state } } } } } } }
    comments(last: 20) { nodes { ${PR_TEXT} } }
    closingIssuesReferences(first: 5) { nodes { number comments(last: 15) { nodes { ${PR_TEXT} } } } } }`,
      )
      .join("\n  ")} } }`;
const DETAIL_BATCH = 10;

const rethrow = (error) => {
    throw error;
};

// One query for a batch; a batch GitHub refuses (a 502 on its cost) is halved and retried, a single one goes to
// `single` (rethrown by default).
const readBatched = (items, query, run, pick = (d) => d?.repository, single = rethrow) => {
    if (!items.length) return {};
    if (items.length > DETAIL_BATCH) {
        const parts = [];
        for (let k = 0; k < items.length; k += DETAIL_BATCH) parts.push(items.slice(k, k + DETAIL_BATCH));
        return Object.assign({}, ...parts.map((part) => readBatched(part, query, run, pick, single)));
    }
    try {
        return pick(run(query(items))) ?? {};
    } catch (error) {
        if (items.length === 1) return single(error);
        const half = Math.ceil(items.length / 2);
        const [first, rest] = [items.slice(0, half), items.slice(half)];
        return { ...readBatched(first, query, run, pick, single), ...readBatched(rest, query, run, pick, single) };
    }
};

// One check run whose steps GitHub cannot serve (its `steps` field answers HTTP 502 on its own, or its node no longer
// resolves) is skipped, not the whole read (#11385): its pull request is then simply not an outside cause. A refusal
// of the caller (rate limit, credentials) still throws.
const skipCheckRun = (error) => {
    if (/HTTP 40[13]|rate limit/i.test(error.message)) throw error;
    return {};
};

// Each red pull request's rollup with its failing check runs' steps and workflow run filled in, for setupNetworkRed.
const withFailedSteps = (rollups, run) => {
    const ids = [];
    for (const r of rollups.values())
        for (const c of r?.contexts?.nodes ?? []) if (c.id && FAILED.has(c.conclusion)) ids.push(c.id);
    const found = readBatched(
        [...new Set(ids)].map((id, k) => [k, id]),
        STEP_NODES,
        run,
        (d) => d,
        skipCheckRun,
    );
    const byId = new Map(
        Object.values(found)
            .filter((v) => v?.id)
            .map((v) => [v.id, v]),
    );
    const out = new Map();
    for (const [n, r] of rollups) {
        const nodes = (r?.contexts?.nodes ?? []).map((c) => ({ ...c, ...byId.get(c.id) }));
        out.set(n, { commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes } } } }] } });
    }
    return out;
};

const markersOf = (comments) =>
    comments
        .filter((c) => trustedText(c))
        .map((c) => {
            const line = (c.body ?? "").split("\n")[0];
            return { kind: MARKER_KINDS.exec(line)?.[1], at: Date.parse(c.createdAt), text: line.slice(0, 300) };
        })
        .filter((m) => m.kind)
        .sort((a, b) => a.at - b.at);

/**
 * Every open pull request with what the fix-red jobs need, paged GraphQL queries (no call per pull request): its
 * branch, author, draft and labels, checks and mergeability, head commit time, the issues it closes and their best
 * priority. Only a graphty-agent pull request red or conflicting (the fix-red candidates) also gets its failing
 * checks and the trusted `fix attempt`, `inherited`, `taken`, `released`, `owner-review` and `rerun` markers on it and
 * on those issues, oldest first, from a second query batched 10 at a time; the rest carry none.
 * A red pull request whose only red is a network error in the pnpm setup carries `outside` (setupNetworkRed), from
 * one more query for the red ones' steps and the logs of their failed setup jobs.
 * @param run `(query) => data`
 * @param jobLog `(jobId) => log text`
 * @returns the records, or null when GitHub gave no pull request list
 */
export function fetchAgentPrs(run = graphql, jobLog = ghJobLog) {
    const out = [];
    let after;
    do {
        const page = run(AGENT_PRS(after))?.repository?.pullRequests;
        if (!page) return null;
        for (const p of page.nodes) {
            const issues = p.closingIssuesReferences?.nodes ?? [];
            const head = p.commits?.nodes?.[0]?.commit;
            out.push({
                number: p.number,
                branch: p.headRefName,
                author: p.author?.login ?? "ghost",
                draft: p.isDraft,
                labels: (p.labels?.nodes ?? []).map((l) => l.name),
                mergeable: p.mergeable,
                checks: head?.statusCheckRollup?.state ?? null,
                failing: [],
                headAt: head?.committedDate ?? p.createdAt,
                issues: issues.map((i) => i.number),
                priority: bestPriority(issues.map((i) => (i.labels?.nodes ?? []).map((l) => l.name))),
                markers: [],
            });
        }
        after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined;
    } while (after);
    const isRed = (p) => ["FAILURE", "ERROR"].includes(p.checks);
    const wanted = out.filter((p) => p.author === "graphty-agent" && (isRed(p) || p.mergeable === "CONFLICTING"));
    const details = readBatched(
        wanted.map((p) => p.number),
        PR_DETAILS,
        run,
    );
    const rollups = new Map();
    for (const p of wanted) {
        const d = details[`p${p.number}`];
        const rollup = d?.commits?.nodes?.[0]?.commit?.statusCheckRollup;
        if (isRed(p) && p.mergeable !== "CONFLICTING") rollups.set(p.number, rollup);
        p.failing = failingChecks(rollup);
        const issueComments = (d?.closingIssuesReferences?.nodes ?? []).flatMap((i) => i.comments?.nodes ?? []);
        p.markers = markersOf([...(d?.comments?.nodes ?? []), ...issueComments]);
    }
    const facts = withFailedSteps(rollups, run);
    for (const p of wanted) if (facts.has(p.number)) p.outside = setupNetworkRed(facts.get(p.number), jobLog);
    return out;
}

const RED_SEARCH = String.raw`repo:${REPO} is:issue is:open in:title \"Full run red\"`;
const RED_ISSUES = `query { search(query: "${RED_SEARCH}", type: ISSUE, first: 10) {
  nodes { ... on Issue { number title comments(last: 100) { nodes { ${PR_TEXT} } } } } } }`;
const LANE_MARKER = "pipeline-round: lane --";

/**
 * The paths a `pipeline-round: lane -- <entries>; failing ...` comment names: each comma-separated entry before the
 * first `;`, its parenthesized notes dropped, kept when it is a repository path (an entry ending in `/` is a directory).
 * @param body the comment
 * @returns the paths
 */
export function laneOf(body) {
    let flat = (body ?? "").split("\n")[0].slice(LANE_MARKER.length);
    // nested notes (a note may hold a `;`): drop the innermost parentheses until none are left
    for (let prev = ""; prev !== flat;) [prev, flat] = [flat, flat.replaceAll(/\([^()]*\)/g, "")];
    return flat
        .split(";")[0]
        .split(",")
        .map((e) => e.trim())
        .filter((e) => /^[\w.@-]+\/[\w./@-]*$/.test(e));
}

// A test, spec or benchmark file: a lane naming one is that file and what it imports, never a whole directory (#11253).
const LANE_TEST = /\.(test|spec|bench)\.[cm]?[jt]sx?$/;
const IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*["'](\.{1,2}\/[^"'?]*)/g;
const EXTENSIONS = ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx", "/index.js"];

// The repository path a relative import names, or null when no candidate file reads.
const resolveImport = (from, spec, read) => {
    const parts = [...from.split("/").slice(0, -1), ...spec.split("/")];
    const out = [];
    for (const part of parts) {
        if (part === "..") out.pop();
        else if (part && part !== ".") out.push(part);
    }
    const base = out.join("/");
    const swapped = base.replace(/\.js$/, "");
    const candidates = [...EXTENSIONS.map((e) => base + e), ...[".ts", ".tsx"].map((e) => swapped + e)];
    return candidates.find((c) => read(c) !== null) ?? null;
};

/**
 * The files a lane covers. When its entries name a test file, the lane is those tests, the files they import
 * (relative imports inside each test's package directory, followed through test helpers but not past the first source
 * module, since graphty-element's Graph.ts alone reaches 895 of its 942 source files) and the other files it names
 * (suspects); its directory entries are dropped, so a benchmark failing in one package no longer holds every branch
 * of that package. With no test file (a dead link, lint, a load-time row) the entries are the lane as written.
 * @param entries the lane comment's paths
 * @param read `(path) => text | null`, null when no file is there
 * @returns the lane's paths
 */
export function laneFiles(entries, read) {
    const tests = entries.filter((e) => LANE_TEST.test(e));
    if (!tests.length) return entries;
    const cache = new Map();
    const cached = (f) => {
        if (!cache.has(f)) cache.set(f, read(f));
        return cache.get(f);
    };
    const out = new Set(entries.filter((e) => !e.endsWith("/")));
    const todo = tests.map((t) => [t, `${t.split("/")[0]}/`]);
    while (todo.length) {
        const [file, pkg] = todo.pop();
        for (const [, spec] of (cached(file) ?? "").matchAll(IMPORT)) {
            const hit = resolveImport(file, spec, cached);
            if (!hit?.startsWith(pkg) || out.has(hit)) continue;
            out.add(hit);
            if (fileClass(hit) === "tests") todo.push([hit, pkg]);
        }
    }
    return [...out];
}

const readRepoFile = (path) => {
    try {
        return readFileSync(join(mainRoot(), path), "utf8");
    } catch {
        return null;
    }
};

const RED_RUN = "The full run failed on ";

/**
 * The failing lane of every open `Full run red` issue, one GraphQL call: each issue's newest trusted
 * `pipeline-round: lane --` comment names it (it overrides the issue body; red issues are reused across runs), and
 * only when it is newer than the issue's newest `The full run failed on` comment: a lane written for an earlier run
 * is stale (#11253: a 4-day-old lane of graphty-element/src/ held every graphty-element branch behind one benchmark).
 * Test files in it are expanded to what they import (laneFiles).
 * @param run `(query) => data`
 * @param read `(path) => text | null`, the main checkout's files
 * @returns `{ issues, paths, unknown }`, unknown the red issues with no lane comment since their newest failed run
 */
export function fetchRedLane(run = graphql, read = readRepoFile) {
    const nodes = run(RED_ISSUES)?.search?.nodes;
    if (!nodes) throw new Error("GitHub gave no issue list");
    const red = nodes.filter((i) => i.title?.startsWith("Full run red"));
    const out = { issues: red.map((i) => i.number), paths: [], unknown: [] };
    for (const i of red) {
        const comments = (i.comments?.nodes ?? []).filter((c) => trustedText(c));
        const lane = comments.findLastIndex((c) => (c.body ?? "").startsWith(LANE_MARKER));
        const failed = comments.findLastIndex((c) => (c.body ?? "").startsWith(RED_RUN));
        if (lane >= 0 && lane > failed) out.paths.push(...laneFiles(laneOf(comments[lane].body), read));
        else out.unknown.push(i.number);
    }
    out.paths = [...new Set(out.paths)];
    return out;
}

const gitOut = (args) => {
    try {
        return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
        return null;
    }
};
let firstParents = null;
// On origin/master but not on its first-parent line: it landed through a merge, not as master's own commit.
const landedOffLine = (sha) => {
    const full = gitOut(["rev-parse", "--verify", "--quiet", `${sha}^{commit}`]);
    if (!full || !gitAncestor(full)) return false;
    firstParents ??= new Set((gitOut(["rev-list", "--first-parent", "origin/master"]) ?? "").split("\n"));
    return !firstParents.has(full);
};
const GIT = {
    tip: (b) => gitOut(["rev-parse", "--verify", "--quiet", `origin/${b}`]),
    diff: (b) => (gitOut(["diff", "--name-only", `origin/master...origin/${b}`]) ?? "").split("\n").filter(Boolean),
    landed: landedOffLine,
    // each branch's head commit time on GitHub now (ms), one fetch for all; unreadable, its last fetched head
    heads: (branches) => {
        gitOut([
            "fetch",
            "-q",
            "--no-tags",
            "origin",
            ...branches.map((b) => `+refs/heads/${b}:refs/remotes/origin/${b}`),
        ]);
        return new Map(
            branches.map((b) => [b, Number(gitOut(["log", "-1", "--format=%ct", `origin/${b}`]) ?? 0) * 1000]),
        );
    },
    // a branch whose tip, newer than `since`, reached master another way
    branchLanded: (b, since) => {
        const tip = gitOut(["rev-parse", "--verify", "--quiet", `origin/${b}`]);
        if (!tip) return false;
        return Number(gitOut(["log", "-1", "--format=%ct", tip]) ?? 0) * 1000 > since && landedOffLine(tip);
    },
};

const gitAncestor = (sha) => {
    try {
        execFileSync("git", ["merge-base", "--is-ancestor", sha, "origin/master"], { stdio: "ignore" });
        return true;
    } catch {
        return false;
    }
};

// A pull request's state, or null when GitHub could not say (the wait is recorded; check --fix settles it later).
const prState = (c, n) => {
    try {
        return fetchFacts([], [n], c.run).prs.get(n)?.state ?? null;
    } catch {
        return null;
    }
};

const fallbackJobs = (rest) => {
    const script = fileURLToPath(new URL("./issue-queue.mjs", import.meta.url));
    try {
        return {
            code: 0,
            out: execFileSync(process.execPath, [script, "jobs", ...rest], { encoding: "utf8" }).trimEnd(),
        };
    } catch (error) {
        return { code: error.status ?? 1, out: `${error.stdout ?? ""}${error.stderr ?? ""}`.trimEnd() };
    }
};

// ---------------------------------------------------------------------------------------------------------------
// Idle: whether the issue-round session should be starting jobs (2026-11-16: an hour of pipeline plumbing with ten
// jobs startable and test slots free).

const SLOT_WAIT_LIMIT_MS = 10 * 60_000;
const STATE_STALE_MS = 2 * HOUR;
// the pipeline-health API's base (LIVE_API in tools/pipeline-health/web/src/contract.ts; HEALTH_API_URL overrides it)
const HEALTH_API = process.env.HEALTH_API_URL ?? "https://bsn9dvawxd.execute-api.us-east-2.amazonaws.com";
// the runners page is rebuilt every few minutes: an older one says nothing about now
const RUNNERS_STALE_MS = 30 * 60_000;

/**
 * Whether CI's runners are backed up, from the pipeline-health runners page (`/v1/page/runners?range=1h`): issue-round
 * starts no new fix job while `ci.runner_wait` is red or `ci.saturated` is not ok (#11457: idle said "start jobs" with
 * the runner wait at 89.5 min, and the Stop hook asked for jobs every turn).
 * @param page the page's JSON, null when it could not be read, undefined when not read at all (a test's ledger)
 * @param now ms
 * @returns `{ hold, info }`: hold the reason no job starts, or null; info a note when the page is unread or stale
 */
export function runnersHold(page, now) {
    if (page === undefined) return { hold: null, info: null };
    if (!page) return { hold: null, info: "CI runners unknown" };
    const age = now - Date.parse(page.generated ?? 0);
    if (Number.isNaN(age) || age > RUNNERS_STALE_MS)
        return { hold: null, info: `CI runners page ${Math.round(age / 60_000)} min old` };
    const member = (id) => (page.members ?? []).find((m) => m.id === id);
    const wait = member("ci.runner_wait");
    const sat = member("ci.saturated");
    const why = [
        wait?.state === "bad" ? `runner wait ${Math.round(wait.value?.n ?? 0)} min` : null,
        sat && !["ok", "nodata"].includes(sat.state) ? `saturated ${sat.state}` : null,
    ].filter(Boolean);
    return { hold: why.length ? `CI runners backed up (${why.join(", ")})` : null, info: null };
}

const fetchRunners = () => {
    try {
        const out = execFileSync("curl", ["-sf", "-m", "15", `${HEALTH_API}/v1/page/runners?range=1h`], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
        });
        return JSON.parse(out);
    } catch {
        return null;
    }
};
const SWEEP_EVERY_MS = 30 * 60_000;
const BEHIND_LIMIT_MS = HOUR;

/**
 * The fix jobs a session runs, from the claims sweep: its live `taken` (or `restarted`) claims, one job per branch,
 * and its dead ones as stuck (a dead claim with no commits is released by the sweep; what is left has commits).
 * @param claims the sweep's claims (state.json)
 * @param session the session id
 * @param now ms
 * @returns `{ jobs, issues, stuck: [{ n, hours }] }`
 */
export function runningJobs(claims, session, now = Date.now()) {
    if (!session) return { jobs: 0, issues: [], stuck: [] };
    const own = (claims ?? []).filter((c) => c.session === session && ["taken", "restarted"].includes(c.kind));
    const live = own.filter((c) => c.live);
    const stuck = own
        .filter((c) => !c.live && c.action !== "release")
        .map((c) => ({ n: c.n, hours: Math.round((now - c.at) / HOUR) }));
    return {
        jobs: new Set(live.map((c) => c.branch ?? `#${c.n}`)).size,
        issues: live.map((c) => c.n).sort((a, b) => a - b),
        stuck,
    };
}

// The sinks this session can clear, as the words of a `starved` reason.
const sinkParts = (stuck, sinks) => {
    const ids = stuck.map((s) => `#${s.n} ${s.hours}h`).join(", ");
    return [
        stuck.length ? `stuck ${stuck.length} (${ids})` : null,
        sinks.unopened ? `unopened ${sinks.unopened} ready branches over 2 h` : null,
        sinks.stateAgeMs > STATE_STALE_MS ? `claims state ${Math.round(sinks.stateAgeMs / HOUR)} h old` : null,
        sinks.toolsBehind ? `master changed ${sinks.toolsBehind}` : null,
        sinks.workspace ? `main checkout ${sinks.workspace}` : null,
    ].filter(Boolean);
};

/**
 * The idle verdict. Idle means the session should act now: jobs are startable and nothing on the machine says wait,
 * or nothing is startable while test slots are free and a sink this session can clear holds work back (starved).
 * @param f `{ running, stuck, sinks: { unopened, stateAgeMs, toolsBehind, workspace }, info, slots: { count, held,
 *   waitedMs }, load, cores, runners, startable, critHigh,
 *   critHighHeld }`; slots.count 0 means no limit; runners the reason CI's runners hold new jobs, or null; critHigh is how many startable jobs a critical or high issue
 *   leads, critHighHeld how many critical or high issues of the queue no job offers
 * @returns `{ idle, reason, line, ...f, free }`
 */
export function idleVerdict(f) {
    const free = f.slots.count === 0 ? Infinity : Math.max(0, f.slots.count - f.slots.held);
    const slots = f.slots.count === 0 ? "slots off" : `slots free ${free} of ${f.slots.count}`;
    const load = Math.round(f.load);
    const stuck = f.stuck ?? [];
    const parts = sinkParts(stuck, f.sinks ?? {});
    let reason = "start jobs";
    if (f.startable === 0) reason = parts.length && free > 0 ? `starved: ${parts.join("; ")}` : "nothing startable";
    else if (f.slots.waitedMs > SLOT_WAIT_LIMIT_MS)
        reason = `a run has waited ${Math.round(f.slots.waitedMs / 60_000)} min for a slot`;
    else if (f.load >= f.cores) reason = "load is at or over the cores";
    else if (f.runners) reason = f.runners;
    else if (free === 0) reason = "no free test slot";
    else if (!f.critHigh && f.critHighHeld) reason = "start jobs; no critical/high job is startable, say why";
    const idle = reason.startsWith("start jobs") || reason.startsWith("starved");
    const info = f.info ? `; ${f.info}` : "";
    const held = f.critHighHeld ? `, ${f.critHighHeld} held` : "";
    const ch = `critical/high ${f.critHigh ?? 0}${held}`;
    const line = `idle: running ${f.running}, stuck ${stuck.length}, ${slots}, load ${load}/${f.cores}, startable ${f.startable} (${ch}) -- ${reason}${info}`;
    return { idle, reason, line, ...f, free: Number.isFinite(free) ? free : null };
}

const slotFacts = (now) => {
    let tickets = [];
    try {
        tickets = liveTickets(slotDir());
    } catch {
        // no ticket directory yet: nothing runs
    }
    const waits = tickets.filter((t) => !t.granted).map((t) => now - t.since);
    return { count: slotCount(), held: tickets.length - waits.length, waitedMs: Math.max(0, ...waits) };
};

const lastRoundSession = (ledgerPath) => {
    try {
        return (
            readFileSync(`${dirname(ledgerPath)}/last-round`, "utf8")
                .trim()
                .split(/\s+/)[1] ?? null
        );
    } catch {
        return null;
    }
};

const readJson = (path) => {
    try {
        return JSON.parse(readFileSync(path, "utf8"));
    } catch {
        return null;
    }
};

/**
 * The claims sweep, run when its state file is over 30 minutes old (or `force`): every command a round cannot skip
 * (`jobs`, `idle`, `check --fix`) runs it, so no claim outlives its work for want of a prose step. It never refuses:
 * when GitHub or git cannot be read, the line says `claims unknown` and the last state file's claims are used.
 * @param dir the ledger's directory (state.json lives there)
 * @param o `{ now, force, run }`: run is the GraphQL runner (issue-queue gh)
 * @returns `{ line, claims, unknown }`
 */
export function sweepIfStale(dir, o) {
    const path = join(dir, "state.json");
    const old = readJson(path);
    const age = o.now - Date.parse(old?.sweptAt ?? 0);
    if (!o.force && age < SWEEP_EVERY_MS) {
        return { line: `claims: swept ${Math.round(age / 60_000)} min ago`, claims: old.claims ?? [] };
    }
    try {
        const r = claimsCommand({ fix: true, now: o.now, dir, run: o.run });
        return { line: r.out.split("\n").at(-1), claims: r.claims };
    } catch (error) {
        const msg = String(error.message).split("\n")[0];
        return { line: `claims unknown (${msg})`, claims: old?.claims ?? [], unknown: true };
    }
}

/**
 * The main checkout's sink from the workspace sync's record: a conflict, or being behind master for over an hour.
 * Files of the owner's that master would overwrite (dirtyBlocked) are no sink, even with a conflict behind them: only
 * the owner can commit or drop them, and the merge cannot start until he does (#10926).
 * @param sync tmp/workspace-sync.json, or null
 * @param now ms
 * @returns the sink's words, or null
 */
export function workspaceSink(sync, now) {
    if (!sync || sync.dirtyBlocked?.length) return null;
    if (sync.conflict) return "conflicts with master: merge it by hand";
    if (sync.behind > 0 && now - Date.parse(sync.behindSince ?? sync.at) > BEHIND_LIMIT_MS)
        return `${sync.behind} commits behind master for over 1 h`;
    return null;
}

/**
 * The sinks a round can clear, from this machine: how old the claims state is, whether master changed the round's own
 * tools or skills since the main checkout last merged it, and the workspace sync's record.
 * @param dir the ledger's directory
 * @param now ms
 * @returns `{ stateAgeMs, toolsBehind, workspace, info }`
 */
const machineSinks = (dir, now) => {
    const state = readJson(join(dir, "state.json"));
    const root = mainRoot();
    let changed = [];
    try {
        const paths = ["tools/issue-*.mjs", ".claude/skills/issue-round", ".claude/skills/pipeline-round"];
        changed = execFileSync("git", ["diff", "--name-only", "HEAD...origin/master", "--", ...paths], {
            cwd: root,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
        })
            .split("\n")
            .filter(Boolean);
    } catch {
        // no origin/master here: nothing to compare
    }
    const sync = readJson(join(root, "tmp", "workspace-sync.json"));
    const dirty = sync?.dirtyBlocked?.length
        ? `, master would overwrite uncommitted ${sync.dirtyBlocked.join(" ")}`
        : "";
    return {
        stateAgeMs: now - Date.parse(state?.sweptAt ?? 0),
        toolsBehind: changed.length ? changed.join(" ") : null,
        workspace: workspaceSink(sync, now),
        info: sync ? `main checkout behind ${sync.behind}, ahead ${sync.ahead}${dirty}` : null,
    };
};

/**
 * The facts of `idle`: the open issues once (the queue `jobs` reads), the claims sweep, the test slots and the load
 * from this machine, and the sinks.
 * @param c the command context
 * @param sweep from sweepIfStale()
 * @returns the facts for idleVerdict(), plus `session`, `issues` (the running jobs' issues) and `claims`
 */
const idleFacts = (c, sweep) => {
    const open = c.fetchOpen();
    const session = c.session();
    const machine = c.machine();
    const running = runningJobs(sweep.claims, session, c.now);
    const options = { claims: sweep.claims, isAncestor: c.isAncestor, diff: c.git.diff, heads: c.git.heads };
    options.open = new Set(open.map((i) => i.number));
    const ledger = readLedger(c.ledgerPath);
    const q = queue(open, c.now).queue;
    const result = ledgerJobs(ledger, q, c.now, options);
    const urgent = (p) => p === "critical" || p === "high";
    const offered = new Set(result.jobs.flatMap((j) => j.issues));
    const critHigh = result.jobs.filter((j) => urgent(j.priority)).length;
    const critHighHeld = q.filter((i) => urgent(i.priority) && !offered.has(i.number)).length;
    const { info, ...sinks } = c.sinks();
    // A branch held on someone else (a wait, the owner) or already in an open pull request is no sink this session
    // can clear (#9710: the samples branch waits on #8596; the owner's #1677 is open).
    const notMine = new Set([
        ...(result.held ?? []).map((j) => j.branch),
        ...(ledger.openPrs?.prs ?? []).map((p) => p.branch),
    ]);
    const stranded = new Set(
        (sweep.claims ?? [])
            .filter((x) => x.kind === "ready" && x.action === "stranded" && c.now - x.at > OPEN_AFTER_MS)
            // a branch whose issue waits on another pull request cannot open yet (#9764: #8193 on #9592)
            .filter((x) => !liveWaits(ledger).some((w) => w.issue === x.n))
            .map((x) => x.branch)
            .filter((b) => !notMine.has(b)),
    );
    // the subagent rules hold every branch while master's build is red, and a branch in a red full run's lane until
    // it clears: held, never a sink (#10763, #11376)
    const red = masterRed(ledger);
    const laneHeld = red ? 0 : [...stranded].filter((b) => laneHits(ledger.redLane, options.diff, b).length).length;
    sinks.unopened = red ? 0 : stranded.size - laneHeld;
    const claimsInfo = sweep.unknown ? sweep.line : null;
    let laneHeldInfo = laneHeld ? `${laneHeld} ready branches held by the red full run lane` : null;
    if (red && stranded.size) laneHeldInfo = `${stranded.size} ready branches held by the red master build`;
    const lane = ledger.openPrs ? laneNote(ledger) : null;
    // the round's rule on CI's runners holds only while master's build is green
    const runners = red ? { hold: null, info: null } : runnersHold(c.fetchRunners(), c.now);
    // pull requests only the owner or the app dry run can move: held, never startable, named here (#11457)
    const waiting = new Map();
    for (const j of (result.held ?? []).filter((x) => x.pr))
        waiting.set(j.held, [...(waiting.get(j.held) ?? []), `#${j.pr}`]);
    const waitList = [...waiting].map(([why, prs]) => [why, ...prs].join(" ")).join("; ");
    const waitingInfo = waiting.size ? `pull requests held: ${waitList}` : null;
    return {
        session,
        running: running.jobs,
        stuck: running.stuck,
        issues: running.issues,
        startable: result.jobs.length,
        critHigh,
        critHighHeld,
        runners: runners.hold,
        sinks,
        info:
            [info, claimsInfo, lane, laneHeldInfo, waitingInfo, runners.info, ledger.openPrs && prsNote(ledger, c.now)]
                .filter(Boolean)
                .join("; ") || null,
        ...machine,
    };
};

// ---------------------------------------------------------------------------------------------------------------
// The command line.

const OPTIONS = {
    why: { type: "string" },
    files: { type: "string", multiple: true },
    test: { type: "string" },
    to: { type: "string" },
    on: { type: "string" },
    x9: { type: "string" },
    due: { type: "string" },
    end: { type: "boolean" },
    merged: { type: "boolean" },
    unmerged: { type: "boolean" },
    json: { type: "boolean" },
    force: { type: "boolean" },
    fix: { type: "boolean" },
    append: { type: "boolean" },
    join: { type: "boolean" },
    with: { type: "string" },
    class: { type: "string" },
    link: { type: "string", multiple: true },
    issue: { type: "string" },
};

const USAGE =
    "usage: issue-groups.mjs seed <file> [--force] | show [<group>|<issue>] [--json] | create <lead> [<n>:<test>[:<with>]...] --why <r> [--files <p>...] [--class <c>] | add <group> <n> --test <T#> [--with <n>] [--class <c>] | route <n> [--to <group> --test <T#> [--with <n>] [--join]] [--class <c>] [--why <r>] | import-scan [<file>] | start <group> <branch> <n>... | ready <group> <sha> | freeze <group> <pr> | close <group> --merged|--unmerged | release <group> <n> --why <r> | wait <n> --on <target> [--x9 <sha>] [--due <time>] --why <r> | wait <n> --on <target> --end --why <r> | archive | compact | check [--fix] [--json] | jobs [--json] | combine-plan [--link <a>:<b>:<T#>...] [--json] | metrics [--append] [--json] | idle [--json] | folds-only <class> --issue <n>|--end";

const num = (s) => {
    if (!/^#?\d+$/.test(s ?? "")) throw new Refused(`not an issue number: ${s}`);
    return Number(String(s).replace("#", ""));
};

const ok = (out) => ({ code: 0, out });
const archiveFile = (ledgerPath, groups) => {
    if (!groups.length) return;
    appendFileSync(`${dirname(ledgerPath)}/groups-archive.jsonl`, groups.map((g) => `${JSON.stringify(g)}\n`).join(""));
};

const seedInto = (current, ledger, force, now) => {
    if (current.groups.length && !force) {
        throw new Refused(`the ledger already holds ${current.groups.length} groups (--force replaces them)`);
    }
    Object.assign(current, emptyLedger(), ledger);
    current.waits ??= [];
    current.scannedAt ??= ledger.reviewedAt ?? ledger.builtAt ?? new Date(now).toISOString();
    for (const g of current.groups) {
        g.after ??= null;
        g.refreshed ??= current.scannedAt;
    }
    for (const g of current.groups) {
        const child = g.followUp && current.groups.find((x) => x.id === g.followUp);
        if (child) child.after ??= g.id;
    }
    return ok(`seeded ${current.groups.length} groups, ${current.waits.length} waits\n${summary(current)}`);
};

const showCommand = (ledger, arg, json) => {
    if (!arg) return ok(json ? JSON.stringify(ledger, null, 2) : summary(ledger));
    const byId = arg.startsWith("g");
    const g = byId ? ledger.groups.find((x) => x.id === arg) : groupOf(ledger, num(arg));
    const waits = byId ? [] : ledger.waits.filter((w) => w.issue === num(arg));
    if (!g && !waits.length) return { code: 1, out: `${arg}: in no live group` };
    return ok(JSON.stringify({ group: g ?? null, waits }, null, 2));
};

/**
 * The combine plan of the ledger's ready branches, read from GitHub and git.
 * @param c the command context
 * @param links `[{ a, b, test }]` pairs the round judged
 * @returns `{ families, refused, judge }`
 */
const planCombines = (c, links = []) => {
    const ledger = readLedger(c.ledgerPath);
    const ready = ledger.groups.filter((g) => g.state === "ready" && g.branch);
    const branches = ready.map((g) => g.branch);
    const facts = {
        issues: fetchFacts(
            ready.flatMap((g) => g.members.map((m) => m.n)),
            [],
            c.run,
            true,
        ).issues,
        openPrs: fetchOpenPrs(branches, c.run),
        tips: new Map(branches.map((b) => [b, c.git.tip(b)])),
        diffs: new Map(branches.map((b) => [b, c.git.diff(b)])),
    };
    return combinePlan(ledger, facts, { links, guard: c.guard() });
};

const metricsCommand = (ctx) => {
    const record = metrics(readLedger(ctx.ledgerPath), fetchClosedPrs(ctx.now, ctx.run), ctx.now);
    // the health dashboard shows how many finished branches could open as fewer pull requests
    const plan = planCombines(ctx);
    record.combinable = plan.families.length;
    record.combinableBranches = plan.families.reduce((t, f) => t + f.branches.length, 0);
    if (ctx.o.append) appendFileSync(ctx.metricsLog, `${JSON.stringify(record)}\n`);
    if (ctx.o.json) return ok(JSON.stringify(record, null, 2));
    const g = record.grouped;
    const breaches = record.breaches.join(", ") || "none";
    const unmeasured = CLASSES.filter((cls) => record.byClass[cls].n < CLASS_GUARD_MIN);
    const notYet = unmeasured.length ? `; not yet measured: ${unmeasured.join(", ")}` : "";
    return ok(
        `issues per merged PR ${record.issuesPerMergedPr}; PRs closing 2+ issues ${record.multiFixShare}; grouped ${g.n} (closed unmerged ${g.closedUnmergedRate}, p75 ${g.p75MergeHours} h, commit after opening ${g.commitAfterOpenShare}); breaches: ${breaches}${notYet}`,
    );
};

// Each command: (ctx) => { code, out }. ctx: { o, pos, now, ledgerPath, change, facts, run, ... }.
const COMMANDS = {
    seed: (c) => {
        const ledger = JSON.parse(c.readFile(c.pos[0]));
        const problems = validate(ledger);
        if (problems.length) return { code: 1, out: `seed refused:\n${problems.join("\n")}` };
        return c.change((current) => seedInto(current, ledger, c.o.force, c.now));
    },
    show: (c) => showCommand(readLedger(c.ledgerPath), c.pos[0], c.o.json),
    create: (c) => {
        const lead = num(c.pos[0]);
        const members = c.pos.slice(1).map((arg) => {
            const [n, test, w] = arg.split(":");
            return { n: num(n), test, with: w ? num(w) : undefined };
        });
        const facts = c.facts([lead, ...members.map((m) => m.n)]);
        return c.change((ledger) => {
            const spec = { lead, members, why: c.o.why, files: c.o.files ?? [], cls: c.o.class, now: c.now, facts };
            const g = createGroup(ledger, spec);
            return ok(`created ${g.id}: ${hashes(g.members.map((m) => m.n))}`);
        });
    },
    add: (c) => {
        const n = num(c.pos[1]);
        const w = c.o.with ? num(c.o.with) : undefined;
        const lead = readLedger(c.ledgerPath).groups.find((g) => g.id === c.pos[0])?.lead;
        const facts = c.facts([n, lead, w].filter(Boolean));
        return c.change((ledger) => {
            const spec = { n, test: c.o.test, why: c.o.why, with: w, cls: c.o.class, now: c.now, facts };
            const { group, joined } = addMember(ledger, c.pos[0], spec);
            return ok(`#${n} ${joined ? "joins ready" : "added to"} ${group.id}`);
        });
    },
    route: (c) => {
        const n = num(c.pos[0]);
        const w = c.o.with ? num(c.o.with) : undefined;
        const target = c.o.to ? resolveTarget(readLedger(c.ledgerPath), c.o.to) : null;
        const facts = c.facts([n, target?.lead, w].filter(Boolean));
        const spec = { n, to: c.o.to, test: c.o.test, why: c.o.why, now: c.now, facts, join: Boolean(c.o.join) };
        Object.assign(spec, { with: w, cls: c.o.class });
        return c.change((ledger) => ok(route(ledger, spec)));
    },
    "import-scan": (c) => {
        const scan = JSON.parse(c.readFile(c.pos[0] ?? join(roundDir(), "free-queue.json")));
        return c.change((ledger) => {
            const r = importScan(ledger, scan, c.now);
            const alone = r.unreasoned ? `; ${r.unreasoned} members with no reason of their own started alone` : "";
            const held = r.waiting.length ? `\nskipped for a live wait: ${hashes(r.waiting)}` : "";
            return ok(`imported ${r.groups} proposed groups, ${r.issues} issues${alone}${held}\n${summary(ledger)}`);
        });
    },
    start: (c) => {
        const issues = c.pos.slice(2).map((s) => num(s));
        if (!c.pos[1] || !issues.length) return { code: 2, out: "start needs <group> <branch> and the job's issues" };
        return c.change((ledger) => {
            const g = start(ledger, c.pos[0], c.pos[1], c.now, issues);
            return ok(`${g.id} started on ${c.pos[1]}: ${hashes(g.members.map((m) => m.n))}`);
        });
    },
    ready: (c) =>
        c.change((ledger) => {
            const freed = ready(ledger, c.pos[0], c.pos[1], c.now);
            const again = freed.length ? `; route again: ${hashes(freed)}` : "";
            return ok(`${c.pos[0]} ready${again}`);
        }),
    freeze: (c) => {
        const pr = num(c.pos[1]);
        return c.change((ledger) => ok(`${freeze(ledger, c.pos[0], pr, c.now).id} frozen on #${pr}`));
    },
    close: (c) => {
        if (Boolean(c.o.merged) === Boolean(c.o.unmerged)) {
            return { code: 2, out: "close needs exactly one of --merged, --unmerged" };
        }
        return c.change((ledger) => ok(close(ledger, c.pos[0], Boolean(c.o.merged), c.now)));
    },
    release: (c) => {
        if (!c.o.why) return { code: 2, out: "release needs --why" };
        const n = num(c.pos[1]);
        return c.change((ledger) => ok(`${release(ledger, c.pos[0], n, c.o.why, c.now).id} released #${n}`));
    },
    "folds-only": (c) => {
        if (Boolean(c.o.issue) === Boolean(c.o.end))
            return { code: 2, out: "folds-only needs exactly one of --issue <n>, --end" };
        const n = c.o.end ? null : num(c.o.issue);
        return c.change((ledger) => ok(foldsOnly(ledger, c.pos[0], n)));
    },
    wait: (c) => {
        const spec = { n: num(c.pos[0]), on: c.o.on, x9: c.o.x9, due: c.o.due, end: c.o.end, why: c.o.why, now: c.now };
        // a wait on a pull request already merged or closed holds nothing: the next check ends it, and jobs offers the
        // issue as unscanned right after `wait` said it waits (#11538: #11459 on #11525, merged 19 minutes before)
        const pr = !spec.end && !spec.x9 && PR_TARGET.exec(String(spec.on ?? "").trim());
        const state = pr ? prState(c, Number(pr[1])) : null;
        if (state === "MERGED" || state === "CLOSED")
            return {
                code: 1,
                out: `refused: #${pr[1]} already ${state.toLowerCase()}: nothing to wait on; rescan #${spec.n} instead`,
            };
        return c.change((ledger) => ok(addWait(ledger, spec)));
    },
    archive: (c) =>
        c.change((ledger) => {
            const out = archive(ledger, c.now);
            archiveFile(c.ledgerPath, out);
            return ok(`archived ${out.length} groups`);
        }),
    compact: (c) =>
        c.change((ledger) => {
            const r = compact(ledger, c.now);
            archiveFile(c.ledgerPath, r.archived);
            const dropped = `dropped ${r.dropped.length} stale proposals, ${r.waits} settled waits`;
            return ok(`archived ${r.archived.length} groups, ${dropped}`);
        }),
    check: (c) => check(c.ledgerPath, c.o, c, c.now, c.isAncestor),
    jobs: (c) => {
        const ledger = readLedger(c.ledgerPath);
        const sweep = c.sweep(false);
        if (!ledger.groups.length) return c.fallback(c.o.json ? ["--json"] : []);
        const options = {
            claims: sweep.claims,
            isAncestor: c.isAncestor,
            urgent: c.urgent(),
            diff: c.git.diff,
            heads: c.git.heads,
            open: c.openNumbers(),
        };
        const result = ledgerJobs(ledger, c.fetchQueue(), c.now, options);
        if (c.o.json) return ok(JSON.stringify(result, null, 2));
        const lane = ledger.openPrs ? [laneNote(ledger)].filter(Boolean) : [];
        return ok([...jobLines(result), prsNote(ledger, c.now), ...lane, sweep.line].filter(Boolean).join("\n"));
    },
    "combine-plan": (c) => {
        const links = (c.o.link ?? []).map((arg) => {
            const [a, b, test] = arg.split(":");
            checkTest(test);
            return { a: num(a), b: num(b), test };
        });
        const plan = planCombines(c, links);
        return ok(c.o.json ? JSON.stringify(plan, null, 2) : combineLines(plan).join("\n"));
    },
    metrics: (c) => metricsCommand(c),
    idle: (c) => {
        const v = idleVerdict(idleFacts(c, c.sweep(false)));
        // the Stop hook (tools/issue-round-idle-hook.mjs) reads this: the GitHub reads take ~10 s, too slow for a hook
        try {
            writeFileSync(`${dirname(c.ledgerPath)}/idle.json`, `${JSON.stringify({ at: c.now, ...v })}\n`);
        } catch {
            // no cache, no hook block: the verdict is still printed
        }
        return { code: v.idle ? 1 : 0, out: c.o.json ? JSON.stringify(v, null, 2) : v.line };
    },
};

/**
 * The context entries that write to GitHub or the main checkout, or read the real pull requests. A caller that names
 * its own ledger (a test) never reaches them unless it passes them too.
 * @param deps the main() dependencies
 * @param ledgerPath the ledger file
 * @param now ms
 * @param run the GraphQL runner
 * @returns `{ sweep, sinks, sync, fetchPrs, fetchLane, fetchMaster, fetchRunners }`
 */
const sideEffects = (deps, ledgerPath, now, run) => {
    const dir = dirname(ledgerPath);
    const real = {
        sweep: (force) => sweepIfStale(dir, { now, force, run: gh }),
        sinks: () => machineSinks(dir, now),
        sync: () => syncWorkspace(mainRoot(), { now }),
        fetchPrs: () => fetchAgentPrs(run),
        fetchLane: () => fetchRedLane(run),
        fetchMaster: () => fetchMasterBuild(),
        fetchRunners,
    };
    const inert = {
        sweep: () => ({ line: "claims: not swept", claims: [] }),
        sinks: () => ({}),
        sync: () => null,
        fetchPrs: () => null,
        fetchLane: () => null,
        fetchMaster: () => null,
        fetchRunners: () => undefined,
    };
    const base = deps.ledgerPath ? inert : real;
    return Object.fromEntries(Object.keys(real).map((k) => [k, deps[k] ?? base[k]]));
};

/**
 * The command line.
 * @param argv arguments after the script
 * @param deps `{ ledgerPath, run, now, fetchQueue, fetchOpen, readFile, isAncestor, fallback, metricsLog, git, guard,
 *   session, markers, machine, sweep, sinks, sync, fetchPrs, fetchLane, fetchMaster, fetchRunners }`
 * @returns `{ code, out }`
 */
export function main(argv, deps = {}) {
    const ledgerPath = deps.ledgerPath ?? (process.env.ISSUE_GROUPS_LEDGER || defaultLedger());
    const now = deps.now ?? Date.now();
    const run = deps.run ?? graphql;
    let open;
    const openIssues = () => (open ??= fetchOpen());
    let parsed;
    try {
        parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
    } catch (error) {
        return { code: 2, out: `${error.message}\n${USAGE}` };
    }
    const [cmd, ...pos] = parsed.positionals;
    const command = Object.hasOwn(COMMANDS, cmd ?? "") ? COMMANDS[cmd] : null;
    if (!command) return { code: 2, out: USAGE };
    const ctx = {
        o: parsed.values,
        pos,
        now,
        run,
        ledgerPath,
        metricsLog: deps.metricsLog ?? `${dirname(ledgerPath)}/grouping-metrics.jsonl`,
        readFile: deps.readFile ?? ((p) => readFileSync(p, "utf8")),
        fetchQueue: deps.fetchQueue ?? (() => queue(openIssues(), now).queue),
        // with a fetchQueue given (tests), undefined: ledgerJobs takes the critical and high issues of the queue
        urgent:
            deps.urgent ??
            (() =>
                deps.fetchQueue
                    ? undefined
                    : new Set(
                          openIssues()
                              .filter((i) => URGENT.has(describe(i, now).priority))
                              .map((i) => i.number),
                      )),
        isAncestor: deps.isAncestor ?? gitAncestor,
        fallback: deps.fallback ?? fallbackJobs,
        // a caller naming its own ledger (a test) never fetches branch heads from GitHub
        git: deps.git ?? (deps.ledgerPath ? { ...GIT, heads: undefined } : GIT),
        guard: deps.guard ?? guardPaths,
        change: (fn) => mutate(ledgerPath, fn),
        facts: (numbers) => fetchFacts(numbers, [], run).issues,
        fetchOpen: deps.fetchOpen ?? openIssues,
        // with a fetchQueue and no fetchOpen given (tests), undefined: ledgerJobs takes the queue's issues as the open ones
        openNumbers: () =>
            deps.fetchQueue && !deps.fetchOpen
                ? undefined
                : new Set((deps.fetchOpen ?? openIssues)().map((i) => i.number)),
        session: deps.session ?? (() => lastRoundSession(ledgerPath)),
        machine: deps.machine ?? (() => ({ slots: slotFacts(now), load: loadavg()[0], cores: cpus().length })),
        ...sideEffects(deps, ledgerPath, now, run),
    };
    try {
        return command(ctx);
    } catch (error) {
        if (error instanceof Refused) return { code: 1, out: `refused: ${error.message}` };
        if (error.busy) return { code: 3, out: error.message };
        throw error;
    }
}

/**
 * Live waits whose target names no pull request, branch or group and that have no due time: nothing ends them but
 * `wait --end`, so check lists them rather than silently keeping them (#10171).
 * @param ledger the ledger
 * @returns one line naming them, or none
 */
export function unparsedWaitLines(ledger) {
    const open = liveWaits(ledger).filter((w) => !w.due && !isX9(w) && !resolveTarget(ledger, w.on));
    const stuck = open.filter((w) => !waitPrRef(ledger, w));
    if (!stuck.length) return [];
    const named = stuck.map((w) => "#" + w.issue + ' on "' + w.on + '"');
    return [`waits only wait --end ends: ${named.join(", ")}`];
}

const findingLine = (d) => {
    const issue = d.issue ? `#${d.issue} ` : "";
    const fix = d.fix ? ` (fix: ${d.fix.op})` : "";
    return `${d.group ?? "-"} ${issue}${d.kind}: ${d.detail}${fix}`;
};

// The open pull requests for the fix-red and open jobs; unreadable, they wait for the next check (jobs says so).
const readOpenPrs = (ctx) => {
    try {
        return ctx.fetchPrs();
    } catch (error) {
        console.error(`issue-groups: open pull requests unreadable: ${String(error.message).split("\n")[0]}`);
        return null;
    }
};

// The red full run's lane for the open jobs, read once per check --fix; unreadable, it is recorded so jobs and idle
// say so and hold nothing back on it.
const readRedLane = (ctx) => {
    try {
        return ctx.fetchLane();
    } catch (error) {
        return { error: String(error.message).split("\n")[0] };
    }
};

// Master's newest build verdict for the open jobs and idle, read once per check --fix; unreadable, it holds nothing.
const readMasterBuild = (ctx) => {
    try {
        return ctx.fetchMaster();
    } catch (error) {
        return { conclusion: null, error: String(error.message).split("\n")[0] };
    }
};

// Each live member's priority, from its labels, for the open jobs (a ready group's members are out of the queue).
const notePriorities = (ledger, issues) => {
    for (const m of ledger.groups.filter((x) => isLive(x)).flatMap((g) => g.members)) {
        const labels = issues.get(m.n)?.labels;
        if (labels) m.priority = bestPriority([labels]);
    }
};

// Applies each finding's fix, reporting the rest; returns whether a ready branch was found landed.
const applyDrift = (ledger, found, now, lines) => {
    for (const d of found) {
        if (!d.fix) {
            lines.push(`report ${findingLine(d)}`);
            continue;
        }
        try {
            lines.push(`fixed ${applyFix(ledger, d, now)}`);
        } catch (error) {
            if (!(error instanceof Refused)) throw error;
            lines.push(`skipped ${d.group} ${d.kind}: ${error.message}`);
        }
    }
    return found.some((d) => d.kind === "branch-merged");
};

/**
 * The `check` command: reads the facts once, then applies the fixes under the lock against the ledger as it is then.
 * @param ledgerPath the ledger file
 * @param o the options
 * @param ctx `{ run, git }`: the GraphQL runner and the git readers
 * @param now ms
 * @param isAncestor git ancestry test
 * @returns `{ code, out }`, code 1 when drift was found and not fixed
 */
function check(ledgerPath, o, ctx, now, isAncestor) {
    // the main checkout follows master from here, a command every round runs, never from a prose step it can skip
    const synced = o.fix ? ctx.sync() : null;
    const ledger = readLedger(ledgerPath);
    const live = ledger.groups.filter((g) => isLive(g));
    const numbers = live.filter((g) => g.state !== "frozen").flatMap((g) => g.members.map((m) => m.n));
    numbers.push(...Object.values(ledger.foldsOnly ?? {}));
    const refs = liveWaits(ledger).map((w) => waitPrRef(ledger, w));
    const prs = live.filter((g) => g.state === "frozen" && g.pr).map((g) => g.pr);
    prs.push(...refs.filter((r) => r?.pr).map((r) => r.pr));
    const branches = refs.filter((r) => r?.branch).map((r) => r.branch);
    // each waited branch's issue, whose markers say whether its job was released
    numbers.push(...branches.map((b) => branchIssue(b)).filter(Boolean));
    const unread = [];
    const facts = fetchFacts(numbers, prs, ctx.run, true, branches, unread);
    const unreadLines = unread.map((m) => `skipped an unreadable target: ${m}`);
    const readyBranches = live.filter((g) => g.state === "ready" && g.branch).map((g) => g.branch);
    facts.diffs = new Map(readyBranches.map((b) => [b, ctx.git.diff(b)]));
    if (ctx.git.landed) facts.landed = (sha) => ctx.git.landed(sha);
    if (ctx.git.branchLanded) facts.branchLanded = (b, since) => ctx.git.branchLanded(b, since);
    if (!o.fix) {
        const found = drift(ledger, facts, now, isAncestor);
        if (o.json) return { code: found.length ? 1 : 0, out: JSON.stringify(found, null, 2) };
        const lines = found.map((d) => findingLine(d));
        lines.push(
            ...unreadLines,
            ...unparsedWaitLines(ledger),
            `${found.length} differences, ${found.filter((d) => d.fix).length} fixable with --fix`,
        );
        return { code: found.length ? 1 : 0, out: ascii(lines.join("\n")) };
    }
    const openPrs = readOpenPrs(ctx);
    const redLane = readRedLane(ctx);
    const masterBuild = readMasterBuild(ctx);
    let landedAny = false;
    const result = mutate(ledgerPath, (current) => {
        const lines = synced?.line ? [synced.line, ...unreadLines] : [...unreadLines];
        if (openPrs) current.openPrs = { at: new Date(now).toISOString(), prs: openPrs };
        if (redLane) current.redLane = { at: new Date(now).toISOString(), ...redLane };
        if (masterBuild) current.masterBuild = { at: new Date(now).toISOString(), ...masterBuild };
        notePriorities(current, facts.issues);
        landedAny = applyDrift(current, drift(current, facts, now, isAncestor), now, lines);
        lines.push(...unparsedWaitLines(current), summary(current));
        return ok(ascii(lines.join("\n")));
    });
    // a landed branch's issues still carry in-progress: the sweep releases them now (check makes no label writes)
    const sweep = ctx.sweep(landedAny);
    return { ...result, out: `${result.out}\n${ascii(sweep.line)}` };
}

runCli(import.meta.url, "issue-groups", main);
