// Tests of tools/issue-groups.mjs: every lifecycle transition, the caps, routing, drift against GitHub-shaped
// answers, jobs, metrics, and concurrent writes to one ledger file from several processes.
// Run: node tools/issue-groups.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { namedIssues, sweepClaims } from "./issue-queue.mjs";

import {
    addMember,
    addWait,
    applyFix,
    archive,
    classOf,
    close,
    combineLines,
    combinePlan,
    compact,
    createGroup,
    drift,
    emptyLedger,
    foldsOnly,
    fetchAgentPrs,
    ghError,
    prsNote,
    fetchFacts,
    freeze,
    groupClass,
    idleVerdict,
    fetchMasterBuild,
    fetchRedLane,
    importScan,
    jobLines,
    laneNote,
    laneFiles,
    laneOf,
    ledgerJobs,
    main,
    MAX_ISSUES,
    MAX_POINTS,
    fetchClosedPrs,
    metrics,
    prRecord,
    mutate,
    newestMarker,
    readLedger,
    ready,
    release,
    route,
    runnersHold,
    runningJobs,
    setupNetworkRed,
    size,
    start,
    summary,
    unparsedWaitLines,
    waitPrRef,
    validate,
    workspaceSink,
} from "./issue-groups.mjs";

const NOW = Date.parse("2026-11-16T20:00:00Z");
const HOUR = 3_600_000;
const TOOL = fileURLToPath(new URL("./issue-groups.mjs", import.meta.url));
const dirs = [];
const tempDir = () => {
    const d = mkdtempSync(join(tmpdir(), "issue-groups-"));
    dirs.push(d);
    return d;
};
after(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/**
 * Issue facts: number -> labels. Unlisted issues read as effort:low.
 * @param spec `{ [n]: [label...] }`
 * @returns a Map of `{ labels }`
 */
const factsOf = (spec = {}) => {
    const m = new Map();
    for (let n = 1; n <= 40; n++) m.set(n, { labels: ["effort:low"] });
    for (const [n, labels] of Object.entries(spec)) m.set(Number(n), { labels });
    return m;
};

const fresh = () => emptyLedger();
const make = (ledger, lead, members = [], facts = factsOf(), files = ["a.ts"]) =>
    createGroup(ledger, { lead, members, why: "T3 same block", files, now: NOW, facts });
// A tests-class group, for tests of three or more members that are not about the source cap.
const THREE = ["a.test.ts"];

describe("create and the caps", () => {
    it("makes a proposed group led by the first issue", () => {
        const l = fresh();
        const g = make(l, 1, [{ n: 2, test: "T3" }]);
        assert.equal(g.id, "g1");
        assert.equal(g.state, "proposed");
        assert.deepEqual(
            g.members.map((m) => [m.n, m.test]),
            [
                [1, "lead"],
                [2, "T3"],
            ],
        );
    });

    it(`refuses issue ${MAX_ISSUES + 1} and point ${MAX_POINTS + 1}`, () => {
        const l = fresh();
        const extra = Array.from({ length: MAX_ISSUES }, (_, k) => ({ n: k + 2, test: k < 2 ? "T3" : "T5" }));
        assert.throws(() => make(l, 1, extra), /issues already|effort points/);
        // Issues of effort high (3 points each), one of low or medium for the rest of MAX_POINTS, and one low issue
        // (factsOf's default) past it, so a group of two or more issues reaches MAX_POINTS + 1.
        const highs = Math.floor(MAX_POINTS / 3);
        const rest = MAX_POINTS % 3;
        const spec = Object.fromEntries(Array.from({ length: highs }, (_, k) => [k + 1, ["effort:high"]]));
        if (rest) spec[highs + 1] = [rest === 1 ? "effort:low" : "effort:medium"];
        const members = Array.from({ length: highs + (rest ? 1 : 0) }, (_, k) => ({ n: k + 2, test: "T3" }));
        assert.throws(() => make(fresh(), 1, members, factsOf(spec)), new RegExp(`${MAX_POINTS + 1}|effort points`));
    });

    it("counts a T1 fold as no points but as an issue, and never counts a tracker", () => {
        const heavy = factsOf({ 1: ["effort:low"], 2: ["effort:high"], 3: ["effort:high"] });
        const g = make(
            fresh(),
            1,
            [
                { n: 2, test: "T3" },
                { n: 3, test: "T1-fold" },
            ],
            heavy,
            THREE,
        );
        assert.deepEqual(size(g), { issues: 3, points: 4 });
        g.members.push({ n: 9, test: "X7-tracker", points: 0 });
        assert.deepEqual(size(g), { issues: 3, points: 4 });
    });

    it("refuses owner-only and tracker issues, unknown tests and an issue already grouped", () => {
        const f = factsOf({ 2: ["ux-owner"], 3: ["tracking"] });
        assert.throws(() => make(fresh(), 1, [{ n: 2, test: "T3" }], f), /X3 owner-only/);
        assert.throws(() => make(fresh(), 1, [{ n: 3, test: "T3" }], f), /X7 tracker/);
        assert.throws(() => make(fresh(), 1, [{ n: 2, test: "same topic" }]), /test must be one of/);
        const l = fresh();
        make(l, 1, [{ n: 2, test: "T3" }]);
        assert.throws(() => make(l, 3, [{ n: 2, test: "T3" }]), /already in g1/);
    });

    it("lets a critical issue group only through T1 or T2 (rubric X2)", () => {
        const f = factsOf({ 1: ["priority:critical", "effort:low"] });
        assert.throws(() => make(fresh(), 1, [{ n: 2, test: "T3" }], f), /critical/);
        assert.equal(make(fresh(), 1, [{ n: 2, test: "T2" }], f).members.length, 2);
    });

    it("needs a reason", () => {
        assert.throws(() => createGroup(fresh(), { lead: 1, why: " ", now: NOW, facts: factsOf() }), /--why/);
    });
});

describe("risk classes, any member and each member's reason", () => {
    const docs = (l, lead, members = [], facts = factsOf(), files = ["design/ui/a.md"]) =>
        createGroup(l, { lead, members, why: "T5 same doc", files, now: NOW, facts });

    it("reads a change's class from its files", () => {
        assert.equal(classOf(["design/ci/a.md", "graphty/README.md", "x/notes.md"]), "docs");
        assert.equal(classOf(["graphty/test/a.test.ts", "x/fixtures/b.json", "c.md"]), "tests");
        assert.equal(classOf(["graphty/src/a.ts", "c.md"]), "source");
        assert.equal(classOf([]), "source", "unknown files read as the riskiest class");
        assert.equal(classOf(["design/ui/studio/tool/run.mjs"]), "source", "code under design/ is source");
        assert.equal(classOf(["design/ui/studio/tool/run.test.mjs", "design/a.md"]), "tests");
        assert.equal(classOf(["design/data/rows.json", "design/a.yaml"]), "docs");
        assert.equal(classOf(["graphty/src/latest-helpers.ts"]), "source", "only a test-helper path is a test helper");
        assert.equal(classOf(["tools/test-helpers/wait.mjs", "x/test-helper.ts"]), "tests");
        assert.equal(classOf([".claude/skills/issue-round/SKILL.md"]), "source", "the rounds' instructions are source");
        assert.equal(classOf(["CLAUDE.md"]), "source");
        assert.equal(classOf(["graphty/CLAUDE.md"]), "source");
    });

    it(`caps each class: docs 10 issues and no points, tests 8 and 12, source ${MAX_ISSUES} and ${MAX_POINTS}`, () => {
        const heavy = factsOf(Object.fromEntries(Array.from({ length: 12 }, (_, k) => [k + 1, ["effort:high"]])));
        const ten = Array.from({ length: 9 }, (_, k) => ({ n: k + 2, test: "T6" }));
        const g = docs(fresh(), 1, ten, heavy);
        assert.deepEqual([groupClass(g), size(g)], ["docs", { issues: 10, points: 30 }]);
        assert.throws(() => docs(fresh(), 1, [...ten, { n: 11, test: "T6" }], heavy), /docs cap 10/);
        const tests = (members, f) =>
            createGroup(fresh(), { lead: 1, members, why: "T6", files: ["layout/test/a.test.ts"], now: NOW, facts: f });
        const light = factsOf(Object.fromEntries(Array.from({ length: 12 }, (_, k) => [k + 1, ["effort:low"]])));
        const seven = Array.from({ length: 7 }, (_, k) => ({ n: k + 2, test: "T6" }));
        assert.equal(groupClass(tests(seven, light)), "tests");
        assert.throws(() => tests([...seven, { n: 9, test: "T6" }], light), /tests cap 8/);
        assert.throws(() => tests(seven.slice(0, 4), heavy), /tests cap 12/);
    });

    it("takes the riskiest member's class, and T6 never holds in a source group", () => {
        const l = fresh();
        const f = factsOf();
        const g = docs(
            l,
            1,
            [2, 3, 4].map((n) => ({ n, test: "T6" })),
        );
        assert.throws(
            () => addMember(l, g.id, { n: 5, test: "T3", cls: "source", now: NOW, facts: f }),
            /T6 holds only between docs or tests/,
        );
        addMember(l, g.id, { n: 5, test: "T6", now: NOW, facts: f });
        assert.equal(groupClass(g), "docs", "a member with no class of its own takes the group's files' class");
        const h = docs(l, 6);
        addMember(l, h.id, { n: 7, test: "T3", cls: "source", now: NOW, facts: f });
        assert.equal(groupClass(h), "source", "a source member makes the whole group source");
        assert.throws(() => addMember(l, h.id, { n: 8, test: "T6", cls: "docs", now: NOW, facts: f }), /T6/);
        assert.throws(() => addMember(l, h.id, { n: 8, test: "T3", cls: "prose", now: NOW, facts: f }), /class must/);
    });

    it("lets an issue hold against any member, and records which", () => {
        const l = fresh();
        const f = factsOf();
        make(l, 1, [{ n: 2, test: "T3", why: "#2 also edits parse()" }], f, THREE);
        assert.throws(() => addMember(l, "g1", { n: 3, test: "T3", with: 9, now: NOW, facts: f }), /not a member/);
        assert.match(
            route(l, { n: 3, to: "g1", test: "T4", with: 2, now: NOW, facts: f }),
            /added to g1 \(T4 with #2\)/,
        );
        assert.deepEqual(
            l.groups[0].members.map((m) => [m.n, m.test, m.with, m.why]),
            [
                [1, "lead", null, null],
                [2, "T3", 1, "#2 also edits parse()"],
                [3, "T4", 2, null],
            ],
        );
        const r = ledgerJobs(l, q([1, "high"], [2, "high"], [3, "high"]), NOW);
        assert.deepEqual(r.jobs[0].tests, ["lead", "T3", "T4@2"]);
        assert.throws(() => make(fresh(), 1, [{ n: 2, test: "T3", with: 3 }]), /not an earlier member/);
    });

    it("never takes a scan member with no reason of its own, or the group's summary as its reason", () => {
        const l = fresh();
        const scan = {
            builtAt: new Date(NOW).toISOString(),
            jobs: [
                {
                    issues: [1, 2, 3, 4, 5],
                    why: "fidelity",
                    files: THREE,
                    members: [
                        { n: 2, test: "T3", why: "#2 changes the same reader" },
                        { n: 3, test: "T3", why: "fidelity" },
                        { n: 4, test: "T3" },
                        { n: 5, test: "T4", with: 2, why: "same rows as #2" },
                    ],
                },
            ],
        };
        assert.deepEqual(importScan(l, scan, NOW), { groups: 4, issues: 5, unreasoned: 2, waiting: [] });
        assert.deepEqual(
            l.groups.map((g) => g.members.map((m) => m.n)),
            [[1, 2], [3], [4], [5]],
            "#5 holds against #2, which is no longer in the group being filled, so it does not ride with #4",
        );
    });
});

describe("the lifecycle", () => {
    it("proposed -> started -> ready -> frozen -> closed, and refuses members once started or frozen", () => {
        const l = fresh();
        const f = factsOf();
        make(l, 1, [], f, THREE);
        addMember(l, "g1", { n: 2, test: "T3", now: NOW, facts: f });
        start(l, "g1", "fix/1-x", NOW);
        assert.throws(
            () => addMember(l, "g1", { n: 3, test: "T3", now: NOW, facts: f }),
            /started: it takes no members/,
        );
        ready(l, "g1", "abc", NOW);
        freeze(l, "g1", 900, NOW);
        assert.throws(() => addMember(l, "g1", { n: 3, test: "T3", now: NOW, facts: f }), /frozen/);
        close(l, "g1", true, NOW);
        const g = l.groups[0];
        assert.equal(g.state, "closed");
        assert.deepEqual(
            g.history.map((h) => h.event),
            ["create", "add", "start", "ready", "freeze", "merged"],
        );
        assert.throws(() => start(l, "g1", "b", NOW), /closed: cannot start/);
    });

    it("lets a ready branch take two joins, each making it started again", () => {
        const l = fresh();
        const f = factsOf();
        // A tests-class group, so the third join is refused for its count and not for the source cap.
        createGroup(l, { lead: 1, why: "T3 same block", files: ["a.test.ts"], cls: "tests", now: NOW, facts: f });
        const join = (n) => addMember(l, "g1", { n, test: "T3", cls: "tests", now: NOW, facts: f });
        start(l, "g1", "fix/1", NOW);
        ready(l, "g1", "s1", NOW);
        assert.equal(join(2).joined, true);
        assert.equal(l.groups[0].state, "started");
        ready(l, "g1", "s2", NOW);
        join(3);
        ready(l, "g1", "s3", NOW);
        assert.throws(() => join(4), /2 joins/);
        assert.equal(l.groups[0].readySince, new Date(NOW).toISOString());
    });

    it("release splits a member out for good; the last one out dissolves the group", () => {
        const l = fresh();
        const f = factsOf();
        make(l, 1, [{ n: 2, test: "T3" }]);
        release(l, "g1", 1, "not part of it", NOW);
        assert.equal(l.groups[0].lead, 2, "a proposed group takes its next member as lead");
        assert.throws(() => addMember(l, "g1", { n: 1, test: "T3", now: NOW, facts: f }), /never routed back/);
        assert.match(route(l, { n: 1, to: "g1", test: "T3", now: NOW, facts: f }), /starts g1-2 \(released/);
        release(l, "g1", 2, "not part either", NOW);
        assert.equal(l.groups[0].state, "dissolved");
    });

    it("closing unmerged dissolves the follow-up group and expires its waits", () => {
        const l = fresh();
        const f = factsOf();
        make(l, 1);
        freeze(l, "g1", 900, NOW);
        assert.match(route(l, { n: 2, to: "g1", test: "T3", now: NOW, facts: f }), /follow-up g2/);
        assert.match(close(l, "g1", false, NOW), /dissolved; 1 waits settled; follow-up dissolved/);
        assert.equal(l.groups.find((g) => g.id === "g2").state, "dissolved");
        assert.match(l.waits[0].expired, /base closed unmerged/);
        // routed again later, it never goes back to the dead group's line
        assert.match(route(l, { n: 2, to: "g1", test: "T3", now: NOW, facts: f }), /starts g2-2/);
    });

    it("a merge ends the waits and makes the follow-up group startable", () => {
        const l = fresh();
        const f = factsOf();
        make(l, 1);
        freeze(l, "g1", 900, NOW);
        route(l, { n: 2, to: "#900", test: "T3", now: NOW, facts: f });
        route(l, { n: 3, to: "g1", test: "T4", now: NOW, facts: f });
        const follow = l.groups.find((g) => g.id === "g2");
        assert.deepEqual(
            follow.members.map((m) => m.n),
            [2, 3],
        );
        assert.equal(follow.after, "g1");
        close(l, "g1", true, NOW);
        assert.equal(follow.after, null);
        assert.ok(l.waits.every((w) => w.ended?.endsWith("merged")));
    });
});

describe("route", () => {
    it("starts a group of its own when nothing fits or the target is closed", () => {
        const l = fresh();
        const f = factsOf();
        assert.match(route(l, { n: 1, now: NOW, facts: f }), /starts g1 \(no group fits\)/);
        make(l, 2);
        close(l, "g2", true, NOW);
        assert.match(route(l, { n: 3, to: "g2", test: "T3", now: NOW, facts: f }), /starts g3 \(g2 is closed\)/);
    });

    it("adds to a proposed group, joins a ready one, and starts its own when the target is full", () => {
        const l = fresh();
        // #1 (low), #2 (low) and low fillers fill g1 to the point cap, so #4 overflows it.
        const fillers = Array.from({ length: MAX_POINTS - 2 }, (_, k) => k + 10);
        const f = factsOf({
            1: ["effort:low"],
            2: ["effort:low"],
            3: ["effort:low"],
            ...Object.fromEntries(fillers.map((n) => [n, ["effort:low"]])),
        });
        make(
            l,
            1,
            fillers.map((n) => ({ n, test: "T3" })),
            f,
        );
        assert.match(route(l, { n: 2, to: "g1", test: "T3", now: NOW, facts: f }), /added to g1/);
        assert.match(route(l, { n: 4, to: "g1", test: "T3", now: NOW, facts: f }), /starts g4 \(g1 is full/);
        make(l, 5, [], f);
        start(l, "g5", "fix/5", NOW);
        ready(l, "g5", "s", NOW);
        assert.match(route(l, { n: 3, to: "fix/5", test: "T2", now: NOW, facts: f, join: true }), /joins ready g5/);
    });

    it("makes an issue wait on a ready branch unless the round asks for a join", () => {
        const l = fresh();
        const f = factsOf();
        make(l, 1);
        start(l, "g1", "fix/1", NOW);
        ready(l, "g1", "s", NOW);
        assert.match(route(l, { n: 2, to: "fix/1", test: "T3", now: NOW, facts: f }), /waits on g1/);
        assert.match(route(l, { n: 2, to: "fix/1", test: "T3", now: NOW, facts: f }), /waits on g1/);
        const g = l.groups[0];
        assert.deepEqual([g.state, g.joins, g.members.length, l.waits.length], ["ready", 0, 1, 1]);
        assert.match(route(l, { n: 2, to: "fix/1", test: "T3", now: NOW, facts: f, join: true }), /joins ready g1/);
        assert.deepEqual([g.state, g.joins], ["started", 1]);
        assert.match(l.waits[0].ended, /joined/);
    });

    it("waits on a started branch, then joins once it is ready", () => {
        const l = fresh();
        const f = factsOf();
        make(l, 1);
        start(l, "g1", "fix/1", NOW);
        assert.match(route(l, { n: 2, to: "g1", test: "T3", now: NOW, facts: f }), /waits on g1/);
        assert.deepEqual(ready(l, "g1", "s", NOW), [2], "ready names the waiters to route again");
        assert.match(route(l, { n: 2, to: "g1", test: "T3", now: NOW, facts: f, join: true }), /joins ready g1/);
    });

    it("moves waiters on a started branch into the follow-up group when its pull request opens", () => {
        const l = fresh();
        const f = factsOf();
        make(l, 1);
        start(l, "g1", "fix/1", NOW);
        route(l, { n: 2, to: "g1", test: "T3", now: NOW, facts: f });
        freeze(l, "g1", 901, NOW, f);
        const live = l.waits.filter((w) => !w.ended && !w.expired);
        assert.equal(live.length, 1);
        assert.equal(l.groups.find((g) => g.id === "g2").after, "g1");
    });

    it("keeps a wait on an open pull request live for an issue in its own proposed group (#11231)", () => {
        const l = fresh();
        const f = factsOf();
        l.scannedAt = new Date(NOW).toISOString();
        make(l, 1);
        make(l, 2);
        start(l, "g1", "fix/1", NOW, [1]);
        addWait(l, { n: 2, on: "fix/1", why: "same file", now: NOW });
        addWait(l, { n: 2, on: "#901", why: "same file", now: NOW });
        freeze(l, "g1", 901, NOW, f);
        assert.equal(l.waits.filter((w) => !w.ended && !w.expired).length, 2, "both waits stay live");
        assert.equal(l.groups.find((g) => g.id === "g2").state, "proposed");
        const jobs = ledgerJobs(l, q([2, "high"]), NOW);
        assert.deepEqual(jobs.jobs, [], "no job while #901 is open");
        close(l, "g1", true, NOW);
        assert.deepEqual(
            ledgerJobs(l, q([2, "high"]), NOW).jobs.map((j) => j.issues),
            [[2]],
            "offered once it merges",
        );
    });

    it("refuses a full follow-up group and an owner-only issue", () => {
        const l = fresh();
        const f = factsOf({ 30: ["needs-decision"] });
        make(l, 1);
        freeze(l, "g1", 900, NOW);
        // Issues of effort low (1 point each) until the follow-up group is full.
        const fit = Math.min(MAX_ISSUES, MAX_POINTS);
        for (let n = 2; n <= fit + 1; n++) route(l, { n, to: "g1", test: "T3", now: NOW, facts: f });
        assert.throws(() => route(l, { n: fit + 2, to: "g1", test: "T3", now: NOW, facts: f }), /follow-up full/);
        assert.throws(() => route(l, { n: 30, now: NOW, facts: f }), /owner-only/);
    });

    it("is a no-op for an issue already grouped", () => {
        const l = fresh();
        make(l, 1);
        assert.match(route(l, { n: 1, now: NOW, facts: factsOf() }), /already in g1/);
    });

    it("records an X9 wait that only a landed commit ends", () => {
        const l = fresh();
        assert.match(addWait(l, { n: 7, on: "#7953", x9: "0535547", why: "cause unmerged", now: NOW }), /X9 0535547/);
        assert.match(addWait(l, { n: 7, on: "#7953", x9: "0535547", why: "again", now: NOW }), /already waits/);
        const found = drift(l, { issues: new Map(), prs: new Map() }, NOW, (sha) => sha === "0535547");
        assert.equal(found[0].kind, "x9-landed");
        applyFix(l, found[0], NOW);
        assert.match(l.waits[0].ended, /landed/);
    });

    it("ends a wait on a pull request that merged or closed, by number or by branch, and leaves open ones", () => {
        const l = fresh();
        addWait(l, { n: 3, on: "#8667", why: "same file", now: NOW });
        addWait(l, { n: 4, on: "fix/8657-x", why: "same file", now: NOW });
        addWait(l, { n: 5, on: "#8700", why: "same file", now: NOW });
        addWait(l, { n: 6, on: "owner-figma", why: "owner", now: NOW });
        const prs = new Map([
            [8667, { number: 8667, state: "MERGED" }],
            [8700, { number: 8700, state: "OPEN" }],
        ]);
        const closedAt = new Date(NOW + HOUR).toISOString();
        const branchPrs = new Map([["fix/8657-x", { number: 8657, state: "CLOSED", closedAt }]]);
        const found = drift(l, { issues: new Map(), prs, branchPrs }, NOW + 2 * HOUR);
        assert.deepEqual(
            found.map((d) => [d.issue, d.kind, d.detail]),
            [
                [3, "wait-target-done", "#8667 merged"],
                [4, "wait-target-done", "#8657 closed unmerged"],
            ],
        );
        for (const d of found) applyFix(l, d, NOW + 2 * HOUR);
        assert.match(l.waits[0].ended, /#8667 merged$/);
        assert.match(l.waits[1].ended, /#8657 closed unmerged$/);
        assert.equal(l.waits[2].ended, null);
        assert.equal(l.waits[3].ended, null);
        assert.deepEqual(drift(l, { issues: new Map(), prs, branchPrs }, NOW), [], "a second check finds nothing");
    });

    it("keeps a wait on a branch whose closed pull request is older than the wait, until its job is released (#11582)", () => {
        const l = fresh();
        addWait(l, { n: 11503, on: "fix/11211-hover-after-zoom", why: "new job on the branch", now: NOW });
        const closedAt = new Date(NOW - 11 * HOUR).toISOString();
        const branchPrs = new Map([["fix/11211-hover-after-zoom", { number: 11363, state: "CLOSED", closedAt }]]);
        const taken = {
            ...comment(1, "pipeline-round: taken by s, branch fix/11211-hover-after-zoom"),
            createdAt: new Date(NOW - HOUR).toISOString(),
        };
        const issues = new Map([[11211, { state: "OPEN", labels: [], comments: [taken] }]]);
        assert.deepEqual(
            drift(l, { issues, prs: new Map(), branchPrs }, NOW + HOUR),
            [],
            "the old pull request ends nothing",
        );
        const oldRelease = {
            ...comment(2, "pipeline-round: released -- two attempts"),
            createdAt: new Date(NOW - 2 * HOUR).toISOString(),
        };
        issues.get(11211).comments = [oldRelease];
        assert.deepEqual(
            drift(l, { issues, prs: new Map(), branchPrs }, NOW + HOUR),
            [],
            "nor does a release before it",
        );
        const release = {
            ...comment(3, "pipeline-round: released -- gave up"),
            createdAt: new Date(NOW + HOUR).toISOString(),
        };
        issues.get(11211).comments = [taken, release];
        const found = drift(l, { issues, prs: new Map(), branchPrs }, NOW + 2 * HOUR);
        assert.deepEqual(
            found.map((d) => [d.issue, d.kind, d.detail]),
            [[11503, "wait-target-done", "fix/11211-hover-after-zoom job released"]],
        );
    });

    it("lets a wait with a due time hold its issue only until then, and check --fix ends it after", () => {
        const l = fresh();
        l.scannedAt = new Date(NOW).toISOString();
        const due = new Date(NOW + HOUR).toISOString();
        assert.match(addWait(l, { n: 3, on: "#8667", due, why: "re-measure", now: NOW }), /until/);
        assert.throws(() => addWait(l, { n: 4, on: "#1", due: "soon", why: "x", now: NOW }), /not a time/);
        assert.deepEqual(ledgerJobs(l, q([3, "high"]), NOW).rescan, [], "held before the due time");
        assert.deepEqual(drift(l, { issues: new Map(), prs: new Map() }, NOW), []);
        const later = NOW + 2 * HOUR;
        assert.deepEqual(ledgerJobs(l, q([3, "high"]), later).rescan, [3], "offered once the due time passed");
        const found = drift(l, { issues: new Map(), prs: new Map() }, later);
        assert.deepEqual(
            found.map((d) => d.kind),
            ["wait-due"],
        );
        applyFix(l, found[0], later);
        assert.match(l.waits[0].ended, /due .* passed$/);
    });

    it("sets a due time and why on a live wait it already holds (#9743)", () => {
        const l = fresh();
        addWait(l, { n: 3, on: "#8667", why: "same file", now: NOW });
        assert.match(addWait(l, { n: 3, on: "#8667", why: "again", now: NOW }), /already waits/);
        const due = new Date(NOW + HOUR).toISOString();
        assert.equal(
            addWait(l, { n: 3, on: "#8667", due, why: "re-check", now: NOW }),
            `#3 waits on #8667 until ${due}`,
        );
        assert.equal(l.waits.length, 1);
        assert.equal(l.waits[0].due, due);
        assert.equal(l.waits[0].why, "re-check");
        assert.deepEqual(ledgerJobs(l, q([3, "high"]), NOW + 2 * HOUR).rescan, [3], "the new due time holds");
    });

    it("ends a stand-alone wait with --end (#9743)", () => {
        const l = fresh();
        assert.throws(() => addWait(l, { n: 3, on: "#8667", end: true, why: "dead", now: NOW }), /no live wait/);
        addWait(l, { n: 3, on: "#8667", why: "same file", now: NOW });
        assert.match(addWait(l, { n: 3, on: "#8667", end: true, why: "base abandoned", now: NOW }), /no longer waits/);
        assert.match(l.waits[0].ended, /base abandoned$/);
        assert.deepEqual(ledgerJobs(l, q([3, "high"]), NOW).rescan, [3], "released");
    });
});

describe("fetchFacts", () => {
    it("reads each branch's newest pull request and skips a number that is an issue, in one query", () => {
        const queries = [];
        const run = (q) => {
            queries.push(q);
            return {
                repository: {
                    p1677: {},
                    p8667: { number: 8667, state: "MERGED", commits: { nodes: [] } },
                    h0: { nodes: [{ number: 8657, state: "CLOSED" }] },
                    h1: { nodes: [] },
                },
            };
        };
        const f = fetchFacts([], [1677, 8667], run, false, ["fix/8657-x", "fix/9-y"]);
        assert.equal(queries.length, 1);
        assert.deepEqual([...f.prs.keys()], [8667]);
        assert.deepEqual([...f.branchPrs], [["fix/8657-x", { number: 8657, state: "CLOSED" }]]);
    });
});

describe("archive, compact, import and validate", () => {
    it("archives groups closed over 7 days ago and compacts stale proposals and old waits", () => {
        const l = fresh();
        make(l, 1);
        close(l, "g1", true, NOW - 8 * 24 * HOUR);
        make(l, 2);
        l.groups[1].refreshed = new Date(NOW - 25 * HOUR).toISOString();
        make(l, 3);
        l.waits.push({
            issue: 9,
            on: "g1",
            test: "T3",
            since: "x",
            ended: `${new Date(NOW - 9 * 24 * HOUR).toISOString()} merged`,
        });
        assert.deepEqual(
            archive(structuredClone(l), NOW).map((g) => g.id),
            ["g1"],
        );
        const r = compact(l, NOW);
        assert.deepEqual([r.archived.map((g) => g.id), r.dropped, r.waits], [["g1"], ["g2"], 1]);
        assert.deepEqual(
            l.groups.map((g) => g.id),
            ["g3"],
        );
    });

    it("import-scan replaces proposals, skips issues already in work, and cuts a job over its class's cap", () => {
        const l = fresh();
        make(l, 1);
        make(l, 2);
        start(l, "g2", "fix/2", NOW);
        // A job one issue over the source cap (#3 on), then a last issue that holds against #4.
        const over = Array.from({ length: MAX_ISSUES + 1 }, (_, k) => k + 3);
        const last = over.at(-1) + 1;
        const scan = {
            builtAt: "2026-11-16T19:59:00Z",
            jobs: [
                {
                    issues: [2, ...over],
                    why: "T3 same block",
                    files: ["a.ts"],
                    members: [
                        ...over.map((n) => ({ n, test: "T3", points: 1, why: `#${n} edits parse()` })),
                        { n: last, test: "T3", with: 4, points: 1, why: `#${last} edits parse() too` },
                    ],
                },
            ],
        };
        scan.jobs[0].issues.push(last);
        assert.deepEqual(importScan(l, scan, NOW), { groups: 2, issues: over.length + 1, unreasoned: 0, waiting: [] });
        assert.deepEqual(
            l.groups.map((g) => [g.id, g.members.map((m) => m.n)]),
            [
                ["g2", [2]],
                ["g3", over.slice(0, MAX_ISSUES)],
                [`g${over.at(-1)}`, [over.at(-1), last]],
            ],
            "the last issue holds against #4, cut into the first part, and still rides in the second",
        );
        assert.equal(l.scannedAt, "2026-11-16T19:59:00Z");
        assert.equal(l.groups.at(-1).origin, "g3", "a cut part remembers the job it came from");
        assert.equal(l.groups[1].members[1].why, "#4 edits parse()");
    });

    it("validate finds an issue in two live groups", () => {
        const l = fresh();
        make(l, 1);
        l.groups.push({ ...structuredClone(l.groups[0]), id: "g1b" });
        assert.deepEqual(validate(l), ["#1 is in g1 and g1b"]);
        assert.deepEqual(validate({}), ["no groups list"]);
    });
});

const user = (login) => ({ __typename: "User", login });
const comment = (databaseId, body, login = "graphty-agent") => ({
    databaseId,
    createdAt: "2026-11-16T10:00:00Z",
    body,
    author: user(login),
    editor: null,
    lastEditedAt: null,
});

describe("markers and drift", () => {
    it("takes the newest trusted state marker by databaseId, never by time", () => {
        const comments = [
            { ...comment(30, "pipeline-round: ready fix/1 aaa"), createdAt: "2026-11-16T09:00:00Z" },
            {
                ...comment(20, "pipeline-round: opened fix/1 https://github.com/o/r/pull/77"),
                createdAt: "2026-11-16T11:00:00Z",
            },
            comment(40, "pipeline-round: diagnosis -- not a state marker"),
            comment(50, "pipeline-round: opened fix/9 https://github.com/o/r/pull/99", "stranger"),
        ];
        const m = newestMarker(comments);
        assert.deepEqual([m.kind, m.branch, m.sha], ["ready", "fix/1", "aaa"]);
        assert.equal(newestMarker(comments, "ready").pr, 77);
        const taken = newestMarker([
            comment(1, "pipeline-round: taken by session s, branch fix/3-x, worktree w -- why"),
        ]);
        assert.equal(taken.branch, "fix/3-x");
    });

    const issueFacts = (state, labels, comments) => ({ state, labels, comments });

    it("follows markers: taken starts, ready readies, opened freezes; a merged pull request closes", () => {
        const l = fresh();
        make(l, 1);
        make(l, 2);
        make(l, 3);
        make(l, 4);
        freeze(l, "g4", 444, NOW);
        const issues = new Map([
            [
                1,
                issueFacts(
                    "OPEN",
                    ["in-progress"],
                    [comment(1, "pipeline-round: taken by session s, branch fix/1-a, worktree w -- x")],
                ),
            ],
            [2, issueFacts("OPEN", ["in-progress"], [comment(2, "pipeline-round: ready fix/2-b bbb")])],
            [
                3,
                issueFacts(
                    "OPEN",
                    ["in-progress"],
                    [comment(3, "pipeline-round: opened fix/3-c https://github.com/o/r/pull/333")],
                ),
            ],
        ]);
        const prs = new Map([[444, { state: "MERGED" }]]);
        const found = drift(l, { issues, prs }, NOW);
        assert.deepEqual(
            found.map((d) => [d.group, d.kind]),
            [
                ["g1", "started"],
                ["g2", "ready"],
                ["g3", "opened"],
                ["g4", "merged"],
            ],
        );
        for (const d of found) applyFix(l, d, NOW);
        assert.deepEqual(
            l.groups.map((g) => [g.state, g.branch, g.pr]),
            [
                ["started", "fix/1-a", null],
                ["ready", "fix/2-b", null],
                ["frozen", "fix/3-c", 333],
                ["closed", null, 444],
            ],
        );
    });

    it("ignores a proposed member's old markers once no claim holds it, and drops a closed one", () => {
        const l = fresh();
        make(l, 1, [{ n: 2, test: "T3" }]);
        const issues = new Map([
            [1, issueFacts("OPEN", [], [comment(1, "pipeline-round: opened fix/1 https://github.com/o/r/pull/5")])],
            [2, issueFacts("CLOSED", [], [])],
        ]);
        const found = drift(l, { issues, prs: new Map() }, NOW);
        assert.deepEqual(
            found.map((d) => d.kind),
            ["member-closed"],
        );
        applyFix(l, found[0], NOW);
        assert.deepEqual(
            l.groups[0].members.map((m) => m.n),
            [1],
        );
    });

    it("releases a member whose newest marker is released, and still follows what came before it", () => {
        const l = fresh();
        make(l, 1, [{ n: 2, test: "T3" }]);
        start(l, "g1", "fix/1", NOW);
        const issues = new Map([
            [
                1,
                issueFacts(
                    "OPEN",
                    ["in-progress"],
                    [comment(5, "pipeline-round: opened fix/1 https://github.com/o/r/pull/8")],
                ),
            ],
            [
                2,
                issueFacts(
                    "OPEN",
                    [],
                    [
                        comment(3, "pipeline-round: ready fix/1 s"),
                        comment(6, "pipeline-round: released -- not part of fix/1: other code"),
                    ],
                ),
            ],
        ]);
        const found = drift(l, { issues, prs: new Map() }, NOW);
        assert.deepEqual(
            found.map((d) => d.kind),
            ["released", "opened"],
        );
        for (const d of found) applyFix(l, d, NOW);
        assert.deepEqual([l.groups[0].state, l.groups[0].members.map((m) => m.n)], ["frozen", [1]]);
    });

    it("folds groups one job took on one branch into a single group", () => {
        const l = fresh();
        make(l, 1);
        make(l, 2);
        const marker = comment(
            9,
            "pipeline-round: taken by session s, branch fix/1-both, worktree w, group #1 #2 -- x",
        );
        const issues = new Map([
            [1, issueFacts("OPEN", ["in-progress"], [marker])],
            [2, issueFacts("OPEN", ["in-progress"], [marker])],
        ]);
        const lines = drift(l, { issues, prs: new Map() }, NOW).map((d) => applyFix(l, d, NOW));
        assert.match(lines[1], /g2 \(#2\) absorbed into g1/);
        assert.deepEqual(
            l.groups[0].members.map((m) => [m.n, m.test]),
            [
                [1, "lead"],
                [2, "legacy"],
            ],
        );
    });

    it("folds the groups of finished branches combined into one new branch, keeping their history", () => {
        const l = fresh();
        make(l, 1, [], factsOf(), THREE);
        start(l, "g1", "fix/1-a", NOW);
        ready(l, "g1", "s1", NOW);
        make(l, 2, [{ n: 3, test: "T3", why: "same block" }], factsOf(), THREE);
        start(l, "g2", "fix/2-b", NOW);
        ready(l, "g2", "s2", NOW);
        addWait(l, { n: 9, on: "fix/2-b", why: "staged on it", now: NOW });
        const marks = (n) =>
            issueFacts(
                "OPEN",
                ["in-progress"],
                [
                    comment(n, `pipeline-round: ready ${n === 1 ? "fix/1-a s1" : "fix/2-b s2"}`),
                    comment(
                        100 + n,
                        "pipeline-round: taken by session s, branch fix/1-batch, worktree w, group #1 #2 #3 -- combines fix/1-a fix/2-b",
                    ),
                    comment(200 + n, "pipeline-round: ready fix/1-batch cafe"),
                ],
            );
        const issues = new Map([1, 2, 3].map((n) => [n, marks(n)]));
        const found = drift(l, { issues, prs: new Map() }, NOW);
        assert.deepEqual(
            found.map((d) => [d.group, d.kind]),
            [
                ["g1", "combined"],
                ["g2", "combined"],
            ],
        );
        for (const d of found) applyFix(l, d, NOW);
        const host = l.groups.find((g) => g.branch === "fix/1-batch");
        assert.deepEqual(
            [host.id, host.state, host.members.map((m) => m.n), host.aliases],
            ["g1-2", "ready", [1, 2, 3], ["fix/1-a", "fix/2-b"]],
        );
        for (const id of ["g1", "g2"]) {
            const old = l.groups.find((g) => g.id === id);
            assert.deepEqual([old.state, old.supersededBy], ["dissolved", "g1-2"]);
            assert.ok(
                old.history.some((h) => h.event === "ready"),
                "the old group's history is kept",
            );
        }
        assert.equal(l.waits[0].on, "g1-2", "a wait on an old branch follows it");
        assert.deepEqual(drift(l, { issues, prs: new Map() }, NOW), [], "a second check finds nothing more");
        // the combined branch opens: the new group freezes
        for (const n of [1, 2, 3]) {
            issues
                .get(n)
                .comments.push(comment(300 + n, "pipeline-round: opened fix/1-batch https://github.com/o/r/pull/77"));
        }
        for (const d of drift(l, { issues, prs: new Map() }, NOW)) applyFix(l, d, NOW);
        assert.deepEqual([host.state, host.pr], ["frozen", 77]);
    });

    it("never folds on a member re-taken elsewhere, or on a combine that is only taken", () => {
        const l = fresh();
        make(l, 1, [{ n: 2, test: "T3" }]);
        start(l, "g1", "fix/1-a", NOW);
        const taken = (id, branch) =>
            comment(id, `pipeline-round: taken by session s, branch ${branch}, worktree w -- x`);
        const issues = new Map([
            [1, issueFacts("OPEN", ["in-progress"], [taken(1, "fix/1-a")])],
            [2, issueFacts("OPEN", ["in-progress"], [taken(2, "fix/1-a"), taken(5, "fix/2-x")])],
        ]);
        assert.deepEqual(
            drift(l, { issues, prs: new Map() }, NOW).map((d) => [d.kind, Boolean(d.fix)]),
            [["branch", false]],
            "#1 still runs on fix/1-a: report, never move it",
        );
        issues.get(2).comments.push(comment(6, "pipeline-round: ready fix/2-x s"));
        assert.deepEqual(
            drift(l, { issues, prs: new Map() }, NOW).map((d) => [d.kind, Boolean(d.fix)]),
            [["branch", false]],
            "one member finished elsewhere is still not the group moving",
        );
        const m = fresh();
        make(m, 3);
        start(m, "g3", "fix/3-a", NOW);
        ready(m, "g3", "s3", NOW);
        const combining = new Map([
            [
                3,
                issueFacts(
                    "OPEN",
                    ["in-progress"],
                    [comment(1, "pipeline-round: ready fix/3-a s3"), taken(2, "fix/3-batch")],
                ),
            ],
        ]);
        assert.deepEqual(
            drift(m, { issues: combining, prs: new Map() }, NOW).map((d) => [d.kind, Boolean(d.fix)]),
            [["branch", false]],
            "a combine that may still be abandoned leaves the old group alone",
        );
    });

    it("sends waits of a later folded group to the follow-up group when the combined branch already opened", () => {
        const l = fresh();
        for (const n of [1, 2]) {
            make(l, n);
            start(l, `g${n}`, `fix/${n}-a`, NOW);
            ready(l, `g${n}`, `s${n}`, NOW);
        }
        addWait(l, { n: 8, on: "g1", why: "staged", now: NOW });
        l.waits.push({ issue: 9, on: "g2", test: "T3", since: new Date(NOW).toISOString(), why: "same block" });
        const opened = (n) =>
            issueFacts(
                "OPEN",
                ["in-progress"],
                [comment(n, "pipeline-round: opened fix/1-batch https://github.com/o/r/pull/7")],
            );
        const issues = new Map([1, 2].map((n) => [n, opened(n)]));
        for (const d of drift(l, { issues, prs: new Map() }, NOW)) applyFix(l, d, NOW);
        const host = l.groups.find((g) => g.branch === "fix/1-batch");
        assert.equal(host.state, "frozen");
        const follow = l.groups.find((g) => g.id === host.followUp);
        assert.deepEqual(
            follow?.members.map((m) => m.n),
            [9],
            "the T3 wait from the second old group reached it",
        );
    });

    it("reads a ready branch's class from its diff for the cap", () => {
        const l = fresh();
        const f = factsOf();
        const g = createGroup(l, {
            lead: 1,
            members: [2, 3, 4, 5].map((n) => ({ n, test: "T6" })),
            why: "docs",
            files: ["design/ui/a.md"],
            now: NOW,
            facts: f,
        });
        start(l, g.id, "docs/1-a", NOW);
        ready(l, g.id, "s", NOW);
        const issues = new Map(
            [1, 2, 3, 4, 5].map((n) => [
                n,
                issueFacts("OPEN", ["in-progress"], [comment(n, "pipeline-round: ready docs/1-a s")]),
            ]),
        );
        assert.deepEqual(
            drift(l, { issues, prs: new Map(), diffs: new Map([["docs/1-a", ["design/ui/a.md"]]]) }, NOW),
            [],
        );
        const found = drift(l, { issues, prs: new Map(), diffs: new Map([["docs/1-a", ["layout/src/a.ts"]]]) }, NOW);
        assert.deepEqual(
            found.map((d) => [d.kind, d.detail]),
            [["over-cap", "5 issues, 5 points (source, read from the diff of docs/1-a)"]],
        );
    });

    it("start takes only the job's issues; the rest stay proposed under the group's id", () => {
        const l = fresh();
        make(
            l,
            1,
            [
                { n: 2, test: "T3" },
                { n: 3, test: "T3" },
            ],
            factsOf(),
            THREE,
        );
        const first = start(l, "g1", "fix/1-a", NOW, [1]);
        assert.deepEqual([first.id, first.state, first.members.map((m) => m.n)], ["g1-2", "started", [1]]);
        const rest = l.groups.find((g) => g.id === "g1");
        assert.deepEqual([rest.state, rest.lead, rest.members.map((m) => m.n)], ["proposed", 2, [2, 3]]);
        // the second part of the split job names the same group and takes #2 alone on its own branch
        const second = start(l, "g1", "fix/2-b", NOW, [2]);
        assert.deepEqual([second.branch, second.members.map((m) => m.n)], ["fix/2-b", [2]]);
        assert.equal(first.branch, "fix/1-a", "the first branch is never overwritten");
        assert.deepEqual([rest.state, rest.members.map((m) => m.n)], ["proposed", [3]], "#3 is still offered as a job");
        assert.equal(ledgerJobs(l, q([3, "high"]), NOW).jobs[0].issues[0], 3);
        assert.throws(() => start(l, "g1-2", "fix/9", NOW, [1]), /started on fix\/1-a/);
        assert.throws(() => start(l, "g1", "fix/3", NOW, [9]), /#9 is not in g1/);
    });

    it("a taken marker on one member of a proposed group starts that member alone", () => {
        const l = fresh();
        make(
            l,
            1,
            [
                { n: 2, test: "T3" },
                { n: 3, test: "T3" },
            ],
            factsOf(),
            THREE,
        );
        const issues = new Map([
            [1, issueFacts("OPEN", [], [])],
            [
                2,
                issueFacts(
                    "OPEN",
                    ["in-progress"],
                    [comment(4, "pipeline-round: taken by session s, branch fix/2-x, worktree w -- x")],
                ),
            ],
            [3, issueFacts("OPEN", [], [])],
        ]);
        for (const d of drift(l, { issues, prs: new Map() }, NOW)) applyFix(l, d, NOW);
        const started = l.groups.find((g) => g.state === "started");
        assert.deepEqual([started.branch, started.members.map((m) => m.n)], ["fix/2-x", [2]]);
        assert.deepEqual(
            l.groups.find((g) => g.id === "g1").members.map((m) => m.n),
            [1, 3],
        );
    });

    it("a join on one member of a proposed group absorbs that member alone into the ready branch's group", () => {
        const l = fresh();
        make(l, 1);
        start(l, "g1", "fix/1-a", NOW);
        ready(l, "g1", "s1", NOW);
        make(
            l,
            5,
            [
                { n: 6, test: "T3" },
                { n: 7, test: "T3" },
            ],
            factsOf(),
            THREE,
        );
        const join = comment(
            9,
            "pipeline-round: taken by session s, branch fix/1-a, worktree w, group #1 #6 -- joins ready fix/1-a",
        );
        const issues = new Map([
            [1, issueFacts("OPEN", ["in-progress"], [join])],
            [5, issueFacts("OPEN", [], [])],
            [6, issueFacts("OPEN", ["in-progress"], [join])],
            [7, issueFacts("OPEN", [], [])],
        ]);
        for (const d of drift(l, { issues, prs: new Map() }, NOW)) applyFix(l, d, NOW);
        assert.deepEqual(
            l.groups[0].members.map((m) => m.n),
            [1, 6],
        );
        const rest = l.groups.find((g) => g.id === "g5");
        assert.deepEqual([rest.state, rest.members.map((m) => m.n)], ["proposed", [5, 7]]);
    });

    it("expires follow-up waits on a red pull request idle 6 hours, but never on an owner-held one", () => {
        const l = fresh();
        const f = factsOf();
        make(l, 1);
        freeze(l, "g1", 900, NOW);
        route(l, { n: 2, to: "g1", test: "T3", now: NOW, facts: f });
        addWait(l, { n: 3, on: "g1", why: "staged on it", now: NOW });
        const red = {
            state: "OPEN",
            mergeable: "MERGEABLE",
            checks: "FAILURE",
            headAt: new Date(NOW - 7 * HOUR).toISOString(),
        };
        const expiries = (at) =>
            drift(l, { issues: new Map(), prs: new Map([[900, red]]) }, at).filter((d) => d.kind !== "unreadable");
        const found = expiries(NOW);
        assert.deepEqual(
            found.map((d) => [d.kind, d.issue]),
            [["wait-expired", 2]],
            "an X6 wait (a dependency) does not expire this way",
        );
        l.groups[0].held = "owner";
        assert.deepEqual(expiries(NOW), []);
        assert.match(expiries(NOW + 25 * HOUR)[0].detail, /owner-held/);
    });

    it("reports a group over the cap and an issue in two groups, with no fix", () => {
        const l = fresh();
        make(l, 1);
        l.groups.push({ ...structuredClone(l.groups[0]), id: "g1b" });
        l.groups[1].members.push(...[5, 6, 7, 8].map((n) => ({ n, test: "legacy", points: 2 })));
        const found = drift(l, { issues: new Map(), prs: new Map() }, NOW).filter((d) => d.kind !== "unreadable");
        assert.deepEqual(
            found.map((d) => [d.kind, Boolean(d.fix)]),
            [
                ["two-groups", false],
                ["over-cap", false],
            ],
        );
    });
});

const q = (...rows) =>
    rows.map(([number, priority]) => ({ number, priority, title: `t${number}`, createdAt: "2026-11-01T00:00:00Z" }));

describe("jobs", () => {
    it("offers proposed groups in queue order and leaves out issues in work, waiting, held or excluded", () => {
        const l = fresh();
        const f = factsOf();
        l.scannedAt = new Date(NOW).toISOString();
        make(l, 5, [{ n: 6, test: "T3" }]);
        make(l, 1);
        make(l, 2);
        start(l, "g2", "fix/2", NOW);
        make(l, 3);
        freeze(l, "g3", 900, NOW);
        route(l, { n: 4, to: "g3", test: "T3", now: NOW, facts: f });
        make(l, 7);
        l.groups.at(-1).held = "X3";
        make(l, 8);
        l.groups.at(-1).members.push({ n: 9, test: "X3-owner", points: 2 });
        const result = ledgerJobs(
            l,
            q(
                [1, "high"],
                [2, "high"],
                [3, "high"],
                [4, "high"],
                [6, "high"],
                [5, "medium"],
                [7, "low"],
                [8, "low"],
                [9, "low"],
                [10, "low"],
            ),
            NOW,
            { everyMemberReviewed: true },
        );
        assert.deepEqual(
            result.jobs.map((j) => [j.group, j.issues, Boolean(j.unscanned)]),
            [
                ["g1", [1], false],
                ["g5", [6, 5], false],
                ["g8", [8], false],
                [null, [10], true],
            ],
        );
        assert.deepEqual(result.rescan, [10]);
        assert.equal(result.stale, null);
        const lines = jobLines(result);
        // g5 and g8 share a.ts with g1: separate jobs, each waiting on the first (#11475)
        assert.match(
            lines[1],
            /^job #6 #5 high g5 tests 6:T3 5:lead -- T3 same block; files a\.ts; waits on #1 \(shares a\.ts\)$/,
        );
        assert.deepEqual(
            result.jobs.map((j) => j.after ?? null),
            [null, 1, 1, null],
        );
        assert.match(lines.at(-1), /^rescan: #10/);
    });

    it("starts the unscanned issues of one family as one job, up to four (#12077)", () => {
        const l = fresh();
        l.scannedAt = new Date(NOW).toISOString();
        make(l, 1);
        const fam = (rows) => rows.map((i) => ({ ...i, family: i.number >= 2 && i.number <= 7 ? "family:x" : null }));
        const result = ledgerJobs(
            l,
            fam(
                q(
                    [1, "high"],
                    [2, "medium"],
                    [3, "medium"],
                    [4, "medium"],
                    [5, "medium"],
                    [6, "medium"],
                    [7, "low"],
                    [8, "low"],
                ),
            ),
            NOW,
            { everyMemberReviewed: true },
        );
        assert.deepEqual(
            result.jobs.map((j) => [j.group, j.issues, Boolean(j.unscanned)]),
            [
                ["g1", [1], false],
                [null, [2, 3, 4, 5], true],
                [null, [6, 7], true],
                [null, [8], true],
            ],
        );
        assert.match(jobLines(result)[1], /^job #2 #3 #4 #5 medium unscanned -- in no group of the ledger$/);
    });

    it("keeps only the lead and its T1 folds together until every member is reviewed", () => {
        const l = fresh();
        make(
            l,
            1,
            [
                { n: 2, test: "T1-fold" },
                { n: 3, test: "T3" },
            ],
            factsOf(),
            THREE,
        );
        const result = ledgerJobs(l, q([1, "high"], [2, "high"], [3, "high"]), NOW, { everyMemberReviewed: false });
        assert.deepEqual(
            result.jobs.map((j) => j.issues),
            [[1, 2], [3]],
        );
        // every member reviewed (the default now): the whole group is one job
        assert.deepEqual(
            ledgerJobs(l, q([1, "high"], [2, "high"], [3, "high"]), NOW).jobs.map((j) => j.issues),
            [[1, 2, 3]],
        );
    });

    it("never offers or rescans an issue the last scan listed as blocked", () => {
        const l = fresh();
        importScan(
            l,
            { builtAt: new Date(NOW).toISOString(), jobs: [], blocked: [{ issue: 4, prs: [9], reason: "x" }] },
            NOW,
        );
        const r = ledgerJobs(l, q([4, "high"]), NOW);
        assert.deepEqual([r.jobs, r.rescan], [[], []]);
        assert.ok(!jobLines(r).some((line) => line.startsWith("rescan:")));
        importScan(l, { builtAt: new Date(NOW).toISOString(), jobs: [] }, NOW);
        assert.deepEqual(ledgerJobs(l, q([4, "high"]), NOW).rescan, [4], "each import replaces the blocked list");
    });

    it("never offers a scan-blocked issue routed into a group of its own (#11660)", () => {
        const l = fresh();
        const due = new Date(NOW + HOUR).toISOString();
        importScan(
            l,
            {
                builtAt: new Date(NOW).toISOString(),
                jobs: [],
                blocked: [{ issue: 4, prs: [], reason: "owner-only", due }],
            },
            NOW,
        );
        route(l, { n: 4, why: "routed by hand", now: NOW, facts: factsOf() });
        assert.deepEqual(ledgerJobs(l, q([4, "high"]), NOW).jobs, []);
        assert.deepEqual(
            ledgerJobs(l, q([4, "high"]), NOW + 2 * HOUR).jobs.map((j) => j.issues),
            [[4]],
            "past its due time it is offered again",
        );
    });

    it("holds a scan-blocked issue until its due time, even past 2 hours after the scan (#11660)", () => {
        const l = fresh();
        const due = new Date(NOW + 5 * HOUR).toISOString();
        importScan(
            l,
            { builtAt: new Date(NOW).toISOString(), jobs: [], blocked: [{ issue: 4, prs: [], reason: "waits", due }] },
            NOW,
        );
        const r = ledgerJobs(l, q([4, "high"]), NOW + 3 * HOUR);
        assert.deepEqual([r.jobs, r.rescan], [[], []]);
        assert.deepEqual(ledgerJobs(l, q([4, "high"]), NOW + 6 * HOUR).rescan, [4]);
    });

    it("never offers a routed issue with a live wait, and refuses a wait already past its due time (#11660)", () => {
        const l = fresh();
        l.scannedAt = new Date(NOW).toISOString();
        addWait(l, { n: 4, on: "scan-block", why: "owner", now: NOW, due: new Date(NOW + HOUR).toISOString() });
        route(l, { n: 4, why: "routed by hand", now: NOW, facts: factsOf() });
        assert.deepEqual(ledgerJobs(l, q([4, "high"]), NOW).jobs, []);
        assert.throws(
            () => addWait(l, { n: 5, on: "scan-block", why: "x", now: NOW, due: new Date(NOW - 1).toISOString() }),
            /already passed/,
        );
    });

    it("offers a blocked issue again past the block's due time, and names critical/high blocks with no end", () => {
        const l = fresh();
        const blocked = [
            { issue: 1, reason: "waits for a measurement", due: new Date(NOW - HOUR).toISOString() },
            { issue: 2, reason: "waits for a measurement" },
            { issue: 3, reason: "owner-only: visual-review/trusted" },
            { issue: 4, reason: "waits on armable #8465" },
            { issue: 5, reason: "stranded branch" },
            { issue: 6, reason: "waits for a recurrence" },
            { issue: 7, reason: "X6: depends on #3467's open #8465" },
            { issue: 8, reason: "collision: graphty/src/app.tsx with open #8801" },
            { issue: 9, reason: "the fix is owner-only" },
        ];
        importScan(l, { builtAt: new Date(NOW).toISOString(), jobs: [], blocked }, NOW);
        const urgent = [2, 3, 4, 6, 7, 8, 9].map((n) => [n, n === 2 ? "critical" : "high"]);
        const r = ledgerJobs(l, q([1, "high"], ...urgent, [5, "low"]), NOW);
        assert.deepEqual(r.rescan, [1]);
        assert.deepEqual(r.unjustified, [2, 6, 9], "a recurrence wait needs a due time; reasons match at their start");
        assert.ok(jobLines(r).some((line) => /^unjustified blocks: #2 #6 #9 /.test(line)));
    });

    it("names critical/high issues a live wait with no due time holds, in progress or not", () => {
        const l = fresh();
        addWait(l, { n: 1, on: "fix/1-x", why: "branch", now: NOW });
        addWait(l, { n: 2, on: "fix/2-x", why: "branch", now: NOW, due: new Date(NOW + HOUR).toISOString() });
        addWait(l, { n: 3, on: "fix/3-x", why: "branch", now: NOW });
        addWait(l, { n: 4, on: "fix/4-x", why: "branch", now: NOW });
        const r = ledgerJobs(l, q([3, "low"]), NOW, { urgent: new Set([1, 2, 4]) });
        assert.deepEqual(r.openEnded, [1, 4]);
        assert.ok(jobLines(r).some((line) => /^open-ended waits: #1 #4 /.test(line)));
        assert.deepEqual(ledgerJobs(l, q([1, "high"], [3, "low"]), NOW).openEnded, [1], "default: the queue's");
    });

    it("keeps a re-blocked issue's earlier due time while it is still ahead", () => {
        const l = fresh();
        const at = (h) => new Date(NOW + h * HOUR).toISOString();
        const scan = (due, now) =>
            importScan(
                l,
                { builtAt: new Date(now).toISOString(), jobs: [], blocked: [{ issue: 1, reason: "r", due }] },
                now,
            );
        scan(at(2), NOW);
        scan(at(3), NOW + HOUR);
        assert.equal(l.blocked[0].due, at(2));
        scan(at(5), NOW + 3 * HOUR);
        assert.equal(l.blocked[0].due, at(5), "a passed due time is not kept");
    });

    it("asks for a scan when the last one is over 2 hours old", () => {
        const l = fresh();
        l.scannedAt = new Date(NOW - 3 * HOUR).toISOString();
        make(l, 1);
        assert.match(ledgerJobs(l, q([1, "high"]), NOW).stale, /older than 2 hours/);
    });
});

describe("combine-plan", () => {
    const ready_ = (l, lead, members, branch, files, f = factsOf()) => {
        const g = createGroup(l, { lead, members, why: "x", files, now: NOW, facts: f });
        start(l, g.id, branch, NOW);
        ready(l, g.id, `sha${lead}`, NOW);
        return g;
    };
    const readyMarks = (l, extra = {}) => {
        const issues = new Map();
        let id = 1;
        for (const g of l.groups.filter((x) => x.state === "ready")) {
            for (const m of g.members) {
                const comments = [comment(id++, `pipeline-round: ready ${g.branch} sha${g.lead}`)];
                comments.push(...(extra[m.n] ?? []).map((body) => comment(id++, body)));
                issues.set(m.n, { state: "OPEN", labels: ["in-progress"], comments });
            }
        }
        return issues;
    };
    const factsFor = (l, diffs, extra, openPrs = new Map()) => ({
        issues: readyMarks(l, extra),
        openPrs,
        tips: new Map(l.groups.filter((g) => g.branch).map((g) => [g.branch, `sha${g.lead}`])),
        diffs: new Map(Object.entries(diffs)),
    });

    it("finds a family and refuses open, red-fix, running and moved branches", () => {
        const l = fresh();
        ready_(l, 1, [], "docs/1-a", ["design/ui/a.md"]);
        ready_(l, 2, [], "docs/2-b", ["design/ui/b.md"]);
        ready_(l, 3, [], "docs/3-c", ["design/ui/c.md"]);
        ready_(l, 4, [], "fix/4-d", ["design/ui/d.md"]);
        ready_(l, 5, [], "docs/5-e", ["design/ui/e.md"]);
        ready_(l, 6, [], "docs/6-f", ["design/ui/f.md"]);
        ready_(l, 7, [], "docs/7-g", ["design/other/g.md"]);
        const diffs = Object.fromEntries(l.groups.map((g) => [g.branch, g.files]));
        const extra = {
            4: ["pipeline-round: taken by session s, branch fix/4-d, worktree w -- This job fixes the red: x"],
            5: ["pipeline-round: taken by session s, branch docs/5-e, worktree w, group #5 #9 -- joins ready docs/5-e"],
        };
        const facts = factsFor(l, diffs, extra, new Map([["docs/3-c", 88]]));
        facts.tips.set("docs/6-f", "beef");
        const plan = combinePlan(l, facts, { guard: /^visual-review\// });
        assert.deepEqual(
            plan.families.map((f) => [f.class, f.branches, f.branch, f.links.map((x) => x.test)]),
            [["docs", ["docs/1-a", "docs/2-b"], "docs/1-batch", ["T6"]]],
        );
        assert.deepEqual(
            plan.refused.map((r) => [r.branch, r.reason.split(" (")[0]]),
            [
                ["docs/3-c", "open pull request #88"],
                ["fix/4-d", "a red-master fix"],
                ["docs/5-e", "running"],
                ["docs/6-f", "its tip is not its ready marker's commit"],
            ],
        );
        assert.match(
            combineLines(plan)[0],
            /^family docs #1 #2 -- branches docs\/1-a docs\/2-b; links .*T6 \(design\/ui\)/,
        );
    });

    it("keeps owner-guarded branches apart from the rest, links source only by origin or a judged test, within the cap", () => {
        const l = fresh();
        const low = factsOf(Object.fromEntries(Array.from({ length: 30 }, (_, k) => [k + 1, ["effort:low"]])));
        ready_(l, 1, [], "docs/1-a", ["visual-review/README.md"], low);
        ready_(l, 2, [], "docs/2-b", ["visual-review/notes.md"], low);
        ready_(l, 3, [], "docs/3-c", ["visual-review/x.md"], low);
        ready_(l, 10, [], "fix/10-a", ["layout/src/a.ts"], low);
        ready_(l, 12, [], "fix/12-b", ["layout/src/a.ts"], low);
        // fix/14-c carries enough issues to put a family of all three source branches one over the cap.
        const cExtra = Array.from({ length: MAX_ISSUES - 2 }, (_, k) => ({ n: k + 15, test: "T3" }));
        ready_(l, 14, cExtra, "fix/14-c", ["layout/src/a.ts"], low);
        ready_(l, 20, [], "fix/20-d", ["algorithms/src/z.ts"], low);
        const diffs = Object.fromEntries(l.groups.map((g) => [g.branch, g.files]));
        diffs["docs/3-c"] = ["visual-review/x.md", "tools/pr-open.sh"];
        const guard = /^(visual-review\/|tools\/pr-open\.sh$)/;
        diffs["docs/1-a"] = ["visual-review/README.md"];
        diffs["docs/2-b"] = ["graphty/README.md", "visual-review/notes.md"];
        const unguarded = { ...diffs, "docs/2-b": ["visual-review/notes.md"] };
        const all = combinePlan(l, factsFor(l, unguarded), { guard: null });
        assert.deepEqual(all.families[0].branches, ["docs/1-a", "docs/2-b"], "3-c is source (it changes a script)");
        const plan = combinePlan(l, factsFor(l, diffs), {
            guard,
            links: [
                { a: 10, b: 12, test: "T3" },
                { a: 12, b: 14, test: "T3" },
            ],
        });
        assert.deepEqual(
            plan.families.map((f) => [f.class, f.branches]),
            [
                ["docs", ["docs/1-a", "docs/2-b"]],
                ["source", ["fix/10-a", "fix/12-b"]],
            ],
            `all guarded docs combine; fix/14-c would put a source family over its cap of ${MAX_ISSUES} issues`,
        );
        assert.deepEqual(
            plan.judge.map((j) => [j.a, j.b]),
            [
                ["fix/10-a", "fix/14-c"],
                ["fix/12-b", "fix/14-c"],
            ],
        );
        const same = { ...diffs, "docs/1-a": ["design/ui/secret.md"], "docs/2-b": ["design/ui/b.md"] };
        const apart = combinePlan(l, factsFor(l, same), { guard: /secret\.md$/ });
        assert.ok(
            !apart.families.some((f) => f.branches.includes("docs/1-a")),
            "an unguarded branch never joins a guarded one",
        );
        assert.deepEqual(combinePlan(l, factsFor(l, same), { guard: /^none$/ }).families[0].branches, [
            "docs/1-a",
            "docs/2-b",
        ]);
    });

    it("refuses owner-only members, matches a red fix's branch exactly, and never names a family after a member", () => {
        const l = fresh();
        ready_(l, 1, [], "docs/1-batch", ["design/ui/a.md"]);
        ready_(l, 4, [], "docs/4-d", ["design/ui/d.md"]);
        ready_(l, 5, [], "docs/5-e", ["design/ui/e.md"]);
        ready_(l, 6, [], "docs/6-f", ["design/ui/f.md"]);
        const diffs = Object.fromEntries(l.groups.map((g) => [g.branch, g.files]));
        const facts = factsFor(l, diffs, {});
        const redFix = "pipeline-round: taken by session s, branch docs/4-d2, worktree w -- fixes the red: x";
        facts.issues.get(4).comments.unshift(comment(0, redFix));
        facts.issues.get(5).labels.push("needs-decision");
        const plan = combinePlan(l, facts, {});
        assert.deepEqual(
            plan.refused.map((r) => [r.branch, r.reason]),
            [["docs/5-e", "#5: X3 owner-only (label needs-decision)"]],
        );
        assert.deepEqual(
            plan.families.map((f) => [f.branches, f.branch]),
            [[["docs/1-batch", "docs/4-d", "docs/6-f"], "docs/1-batch-2"]],
        );
    });

    it("links branches cut from one ledger group without a judged test", () => {
        const l = fresh();
        make(l, 1, [{ n: 2, test: "T3" }]);
        start(l, "g1", "fix/1-a", NOW, [1]);
        start(l, "g1", "fix/2-b", NOW, [2]);
        for (const g of l.groups) ready(l, g.id, `sha${g.lead}`, NOW);
        const plan = combinePlan(l, factsFor(l, { "fix/1-a": ["x/src/a.ts"], "fix/2-b": ["y/src/b.ts"] }), {});
        assert.deepEqual(
            plan.families[0].links.map((x) => x.test),
            ["same group"],
        );
    });

    it("runs from the command line with GitHub and git answers", () => {
        const dir = tempDir();
        const ledgerPath = join(dir, "groups.json");
        mutate(ledgerPath, (l) => {
            ready_(l, 1, [], "docs/1-a", ["design/ui/a.md"]);
            ready_(l, 2, [], "docs/2-b", ["design/ui/b.md"]);
        });
        const run = (query) => {
            const repository = {};
            for (const [, n] of query.matchAll(/i(\d+): /g)) {
                const body = `pipeline-round: ready docs/${n}-${n === "1" ? "a" : "b"} sha${n}`;
                repository[`i${n}`] = {
                    number: Number(n),
                    state: "OPEN",
                    labels: { nodes: [] },
                    comments: { nodes: [comment(Number(n), body)] },
                };
            }
            for (const [, k] of query.matchAll(/b(\d+): ref/g))
                repository[`b${k}`] = { associatedPullRequests: { nodes: [] } };
            return { repository };
        };
        const git = { tip: (b) => `sha${/\/(\d+)-/.exec(b)[1]}`, diff: (b) => [`design/ui/${b.at(-1)}.md`] };
        const out = main(["combine-plan"], { ledgerPath, run, git, guard: () => /^visual-review\//, now: NOW }).out;
        assert.match(out, /^family docs #1 #2 -- branches docs\/1-a docs\/2-b/m);
        assert.match(out, /1 families, 2 branches$/);
        assert.match(
            main(["combine-plan", "--link", "1:2:same"], { ledgerPath, run, git, now: NOW }).out,
            /test must be/,
        );
    });
});

describe("metrics", () => {
    it("splits grouped and single pull requests and applies guardrails only past 20 grouped", () => {
        const l = fresh();
        make(l, 1, [{ n: 2, test: "T3" }]);
        freeze(l, "g1", 10, NOW);
        const pr = (number, closes, mergedHours, lateCommit = false) => ({
            number,
            closes,
            createdAt: new Date(NOW - 10 * HOUR).toISOString(),
            mergedAt: mergedHours === null ? null : new Date(NOW - 10 * HOUR + mergedHours * HOUR).toISOString(),
            lastCommitAt: new Date(NOW - (lateCommit ? 5 : 11) * HOUR).toISOString(),
        });
        const m = metrics(l, [pr(10, 1, 2), pr(11, 2, 6, true), pr(12, 1, 1), pr(13, 0, null)], NOW, 0, {});
        assert.equal(m.grouped.n, 2);
        assert.equal(m.grouped.commitAfterOpenShare, 0.5);
        assert.equal(m.single.closedUnmergedRate, 0.5);
        assert.equal(m.issuesPerMergedPr, 1.33);
        assert.equal(m.multiFixShare, 0.333);
        assert.equal(m.mergedPrs, 3);
        assert.deepEqual(m.breaches, []);
        // No merges in the window: no ratio, and a count of 0 so the dashboard can say too few (#12049)
        const empty = metrics(l, [pr(13, 0, null)], NOW, 0, {});
        assert.deepEqual([empty.mergedPrs, empty.issuesPerMergedPr, empty.multiFixShare], [0, null, null]);
        const many = Array.from({ length: 20 }, (_, k) => pr(100 + k, 2, 8));
        assert.ok(metrics(l, many, NOW, 0, {}).breaches.includes("75th percentile hours to merge, grouped, source"));
        // grouped before the rubric went live: neither grouped nor single
        const early = metrics(l, many, NOW);
        assert.deepEqual([early.grouped.n, early.single.n, early.breaches], [0, 0, []]);
        // a grouped pull request counts under its group's class; one outside the ledger counts as source
        const d = createGroup(l, {
            lead: 30,
            members: [{ n: 31, test: "T6" }],
            why: "x",
            files: ["a/b.md"],
            now: NOW,
            facts: factsOf(),
        });
        freeze(l, d.id, 200, NOW);
        const byClass = metrics(l, [pr(200, 2, 1), pr(201, 2, 1)], NOW, 0, {}).byClass;
        assert.deepEqual([byClass.docs.n, byClass.tests.n, byClass.source.n], [1, 0, 1]);
    });

    it("judges a class only on pull requests opened since its cap last changed", () => {
        const pr = (number, openedHoursAgo) => ({
            number,
            closes: 2,
            createdAt: new Date(NOW - openedHoursAgo * HOUR).toISOString(),
            mergedAt: new Date(NOW - openedHoursAgo * HOUR + 8 * HOUR).toISOString(),
            lastCommitAt: null,
        });
        const old = Array.from({ length: 20 }, (_, k) => pr(100 + k, 48));
        const capSince = { source: new Date(NOW - 24 * HOUR).toISOString() };
        const m = metrics(fresh(), [...old, pr(200, 12)], NOW, 0, capSince);
        assert.deepEqual([m.grouped.n, m.byClass.source.n, m.breaches], [21, 1, []]);
        assert.ok(
            metrics(fresh(), old, NOW, 0, {}).breaches.includes("75th percentile hours to merge, grouped, source"),
        );
    });

    it("counts only the waits grouping makes against the waits guardrail", () => {
        const l = fresh();
        const since = new Date(NOW - 30 * HOUR).toISOString();
        const waitOf = (issue, test) => ({ issue, on: "g9", test, since, why: "x", ended: null, expired: null });
        l.waits.push(waitOf(1, "X6"), waitOf(2, "X6"), waitOf(3, "X9 abc"));
        let m = metrics(l, [], NOW, 0, {});
        assert.deepEqual([m.ledger.waitsOver24h, m.ledger.dependencyWaitsOver24h, m.breaches], [0, 2, []]);
        l.waits.push(waitOf(4, "T3"));
        m = metrics(l, [], NOW, 0, {});
        assert.deepEqual([m.ledger.waitsOver24h, m.breaches], [1, ["grouping waits over 24 hours"]]);
    });
});

describe("folds only", () => {
    it("splits a class's jobs into a lead and its T1 folds until the breach issue closes", () => {
        const l = fresh();
        const members = [
            { n: 2, test: "T1-fold" },
            { n: 3, test: "T3" },
        ];
        make(l, 1, members, factsOf(), THREE);
        const queue = q([1, "high"], [2, "high"], [3, "high"]);
        assert.match(foldsOnly(l, "tests", 50), /tests groups only by T1 folds until #50 closes/);
        const r = ledgerJobs(l, queue, NOW);
        assert.deepEqual(
            r.jobs.map((j) => j.issues),
            [[1, 2], [3]],
        );
        assert.match(r.jobs[0].why, /tests groups only by T1 folds until #50 closes/);
        assert.match(summary(l), /; tests T1 folds only \(#50\)$/);
        // another class's folds-only period leaves this group whole
        foldsOnly(l, "tests", null);
        foldsOnly(l, "source", 50);
        assert.deepEqual(
            ledgerJobs(l, queue, NOW).jobs.map((j) => j.issues),
            [[1, 2, 3]],
        );
        assert.throws(() => foldsOnly(l, "code", 1), /class must be one of/);
        // check --fix ends it once the issue closes
        const issues = new Map([1, 2, 3, 50].map((n) => [n, { state: "OPEN", labels: [], comments: [] }]));
        assert.deepEqual(drift(l, { issues, prs: new Map() }, NOW), []);
        issues.set(50, { state: "CLOSED", labels: [], comments: [] });
        const found = drift(l, { issues, prs: new Map() }, NOW);
        assert.deepEqual(
            found.map((d) => d.kind),
            ["folds-only-closed"],
        );
        assert.equal(applyFix(l, found[0], NOW), "source groups normally again");
        assert.deepEqual(l.foldsOnly, {});
    });

    it("is set and ended from the command line", () => {
        const ledgerPath = join(tempDir(), "groups.json");
        const deps = { ledgerPath, now: NOW };
        assert.equal(main(["folds-only", "source"], deps).code, 2);
        assert.equal(
            main(["folds-only", "source", "--issue", "10795"], deps).out,
            "source groups only by T1 folds until #10795 closes",
        );
        assert.deepEqual(readLedger(ledgerPath).foldsOnly, { source: 10795 });
        assert.equal(main(["folds-only", "source", "--end"], deps).out, "source groups normally again");
        assert.deepEqual(readLedger(ledgerPath).foldsOnly, {});
    });
});

describe("fetchClosedPrs", () => {
    it("drops a pull request closed before the 7-day window that the day-wide search still returns (#12049)", () => {
        const node = (number, closedAt) => ({ number, createdAt: closedAt, mergedAt: closedAt, closedAt });
        const queries = [];
        const run = (q) => {
            queries.push(q);
            const nodes = [
                node(1, new Date(NOW - 7 * 24 * HOUR - HOUR).toISOString()),
                node(2, new Date(NOW - HOUR).toISOString()),
            ];
            return { search: { pageInfo: { hasNextPage: false }, nodes } };
        };
        assert.deepEqual(
            fetchClosedPrs(NOW, run).map((p) => p.number),
            [2],
        );
        assert.match(queries[0], /closed:>=2026-11-09/);
    });
});

describe("prRecord", () => {
    const commit = (committedDate, message, parents = 1) => ({
        commit: { committedDate, message, parents: { totalCount: parents } },
    });
    it("counts closing links and Fixes lines, and skips merges of master", () => {
        const r = prRecord({
            number: 7,
            createdAt: "2026-11-16T22:00:00Z",
            closingIssuesReferences: { nodes: [{ number: 1 }] },
            commits: {
                nodes: [
                    commit("2026-11-16T21:50:00Z", "fix(tools): a\n\nFixes #1\nFixes #2"),
                    commit("2026-11-16T21:55:00Z", "fix: b\n\nCloses #3, refs #4"),
                    commit(
                        "2026-11-16T23:00:00Z",
                        "Merge remote-tracking branch 'origin/master' into fix/7-x\n\nFixes #9",
                        2,
                    ),
                ],
            },
        });
        assert.equal(r.closes, 3);
        assert.equal(r.lastCommitAt, "2026-11-16T21:55:00Z");
        const fold = prRecord({
            number: 8,
            commits: { nodes: [commit("2026-11-17T00:00:00Z", "Merge branch 'fix/9-y'", 2)] },
        });
        assert.equal(fold.lastCommitAt, "2026-11-17T00:00:00Z");
    });
});

describe("the command line", () => {
    const issueRunner = (labels = {}) => {
        const calls = [];
        const run = (query) => {
            calls.push(query);
            const repository = {};
            for (const [, alias, n] of query.matchAll(/(i|p)(\d+): /g)) {
                if (alias === "i")
                    repository[`i${n}`] = {
                        number: Number(n),
                        state: "OPEN",
                        labels: { nodes: (labels[n] ?? ["effort:low"]).map((name) => ({ name })) },
                        comments: { nodes: [] },
                    };
                else repository[`p${n}`] = { number: Number(n), state: "MERGED", commits: { nodes: [] } };
            }
            return { repository };
        };
        return { run, calls };
    };

    it("creates, routes, shows and closes through the ledger file", () => {
        const dir = tempDir();
        const ledgerPath = join(dir, "groups.json");
        const { run } = issueRunner({ 3: ["hold"] });
        const deps = { ledgerPath, run, now: NOW };
        assert.equal(
            main(["create", "1", "2:T3", "--why", "T3 same block", "--files", "a.test.ts"], deps).out,
            "created g1: #1 #2",
        );
        assert.equal(main(["route", "4", "--to", "g1", "--test", "T5"], deps).out, "#4 added to g1 (T5)");
        assert.deepEqual(main(["route", "3"], deps), {
            code: 1,
            out: "refused: #3: X3 owner-only (label hold); not routed",
        });
        assert.equal(main(["start", "g1", "fix/1-x"], deps).code, 2, "start needs the job's issues");
        assert.equal(main(["start", "g1", "fix/1-x", "1", "2", "4"], deps).out, "g1 started on fix/1-x: #1 #2 #4");
        assert.equal(main(["freeze", "g1", "77"], deps).out, "g1 frozen on #77");
        assert.match(main(["show", "4"], deps).out, /"id": "g1"/);
        assert.match(main(["show"], deps).out, /^groups: 0 started, 0 ready, 0 waiting, 1 frozen/);
        assert.equal(main(["close", "g1"], deps).code, 2);
        assert.match(main(["check", "--fix"], deps).out, /fixed g1 closed/);
        assert.equal(readLedger(ledgerPath).groups[0].state, "closed");
        assert.equal(main(["nonsense"], deps).code, 2);

        // #11538: a wait on a pull request that already merged held nothing: the next check ended it, and jobs
        // offered the issue as unscanned right after `wait` said it waits
        assert.deepEqual(main(["wait", "5", "--on", "#8667", "--why", "same file"], deps), {
            code: 1,
            out: "refused: #8667 already merged: nothing to wait on; rescan #5 instead",
        });
        assert.equal(readLedger(ledgerPath).waits.length, 0);
        const openRun = (query) => {
            const data = run(query);
            for (const v of Object.values(data.repository)) if (v.commits) v.state = "OPEN";
            return data;
        };
        assert.match(
            main(["wait", "5", "--on", "#8667", "--why", "same file"], { ...deps, run: openRun }).out,
            /waits on #8667/,
        );
        const fixed = main(["check", "--fix"], deps).out;
        assert.match(fixed, /fixed wait of #5 on #8667 ended/);
        assert.match(readLedger(ledgerPath).waits.at(-1).ended, /#8667 merged$/);
        assert.equal(main(["nonsense"], deps).code, 2);
        assert.equal(main(["--bogus"], deps).code, 2);
    });

    it("keeps a dated wait target as a label only its due time ends, and never reads its year as an issue (#12041)", () => {
        const ledgerPath = join(tempDir(), "groups.json");
        const { run, calls } = issueRunner();
        const deps = { ledgerPath, run, now: NOW };
        const due = new Date(NOW + HOUR).toISOString();
        const said = main(["wait", "11367", "--on", "fullrun/2026-12-13T12", "--due", due, "--why", "x"], deps).out;
        assert.match(said, /fullrun\/2026-12-13T12 is no #<n>, branch or group, so only its due time or wait --end/);
        assert.doesNotMatch(main(["wait", "7", "--on", "fix/8609-x", "--why", "y"], deps).out, /is no #<n>/);
        assert.equal(main(["check", "--fix"], deps).code, 0);
        assert.ok(!calls.some((q) => /i2026:/.test(q)), "the date's year is never asked for as an issue");
        assert.ok(
            calls.some((q) => /i8609:/.test(q)),
            "a fix/<n>-topic branch's issue still is",
        );
        assert.equal(waitPrRef(emptyLedger(), { on: "fullrun/2026-12-13T12", test: "X6" }), null);
    });

    it("check --fix reports a target GitHub cannot resolve on one line and goes on (#12041)", () => {
        const ledgerPath = join(tempDir(), "groups.json");
        const { run } = issueRunner();
        const deps = { ledgerPath, run, now: NOW };
        main(["wait", "5", "--on", "fix/404-gone", "--why", "x"], deps);
        main(["wait", "6", "--on", "#8667", "--why", "y"], { ...deps, run: () => ({ repository: {} }) });
        const partial = (query) => {
            const data = run(query);
            delete data.repository.i404;
            throw Object.assign(new Error("gh api graphql: Could not resolve to an Issue with the number of 404."), {
                data,
                errors: [{ message: "Could not resolve to an Issue with the number of 404." }],
            });
        };
        const r = main(["check", "--fix"], { ...deps, run: partial });
        assert.match(r.out, /^skipped an unreadable target: Could not resolve to an Issue with the number of 404\.$/m);
        assert.match(r.out, /fixed wait of #6 on #8667 ended/, "the rest of the round still runs");
        const hard = () => {
            throw new Error("gh api graphql: HTTP 502");
        };
        assert.throws(
            () => main(["check", "--fix"], { ...deps, run: hard }),
            /HTTP 502/,
            "no answer at all still fails",
        );
    });

    it("seeds once, refusing to overwrite without --force, and refuses a bad seed", () => {
        const dir = tempDir();
        const ledgerPath = join(dir, "groups.json");
        const seed = join(dir, "seed.json");
        const l = fresh();
        make(l, 1);
        l.groups[0].followUp = "g2";
        make(l, 2);
        writeFileSync(seed, JSON.stringify({ builtAt: "2026-11-16T19:00:00Z", groups: l.groups, waits: [] }));
        assert.match(main(["seed", seed], { ledgerPath, now: NOW }).out, /^seeded 2 groups/);
        assert.equal(readLedger(ledgerPath).groups[1].after, "g1", "a follow-up group learns its base");
        assert.equal(main(["seed", seed], { ledgerPath, now: NOW }).code, 1);
        assert.equal(main(["seed", seed, "--force"], { ledgerPath, now: NOW }).code, 0);
        writeFileSync(seed, JSON.stringify({ groups: [...l.groups, { ...l.groups[0], id: "dup" }] }));
        assert.match(main(["seed", seed, "--force"], { ledgerPath, now: NOW }).out, /#1 is in g1 and dup/);
    });

    it("falls back to issue-queue.mjs jobs while the ledger is empty", () => {
        const ledgerPath = join(tempDir(), "groups.json");
        const seen = [];
        const fallback = (args) => {
            seen.push(args);
            return { code: 3, out: "stale: rebuild the free queue" };
        };
        assert.deepEqual(main(["jobs", "--json"], { ledgerPath, fallback }), {
            code: 3,
            out: "stale: rebuild the free queue",
        });
        assert.deepEqual(seen, [["--json"]]);
    });

    it("imports a scan and offers its groups as jobs", () => {
        const dir = tempDir();
        const ledgerPath = join(dir, "groups.json");
        const scan = join(dir, "free-queue.json");
        writeFileSync(
            scan,
            JSON.stringify({
                builtAt: new Date(NOW).toISOString(),
                jobs: [
                    {
                        issues: [2, 1],
                        why: "T5",
                        files: ["d.md"],
                        members: [{ n: 1, test: "T5", why: "#1 rewrites the same section of d.md" }],
                    },
                ],
            }),
        );
        assert.match(main(["import-scan", scan], { ledgerPath, now: NOW }).out, /imported 1 proposed groups, 2 issues/);
        const out = main(["jobs"], { ledgerPath, now: NOW, fetchQueue: () => q([1, "high"], [2, "high"]) }).out;
        assert.match(out, /^job #1 #2 high g2 tests 1:T5 2:lead -- T5; files d\.md$/m);
    });

    it("appends a metrics record", () => {
        const dir = tempDir();
        const ledgerPath = join(dir, "groups.json");
        const run = () => ({
            search: {
                pageInfo: { hasNextPage: false },
                nodes: [
                    {
                        number: 5,
                        state: "MERGED",
                        createdAt: "2026-11-16T21:30:00Z",
                        mergedAt: "2026-11-16T22:00:00Z",
                        closedAt: "2026-11-16T22:00:00Z",
                        closingIssuesReferences: { nodes: [{ number: 1 }, { number: 2 }] },
                        commits: { nodes: [] },
                    },
                ],
            },
        });
        assert.match(main(["metrics", "--append"], { ledgerPath, run, now: NOW }).out, /issues per merged PR 2/);
        const lines = readFileSync(join(dir, "grouping-metrics.jsonl"), "utf8").trim().split("\n");
        assert.equal(JSON.parse(lines[0]).grouped.n, 1);
    });

    it("archives to groups-archive.jsonl", () => {
        const dir = tempDir();
        const ledgerPath = join(dir, "groups.json");
        mutate(ledgerPath, (l) => {
            make(l, 1);
            close(l, "g1", true, NOW - 8 * 24 * HOUR);
        });
        assert.equal(main(["archive"], { ledgerPath, now: NOW }).out, "archived 1 groups");
        assert.ok(existsSync(join(dir, "groups-archive.jsonl")));
        assert.equal(readLedger(ledgerPath).groups.length, 0);
    });
});

describe("the ledger file", () => {
    it("loses no write when many processes change it at once", async () => {
        const ledgerPath = join(tempDir(), "groups.json");
        const writers = 12;
        const script = (k) => `
            import { mutate } from ${JSON.stringify(TOOL)};
            mutate(${JSON.stringify(ledgerPath)}, (l) => { l.groups.push({ id: "w${k}", state: "proposed", members: [{ n: ${k + 1}, test: "lead" }], history: [] }); });
        `;
        const exits = await Promise.all(
            Array.from(
                { length: writers },
                (_, k) =>
                    new Promise((resolve) => {
                        const child = spawn(process.execPath, ["--input-type=module", "-e", script(k)], {
                            stdio: "inherit",
                        });
                        child.on("exit", resolve);
                    }),
            ),
        );
        assert.deepEqual(exits, Array(writers).fill(0));
        const ids = readLedger(ledgerPath)
            .groups.map((g) => g.id)
            .sort();
        assert.equal(ids.length, writers);
        assert.ok(!existsSync(`${ledgerPath}.lock`));
    });

    it("breaks a lock left by a dead process and treats an unparsable file as an error, never as empty", () => {
        const ledgerPath = join(tempDir(), "groups.json");
        writeFileSync(`${ledgerPath}.lock`, "999999999");
        mutate(ledgerPath, (l) => l.groups.push({ id: "x", state: "proposed", members: [], history: [] }));
        assert.equal(readLedger(ledgerPath).groups.length, 1);
        writeFileSync(ledgerPath, "{ not json");
        assert.throws(() => readLedger(ledgerPath), SyntaxError);
        assert.deepEqual(readLedger(join(tempDir(), "missing.json")), emptyLedger());
    });

    it("keeps the old ledger when a change throws", () => {
        const ledgerPath = join(tempDir(), "groups.json");
        mutate(ledgerPath, (l) => make(l, 1));
        assert.throws(() =>
            mutate(ledgerPath, (l) => {
                l.groups = [];
                throw new Error("boom");
            }),
        );
        assert.equal(readLedger(ledgerPath).groups.length, 1);
        assert.ok(!existsSync(`${ledgerPath}.lock`));
    });
});

describe("idle", () => {
    const base = {
        running: 0,
        stuck: [],
        sinks: {},
        slots: { count: 4, held: 1, waitedMs: 0 },
        load: 6,
        cores: 32,
        startable: 10,
    };

    it("is idle with startable jobs, free slots, no long wait and load under the cores", () => {
        const v = idleVerdict(base);
        assert.equal(v.idle, true);
        assert.equal(
            v.line,
            "idle: running 0, stuck 0, slots free 3 of 4, load 6/32, startable 10 (critical/high 0) -- start jobs",
        );
    });

    it("says so when only medium or low jobs are startable while critical or high issues are held", () => {
        const v = idleVerdict({ ...base, critHigh: 0, critHighHeld: 7 });
        assert.equal(v.idle, true);
        assert.match(v.line, /startable 10 \(critical\/high 0, 7 held\) -- start jobs; no critical\/high job/);
        assert.equal(idleVerdict({ ...base, critHigh: 2, critHighHeld: 7 }).reason, "start jobs");
    });

    it("reserves no slot for running jobs: startable 1, running 5 and 4 free is idle", () => {
        const v = idleVerdict({ ...base, running: 5, startable: 1, slots: { count: 4, held: 0, waitedMs: 0 } });
        assert.equal(v.idle, true);
        assert.equal(v.reason, "start jobs");
    });

    it("is not idle when nothing is startable and no sink holds work, the slots are full, a run waits or the load is high", () => {
        const cases = [
            [{ startable: 0 }, "nothing startable"],
            [{ slots: { count: 4, held: 4, waitedMs: 0 } }, "no free test slot"],
            [{ slots: { count: 4, held: 1, waitedMs: 11 * 60_000 } }, "a run has waited 11 min for a slot"],
            [{ load: 32 }, "load is at or over the cores"],
        ];
        for (const [change, reason] of cases) {
            const v = idleVerdict({ ...base, critHigh: 0, critHighHeld: 7, ...change });
            assert.equal(v.idle, false, reason);
            assert.equal(v.reason, reason);
        }
        assert.equal(idleVerdict({ ...base, slots: { count: 0, held: 0, waitedMs: 0 } }).free, null);
    });

    it("is starved when nothing is startable, slots are free and a sink this session can clear holds work", () => {
        const v = idleVerdict({ ...base, startable: 0, stuck: [{ n: 6673, hours: 45 }] });
        assert.equal(v.idle, true);
        assert.match(v.reason, /^starved: stuck 1 \(#6673 45h\)$/);
        const sinks = { unopened: 2, stateAgeMs: 3 * HOUR, toolsBehind: "tools/issue-groups.mjs", workspace: "x" };
        const all = idleVerdict({ ...base, startable: 0, sinks, info: "main checkout behind 3, ahead 0" });
        assert.match(
            all.reason,
            /unopened 2 .*claims state 3 h old.*master changed tools\/issue-groups\.mjs.*main checkout x/,
        );
        assert.match(all.line, /; main checkout behind 3, ahead 0$/);
        const full = idleVerdict({
            ...base,
            startable: 0,
            stuck: [{ n: 1, hours: 2 }],
            slots: { count: 4, held: 4, waitedMs: 0 },
        });
        assert.equal(full.idle, false, "no free slot: nothing to do yet");
        assert.equal(
            idleVerdict({ ...base, startable: 0, sinks: { stateAgeMs: HOUR } }).idle,
            false,
            "state 1 h old is fine",
        );
    });

    it("is not idle while CI's runners are backed up, read from a fresh runners page (#11457)", () => {
        // 2026-12-04 06:40 UTC: runner wait 89.5 min, about 1,200 jobs queued, 3 slots free: idle said "start jobs"
        const page = (wait, sat, at = NOW) => ({
            generated: new Date(at).toISOString(),
            members: [
                { id: "ci.runner_wait", state: wait, value: { n: 89.51, unit: "min" } },
                { id: "ci.saturated", state: sat, value: { n: 0, unit: "min" } },
            ],
        });
        assert.deepEqual(runnersHold(page("bad", "ok"), NOW), {
            hold: "CI runners backed up (runner wait 90 min)",
            info: null,
        });
        assert.equal(runnersHold(page("warn", "bad"), NOW).hold, "CI runners backed up (saturated bad)");
        assert.deepEqual(runnersHold(page("ok", "ok"), NOW), { hold: null, info: null });
        assert.deepEqual(runnersHold(page("bad", "bad", NOW - HOUR), NOW), {
            hold: null,
            info: "CI runners page 60 min old",
        });
        assert.deepEqual(runnersHold(null, NOW), { hold: null, info: "CI runners unknown" });
        const v = idleVerdict({ ...base, runners: "CI runners backed up (runner wait 90 min)" });
        assert.equal(v.idle, false);
        assert.match(v.line, / -- CI runners backed up \(runner wait 90 min\)$/);

        const deps = {
            ledgerPath: join(tempDir(), "groups.json"),
            now: NOW,
            fetchOpen: () => [
                {
                    ...q([1, "high"])[0],
                    labels: { nodes: [{ name: "priority:high" }] },
                    author: { __typename: "User", login: "graphty-agent" },
                    body: "",
                },
            ],
            session: () => null,
            sweep: () => ({ line: "claims: x", claims: [] }),
            sinks: () => ({}),
            machine: () => ({ slots: { count: 4, held: 1, waitedMs: 0 }, load: 1, cores: 32 }),
            fetchRunners: () => page("bad", "ok"),
        };
        const r = main(["idle"], deps);
        assert.equal(r.code, 0);
        assert.match(r.out, /startable 1 .* -- CI runners backed up \(runner wait 90 min\)$/);
        assert.equal(main(["idle"], { ...deps, fetchRunners: () => page("ok", "ok") }).code, 1);
        const unread = main(["idle"], { ...deps, fetchRunners: () => null });
        assert.equal(unread.code, 1, "an unread page holds nothing back");
        assert.match(unread.out, /-- start jobs; CI runners unknown$/);
    });

    it("counts only the session's live claims, one job per branch, and its dead ones with commits as stuck", () => {
        const claims = [
            { n: 1, kind: "taken", session: "s1", branch: "fix/1-a", live: true, action: null },
            { n: 2, kind: "taken", session: "s1", branch: "fix/1-a", live: true, action: null },
            { n: 3, kind: "restarted", session: "s1", branch: "fix/3-b", live: true, action: null },
            { n: 4, kind: "taken", session: "s2", branch: "fix/4-c", live: true, action: null },
            { n: 5, kind: "ready", session: "s1", branch: "fix/5-d", live: true, action: null },
            {
                n: 6673,
                kind: "taken",
                session: "s1",
                branch: "fix/6673",
                live: false,
                action: "stranded",
                at: NOW - 45 * HOUR,
            },
            { n: 7, kind: "taken", session: "s1", branch: "fix/7", live: false, action: "release", at: NOW - 2 * HOUR },
        ];
        assert.deepEqual(runningJobs(claims, "s1", NOW), {
            jobs: 2,
            issues: [1, 2, 3],
            stuck: [{ n: 6673, hours: 45 }],
        });
        assert.deepEqual(runningJobs(claims, null, NOW), { jobs: 0, issues: [], stuck: [] });
    });

    it("reads the open issues once and the claims of the sweep, exits 1 when idle and caches the verdict", () => {
        const dir = tempDir();
        const ledgerPath = join(dir, "groups.json");
        const issue = (number, labels) => ({
            ...q([number, "high"])[0],
            labels: { nodes: labels.map((name) => ({ name })) },
        });
        const author = { __typename: "User", login: "graphty-agent" };
        const open = [issue(1, ["priority:high"]), issue(2, ["in-progress"])].map((i) => ({ ...i, author, body: "" }));
        const sweeps = [];
        const deps = {
            ledgerPath,
            now: NOW,
            fetchOpen: () => open,
            session: () => "s1",
            sweep: (force) => {
                sweeps.push(force);
                return {
                    line: "claims: x",
                    claims: [{ n: 2, kind: "taken", session: "s1", branch: "fix/2-a", live: true }],
                };
            },
            sinks: () => ({}),
            machine: () => ({ slots: { count: 4, held: 0, waitedMs: 0 }, load: 1, cores: 32 }),
        };
        const r = main(["idle"], deps);
        assert.equal(r.code, 1);
        assert.equal(
            r.out,
            "idle: running 1, stuck 0, slots free 4 of 4, load 1/32, startable 1 (critical/high 1) -- start jobs",
        );
        assert.deepEqual(sweeps, [false]);
        const cached = JSON.parse(readFileSync(join(dir, "idle.json"), "utf8"));
        assert.equal(cached.at, NOW);
        assert.equal(cached.idle, true);
        const quiet = main(["idle", "--json"], { ...deps, fetchOpen: () => open.slice(1) });
        assert.equal(quiet.code, 0);
        assert.equal(JSON.parse(quiet.out).reason, "nothing startable");
    });
});

describe("pipeline jobs", () => {
    // a trusted `fix attempt` marker on a branch, as markersOf stores it
    const attempt = (branch, at) => ({
        kind: "fix attempt",
        at,
        text: `pipeline-round: fix attempt ${branch} abc1234 -- x`,
    });
    const pr = (number, extra = {}) => ({
        number,
        branch: `fix/${number}-x`,
        author: "graphty-agent",
        draft: false,
        labels: [],
        mergeable: "MERGEABLE",
        checks: "FAILURE",
        headAt: new Date(NOW - 7 * HOUR).toISOString(),
        issues: [number - 1000],
        priority: "medium",
        markers: [],
        ...extra,
    });
    const withPrs = (prs) => {
        const l = fresh();
        l.scannedAt = new Date(NOW).toISOString();
        l.openPrs = { at: new Date(NOW).toISOString(), prs };
        return l;
    };

    it("offers every red or conflicting agent pull request and idle counts them, however busy the slots (#9136)", () => {
        // 2026-11-19: 36 red or conflicting agent pull requests, every test slot held by running jobs; the list was
        // capped at half the free slots, so jobs offered none and idle read "startable" from the issue jobs alone
        const prs = Array.from({ length: 36 }, (_, k) =>
            pr(9100 + k, k % 3 ? { mergeable: "CONFLICTING", checks: "SUCCESS" } : {}),
        );
        prs.push(pr(9200, { author: "apowers313" }), pr(9201, { branch: "revert/9201" }));
        prs.push(pr(9202, { markers: [attempt("fix/9202-x", NOW - HOUR)] }));
        prs.push(pr(9203, { markers: [{ kind: "inherited", at: NOW - 9 * HOUR }] }));
        prs.push(pr(9204, { priority: "high" }));
        const r = ledgerJobs(withPrs(prs), q([1, "medium"]), NOW, { claims: [] });
        const red = r.jobs.filter((j) => j.kind === "fix-red");
        assert.equal(red.length, 37, "every eligible one, never the owner's, a revert, a fresh attempt or inherited");
        assert.equal(r.jobs[0].pr, 9204, "strict priority: the high one first");
        const ledgerPath = join(tempDir(), "groups.json");
        writeFileSync(ledgerPath, JSON.stringify(withPrs(prs)));
        const v = main(["idle", "--json"], {
            ledgerPath,
            now: NOW,
            sweep: () => ({ claims: [], line: "claims: swept" }),
            fetchOpen: () => [],
            session: () => null,
            sinks: () => ({}),
            machine: () => ({ slots: { count: 4, held: 4, waitedMs: 0 }, load: 1, cores: 32 }),
        });
        assert.equal(JSON.parse(v.out).startable, 37);
    });

    it("re-reads each red candidate's head before offering it, so a push since the stored list is no idle head (#11413)", () => {
        // 2026-12-04: the stored list said 6 h old; #9002's session had pushed 20 minutes before jobs ran
        const asked = [];
        const heads = (branches) => {
            asked.push(...branches);
            return new Map([
                ["fix/9001-x", NOW - 7 * HOUR],
                ["fix/9002-x", NOW - 20 * 60_000],
            ]);
        };
        const l = withPrs([pr(9001), pr(9002), pr(9003, { checks: "SUCCESS" })]);
        const r = ledgerJobs(l, q([1, "medium"]), NOW, { claims: [], heads });
        assert.deepEqual(
            r.jobs.filter((j) => j.kind === "fix-red").map((j) => j.pr),
            [9001],
        );
        assert.deepEqual(asked, ["fix/9001-x", "fix/9002-x"], "only the red idle candidates, in one read");
        assert.match(r.jobs.find((j) => j.pr === 9001).why, /head 7 h old/);
        const unread = ledgerJobs(l, q([1, "medium"]), NOW, { claims: [], heads: () => new Map() });
        assert.equal(unread.jobs.filter((j) => j.kind === "fix-red").length, 2, "unreadable: the stored head stands");
    });

    it("holds a red pull request's branch while its claim's own worktree is being edited, though work names the issue (#11413)", () => {
        const issue = {
            id: "I_8001",
            number: 8001,
            labels: { nodes: [{ id: "L_ip", name: "in-progress" }] },
            comments: {
                nodes: [
                    {
                        databaseId: 1,
                        createdAt: new Date(NOW - 8 * HOUR).toISOString(),
                        body: "pipeline-round: taken by session s2, branch fix/9001-x, worktree .worktrees/w -- x",
                        author: { __typename: "User", login: "graphty-agent" },
                        editor: null,
                        lastEditedAt: null,
                    },
                ],
            },
            timelineItems: { nodes: [] },
        };
        const named = namedIssues({
            prs: [{ number: 9001, headRefName: "fix/9001-x", title: "x", body: "Fixes #8001" }],
        });
        const facts = (edited) => ({
            namedBy: (n) => named.get(n) ?? null,
            openPrBranches: new Set(["fix/9001-x"]),
            roundSession: "round",
            branchCommitAt: () => NOW - 7 * HOUR,
            worktreeChangedAt: () => edited,
            ticketIn: () => false,
            transcriptAt: () => 0,
            sessionAlive: () => true,
            commitsAhead: () => 1,
        });
        const editing = sweepClaims([issue], facts(NOW - 10 * 60_000), NOW).claims;
        assert.deepEqual([editing[0].live, editing[0].byWork], [true, undefined]);
        assert.deepEqual(ledgerJobs(withPrs([pr(9001)]), [], NOW, { claims: editing }).jobs, []);
        const idle = sweepClaims([issue], facts(NOW - 7 * HOUR), NOW).claims;
        assert.deepEqual([idle[0].live, idle[0].byWork], [true, true], "no work of its own: holds only the issue");
        assert.deepEqual(
            ledgerJobs(withPrs([pr(9001)]), [], NOW, { claims: idle }).jobs.map((j) => j.pr),
            [9001],
        );
    });

    it("offers no fix-red or open job from pull requests stored over 30 minutes ago, and says how stale (#11223)", () => {
        const l = withPrs([pr(9001)]);
        l.openPrs.at = new Date(NOW - 2 * HOUR).toISOString();
        const r = ledgerJobs(l, q([1, "high"]), NOW);
        assert.deepEqual(
            r.jobs.filter((j) => j.kind),
            [],
        );
        assert.equal(
            prsNote(l, NOW),
            "pull requests stale 2 h: check --fix could not read them (no fix-red or open jobs)",
        );
        assert.match(prsNote(l, NOW - 2 * HOUR + 31 * 60_000), /^pull requests stale 31 min/);
        assert.equal(prsNote(l, NOW - 2 * HOUR + 29 * 60_000), null);
        assert.match(prsNote(fresh(), NOW), /^pull requests unknown/);
        const ledgerPath = join(tempDir(), "groups.json");
        writeFileSync(ledgerPath, JSON.stringify(l));
        const v = main(["idle", "--json"], {
            ledgerPath,
            now: NOW,
            sweep: () => ({ claims: [], line: "claims: swept" }),
            fetchOpen: () => [],
            session: () => null,
            sinks: () => ({}),
            machine: () => ({ slots: { count: 4, held: 0, waitedMs: 0 }, load: 1, cores: 32 }),
        });
        const idle = JSON.parse(v.out);
        assert.equal(idle.startable, 0);
        assert.match(idle.line, /pull requests stale 2 h/);
    });

    it("offers fix-red for an agent pull request red with a 7 h old head, ranked by the issues it blocks", () => {
        const l = withPrs([pr(9001)]);
        l.blocked = [{ issue: 1, prs: [9001], reason: "same file" }];
        const r = ledgerJobs(l, q([1, "critical"], [2, "low"]), NOW);
        const red = r.jobs.find((j) => j.kind === "fix-red");
        assert.equal(red.pr, 9001);
        assert.equal(red.priority, "critical");
        assert.deepEqual(red.blocks, [1]);
        assert.equal(r.jobs[0], red, "before the issue jobs of its priority");
        assert.match(
            jobLines(r)[0],
            /^fix-red #9001 critical fix\/9001-x -- checks red, head 7 h old; blocks #1; issues #8001; attempts 0$/,
        );
        assert.match(jobLines(r).at(-2), /; 1 fix-red, 0 open$/);
    });

    it("offers nothing for a live fix attempt, a live claim, an inherited break, the owner's, a fresh head or a green one", () => {
        const recent = attempt("fix/9002-x", NOW - HOUR);
        const prs = [
            pr(9002, { markers: [recent] }),
            pr(9003),
            pr(9004, { markers: [{ kind: "inherited", at: NOW - 9 * HOUR }] }),
            pr(9005, { author: "apowers313" }),
            pr(9006, { headAt: new Date(NOW - HOUR).toISOString() }),
            pr(9007, { checks: "SUCCESS" }),
            pr(9008, { branch: "revert/abc1234" }),
        ];
        const claims = [{ n: 3, branch: "fix/9003-x", live: true }];
        const r = ledgerJobs(withPrs(prs), q([1, "high"]), NOW, { claims });
        assert.deepEqual(
            r.jobs.filter((j) => j.kind),
            [],
        );
        const old = ledgerJobs(
            withPrs([
                pr(9009, {
                    markers: [attempt("fix/9009-x", NOW - 8 * HOUR), attempt("fix/9009-x", NOW - 7 * HOUR)],
                }),
            ]),
            [],
            NOW,
        );
        assert.match(jobLines(old)[0], /2 fix attempts: close it, branch kept$/);
    });

    it("counts only the fix attempts naming the pull request's own branch (#11791)", () => {
        // 2026-12-07: #11773 (fix/10913-drop-protected-layers) was offered as "3 fix attempts: close it"; every attempt
        // on its issue #10913 named fix/10913-default-look-names-no-built-ins, whose pull request #11284 had merged
        const earlier = [
            attempt("fix/10913-default-look-names-no-built-ins", NOW - 3 * HOUR),
            attempt("fix/10913-default-look-names-no-built-ins", NOW - 2 * HOUR),
            attempt("fix/10913-default-look-names-no-built-ins", NOW - HOUR),
        ];
        const r = ledgerJobs(
            withPrs([pr(11773, { branch: "fix/10913-drop-protected-layers", markers: earlier })]),
            [],
            NOW,
        );
        const red = r.jobs.filter((j) => j.kind === "fix-red");
        assert.deepEqual(
            red.map((j) => [j.pr, j.attempts]),
            [[11773, 0]],
            "offered, the other branch's recent attempts neither hold it nor count",
        );
        assert.doesNotMatch(jobLines(r)[0], /close it/);
    });

    it("holds a pull request red on an inherited break while its cause is open, then offers it (#11538)", () => {
        // 2026-12-04: #11386's newest markers were `inherited ... waits on #11498, fix #11513`, then a `released`
        // saying the same; jobs offered it and idle counted it as startable while nothing could move it
        const inherited = {
            kind: "inherited",
            at: NOW - 9 * HOUR,
            text: "pipeline-round: inherited Test (graphty-element-browser-5) > a.test.ts > x -- waits on #11498, fix #11513",
        };
        const released = { kind: "released", at: NOW - 8 * HOUR, text: "pipeline-round: released -- inherited" };
        const prs = [pr(11386, { markers: [inherited, released] }), pr(9010, { markers: [inherited] })];
        const r = ledgerJobs(withPrs(prs), q([1, "low"]), NOW, { open: new Set([11498]) });
        assert.deepEqual(
            r.jobs.filter((j) => j.kind),
            [],
        );
        assert.deepEqual(
            r.held.map((j) => [j.pr, j.held]),
            [
                [11386, "inherited: waits on #11498"],
                [9010, "inherited: waits on #11498"],
            ],
        );
        const ledgerPath = join(tempDir(), "groups.json");
        writeFileSync(ledgerPath, JSON.stringify(withPrs(prs)));
        const deps = {
            ledgerPath,
            now: NOW,
            sweep: () => ({ claims: [], line: "claims: swept" }),
            fetchOpen: () => [{ number: 11498, title: "t", labels: [], createdAt: "2026-11-01T00:00:00Z" }],
            session: () => null,
            sinks: () => ({}),
            machine: () => ({ slots: { count: 4, held: 0, waitedMs: 0 }, load: 1, cores: 32 }),
        };
        const idle = JSON.parse(main(["idle", "--json"], deps).out);
        assert.equal(idle.startable, 0, "held, never startable");
        assert.match(idle.line, /pull requests held: inherited: waits on #11498 #11386 #9010/);
        // its cause closed: merging master is agent work again
        const done = ledgerJobs(withPrs(prs), q([1, "low"]), NOW, { open: new Set() });
        assert.deepEqual(
            done.jobs.filter((j) => j.kind === "fix-red").map((j) => j.pr),
            [11386, 9010],
        );
        assert.equal(JSON.parse(main(["idle", "--json"], { ...deps, fetchOpen: () => [] }).out).startable, 2);
    });

    it("re-runs a pull request red only from a setup network error once, never as a fix attempt (#11219)", () => {
        // 2026-12-02: #10904 and #10715 were closed after two "fix attempts" at EIDLETIMEOUT reds in pnpm setup
        const outside = { checks: ["Test (graphty-38)"], runs: [46907735712] };
        const attempts = [
            { kind: "fix attempt", at: NOW - 8 * HOUR },
            { kind: "fix attempt", at: NOW - 7.5 * HOUR },
        ];
        const r = ledgerJobs(withPrs([pr(9301, { outside, markers: attempts })]), [], NOW);
        assert.deepEqual(
            r.jobs.map((j) => j.kind),
            ["rerun"],
        );
        const line = jobLines(r)[0];
        assert.match(line, /^rerun #9301 medium fix\/9301-x -- setup network error in Test \(graphty-38\)/);
        assert.match(line, /gh run rerun 46907735712 --failed/);
        assert.doesNotMatch(line, /close it/);
        // one re-run per head: a second outside red is held, still never a fix-red
        const rerun = { kind: "rerun", at: NOW - 6.5 * HOUR };
        const again = ledgerJobs(withPrs([pr(9301, { outside, markers: [rerun] })]), [], NOW);
        assert.deepEqual([again.jobs.length, again.held[0].kind], [0, "rerun"]);
        assert.match(again.held[0].held, /after its one re-run/);
    });

    it("classifies a red as a setup network error only from the setup step's log, never a test's (#11219)", () => {
        const run = (name, steps, id) => ({
            name,
            conclusion: "FAILURE",
            databaseId: id,
            checkSuite: { workflowRun: { databaseId: 77 } },
            steps: { nodes: steps.map(([n, c]) => ({ name: n, conclusion: c })) },
        });
        const node = (...contexts) => ({
            commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: contexts } } } }] },
        });
        const setup = run("Test (graphty-38)", [["Run ./.github/actions/setup-pnpm", "FAILURE"]], 1);
        const gate = { name: "All Checks Pass", conclusion: "FAILURE" };
        const logs = { 1: "npm error code EIDLETIMEOUT", 2: "AssertionError: ETIMEDOUT expected" };
        const log = (id) => logs[id];
        assert.deepEqual(setupNetworkRed(node(setup, gate), log), { checks: ["Test (graphty-38)"], runs: [77] });
        // a real setup error, a failed test step, another failing check: no outside cause
        assert.equal(
            setupNetworkRed(node(setup, gate), () => "npm error code E404"),
            null,
        );
        const test = run("Test (graphty-1)", [["Run tests", "FAILURE"]], 2);
        assert.equal(setupNetworkRed(node(setup, test, gate), log), null);
        assert.equal(setupNetworkRed(node(setup, { name: "Lint", conclusion: "FAILURE" }), log), null);
        assert.equal(setupNetworkRed(node(gate), log), null);
    });

    it("holds an open job whose every issue waits, and a fix-red only the owner can clear, out of startable (#9710)", () => {
        // 2026-11-22: feat/9083 waited on #8596 (pr-open refused it) and #8180 failed only PR Integrity; both were
        // counted startable, so the Stop hook asked for jobs after every reply while nothing could start
        const l = withPrs([
            pr(9301, { checks: "FAILURE", failing: ["PR Integrity"] }),
            pr(9302, { failing: ["PR Integrity", "Lint"] }),
            pr(9303, { failing: ["Lint"], markers: [{ kind: "owner-review", at: NOW - 8 * HOUR }] }),
            pr(9304, { mergeable: "CONFLICTING", failing: ["PR Integrity"] }),
        ]);
        for (const n of [1, 2]) {
            make(l, n);
            start(l, `g${n}`, `fix/${n}-x`, NOW - 4 * HOUR);
            ready(l, `g${n}`, `sha${n}`, NOW - 3 * HOUR);
        }
        addWait(l, { n: 1, on: "#8596", why: "pr-open refuses it", now: NOW - HOUR });
        const r = ledgerJobs(l, [], NOW, { claims: [] });
        assert.deepEqual(r.jobs.map((j) => j.pr ?? j.branch).sort(), [9302, 9304, "fix/2-x"].sort());
        assert.deepEqual(
            r.held.map((j) => [j.pr ?? j.branch, j.held]),
            [
                [9301, "owner review"],
                [9303, "owner review"],
                ["fix/1-x", "waits on #8596"],
            ],
        );
        const lines = jobLines(r);
        assert.ok(lines.some((x) => /^fix-red #9301 .*; held: owner review$/.test(x)));
        assert.ok(lines.some((x) => /^open fix\/1-x .*; held: waits on #8596$/.test(x)));
        assert.match(lines.at(-1), /; 2 fix-red, 1 open; 3 held$/);
        const ledgerPath = join(tempDir(), "groups.json");
        writeFileSync(ledgerPath, JSON.stringify(l));
        const v = main(["idle", "--json"], {
            ledgerPath,
            now: NOW,
            sweep: () => ({ claims: [], line: "claims: swept" }),
            fetchOpen: () => [],
            session: () => null,
            sinks: () => ({}),
            machine: () => ({ slots: { count: 4, held: 0, waitedMs: 0 }, load: 1, cores: 32 }),
        });
        assert.equal(JSON.parse(v.out).startable, 3);
    });

    it("holds a fix-red released to the owner's review or waiting on the app dry run, and idle names them (#11457)", () => {
        // 2026-12-04: #9676 (an owner-guarded file, released "waits on the owner's review and merge") and #11284
        // (auto-merge off until the app dry run) were offered every round, so the Stop hook asked for jobs that could
        // only wait
        const m = (kind, text, h) => ({ kind, text: `pipeline-round: ${kind} -- ${text}`, at: NOW - h * HOUR });
        const ownerText =
            "job ended; its pull request #9401 changes an owner-guarded file and waits on the owner's review";
        const l = withPrs([
            pr(9401, { markers: [m("fix attempt", "x", 9), m("released", ownerText, 8)] }),
            pr(9402, { markers: [m("auto-merge off", "still needs the graphty app dry run", 8)] }),
            pr(9403, { mergeable: "CONFLICTING", markers: [m("released", ownerText, 8)] }),
            pr(9404, {
                markers: [m("auto-merge off", "needs the app dry run", 9), m("auto-merge on", "dry run passed", 8)],
            }),
            pr(9405, { markers: [m("released", ownerText, 9), m("released", "job ended; branch kept", 8)] }),
        ]);
        const r = ledgerJobs(l, [], NOW, { claims: [] });
        assert.deepEqual(r.jobs.map((j) => j.pr).sort(), [9403, 9404, 9405], "a conflict or a re-arm is agent work");
        assert.deepEqual(
            r.held.map((j) => [j.pr, j.held]),
            [
                [9401, "owner review"],
                [9402, "app dry run"],
            ],
        );
        const ledgerPath = join(tempDir(), "groups.json");
        writeFileSync(ledgerPath, JSON.stringify(l));
        const v = JSON.parse(
            main(["idle", "--json"], {
                ledgerPath,
                now: NOW,
                sweep: () => ({ claims: [], line: "claims: swept" }),
                fetchOpen: () => [],
                session: () => null,
                sinks: () => ({}),
                machine: () => ({ slots: { count: 4, held: 0, waitedMs: 0 }, load: 1, cores: 32 }),
            }).out,
        );
        assert.equal(v.startable, 3);
        assert.match(v.info, /pull requests held: owner review #9401; app dry run #9402/);
    });

    it("holds an open job whose branch touches a red full run's lane, never one outside it (#10758)", () => {
        // 2026-11-29: full run #10645 red on graphty-element/src; 10 to 15 finished branches in that lane read as
        // startable for hours, so idle said "start jobs" while the subagent rules held every one of them
        const l = withPrs([]);
        for (const n of [1, 2]) {
            make(l, n);
            start(l, `g${n}`, `fix/${n}-x`, NOW - 4 * HOUR);
            ready(l, `g${n}`, `sha${n}`, NOW - 3 * HOUR);
        }
        l.redLane = {
            at: new Date(NOW).toISOString(),
            issues: [10645],
            paths: ["graphty-element/src/", "a/b.ts"],
            unknown: [],
        };
        const files = {
            "fix/1-x": ["graphty-element/src/meshes/x.ts", "tools/y.mjs"],
            "fix/2-x": ["tools/z.mjs", "a/b.tsx"],
        };
        const diff = (b) => files[b];
        const r = ledgerJobs(l, [], NOW, { claims: [], diff });
        assert.deepEqual(
            r.jobs.map((j) => j.branch),
            ["fix/2-x"],
            "outside the lane: still startable",
        );
        assert.deepEqual(
            r.held.map((j) => [j.branch, j.held]),
            [["fix/1-x", "red full run lane #10645: graphty-element/src/meshes/x.ts"]],
        );
        assert.equal(laneNote(l), null);
        const ledgerPath = join(tempDir(), "groups.json");
        writeFileSync(ledgerPath, JSON.stringify(l));
        const deps = {
            ledgerPath,
            now: NOW,
            git: { diff },
            sweep: () => ({ claims: [], line: "claims: swept" }),
            fetchOpen: () => [],
            session: () => null,
            sinks: () => ({}),
            machine: () => ({ slots: { count: 4, held: 0, waitedMs: 0 }, load: 1, cores: 32 }),
        };
        assert.equal(JSON.parse(main(["idle", "--json"], deps).out).startable, 1);
        // unreadable: today's behavior, and the line says so
        for (const lane of [undefined, { error: "HTTP 502" }]) {
            const u = { ...l, redLane: lane };
            assert.equal(ledgerJobs(u, [], NOW, { claims: [], diff }).jobs.length, 2);
            writeFileSync(ledgerPath, JSON.stringify(u));
            const v = JSON.parse(main(["idle", "--json"], deps).out);
            assert.equal(v.startable, 2);
            assert.match(v.line, /red full run lane (unknown|unreadable \(HTTP 502\))/);
        }
    });

    it("counts a stranded ready branch in a red full run's lane as held, never as an unopened sink (#10763)", () => {
        // 2026-11-30: full run #10645 red on graphty-element/src; idle read "starved: unopened 7 ready branches over
        // 2 h" while every one of the 7 touched that lane, and the Stop hook blocked every turn
        const l = withPrs([]);
        l.redLane = { at: new Date(NOW).toISOString(), issues: [10645], paths: ["graphty-element/src/"], unknown: [] };
        const ledgerPath = join(tempDir(), "groups.json");
        writeFileSync(ledgerPath, JSON.stringify(l));
        const strand = (n) => ({ n, kind: "ready", branch: `fix/${n}-x`, action: "stranded", at: NOW - 3 * HOUR });
        const files = { "fix/1-x": ["graphty-element/src/a.ts"], "fix/2-x": ["graphty-element/src/b.ts"] };
        const deps = (claims) => ({
            ledgerPath,
            now: NOW,
            git: { diff: (b) => files[b] ?? ["tools/x.mjs"] },
            sweep: () => ({ claims, line: "claims: swept" }),
            fetchOpen: () => [],
            session: () => null,
            sinks: () => ({}),
            machine: () => ({ slots: { count: 4, held: 0, waitedMs: 0 }, load: 1, cores: 32 }),
        });
        const held = JSON.parse(main(["idle", "--json"], deps([strand(1), strand(2)])).out);
        assert.equal(held.reason, "nothing startable");
        assert.equal(held.sinks.unopened, 0);
        assert.match(held.line, /2 ready branches held by the red full run lane/);
        const mixed = JSON.parse(main(["idle", "--json"], deps([strand(1), strand(3)])).out);
        assert.match(mixed.reason, /^starved: unopened 1 ready branches over 2 h$/);
        assert.match(mixed.line, /1 ready branches held by the red full run lane/);
    });

    it("holds every finished branch while master's newest build is red, never as an unopened sink (#11376)", () => {
        // 2026-12-04: idle read "starved: unopened 6 ready branches over 2 h" for hours while the subagent rules held
        // every one of them, and the Stop hook blocked every turn on a sink no round could clear
        const l = withPrs([]);
        make(l, 1);
        start(l, "g1", "fix/1-x", NOW - 4 * HOUR);
        ready(l, "g1", "sha1", NOW - 3 * HOUR);
        l.masterBuild = { at: new Date(NOW).toISOString(), conclusion: "failure", sha: "abc123def" };
        const diff = () => ["tools/x.mjs"];
        const r = ledgerJobs(l, [], NOW, { claims: [], diff });
        assert.deepEqual(r.jobs, []);
        assert.deepEqual(
            r.held.map((j) => [j.branch, j.held]),
            [["fix/1-x", "red master build abc123def"]],
        );
        const ledgerPath = join(tempDir(), "groups.json");
        const strand = (n) => ({ n, kind: "ready", branch: `fix/${n}-y`, action: "stranded", at: NOW - 3 * HOUR });
        const deps = {
            ledgerPath,
            now: NOW,
            git: { diff },
            sweep: () => ({ claims: [strand(2), strand(3)], line: "claims: swept" }),
            fetchOpen: () => [],
            session: () => null,
            sinks: () => ({}),
            machine: () => ({ slots: { count: 4, held: 0, waitedMs: 0 }, load: 1, cores: 32 }),
        };
        writeFileSync(ledgerPath, JSON.stringify(l));
        const red = JSON.parse(main(["idle", "--json"], deps).out);
        assert.equal(red.reason, "nothing startable");
        assert.equal(red.sinks.unopened, 0);
        assert.match(red.line, /2 ready branches held by the red master build/);
        // green or unknown: the open job is startable and the stranded branches are a sink again
        for (const masterBuild of [{ conclusion: "success" }, undefined, { conclusion: null, error: "HTTP 502" }]) {
            const u = { ...l, masterBuild };
            assert.equal(ledgerJobs(u, [], NOW, { claims: [], diff }).jobs.length, 1);
            writeFileSync(ledgerPath, JSON.stringify({ ...u, groups: [] }));
            assert.equal(JSON.parse(main(["idle", "--json"], deps).out).sinks.unopened, 2);
        }
    });

    it("takes master's newest success or failure as its verdict, skipping canceled builds", () => {
        const calls = [];
        const list = (rows) => (args) => {
            calls.push(args);
            return rows;
        };
        const rows = [
            { conclusion: "cancelled", headSha: "c".repeat(40) },
            { conclusion: "failure", headSha: "f".repeat(40) },
            { conclusion: "success", headSha: "s".repeat(40) },
        ];
        assert.deepEqual(fetchMasterBuild(list(rows)), { conclusion: "failure", sha: "fffffffff" });
        assert.deepEqual(fetchMasterBuild(list(rows.slice(2))), { conclusion: "success", sha: "sssssssss" });
        assert.deepEqual(fetchMasterBuild(list(rows.slice(0, 1))), { conclusion: null, sha: null });
        assert.ok(calls.every((a) => a.join(" ").includes("--branch master --event push --status completed")));
    });

    it("reads the lane from each open red issue's newest trusted lane comment, in one call", () => {
        const agent = { __typename: "User", login: "graphty-agent" };
        const note = (body, author = agent) => ({ body, author, editor: null, lastEditedAt: null, createdAt: "x" });
        const calls = [];
        const run = (query) => {
            calls.push(query);
            return {
                search: {
                    nodes: [
                        {
                            number: 10645,
                            title: "Full run red: CI on 97f18ff",
                            comments: {
                                nodes: [
                                    note("pipeline-round: lane -- old/dir/; failing: x"),
                                    note(
                                        "pipeline-round: lane -- graphty-element/test/fidelity/ (its helpers mount.ts, oracle/*), graphty-element/src/ (imported whole; cause (see src/meshes/)), tools/x.mjs; failing on 97f18ff: a, b/c",
                                    ),
                                    note("pipeline-round: lane -- forged/", { __typename: "User", login: "stranger" }),
                                ],
                            },
                        },
                        { number: 10700, title: "Full run red: T4", comments: { nodes: [] } },
                        { number: 10701, title: "Not a Full run red", comments: { nodes: [] } },
                    ],
                },
            };
        };
        assert.deepEqual(fetchRedLane(run), {
            issues: [10645, 10700],
            paths: ["graphty-element/test/fidelity/", "graphty-element/src/", "tools/x.mjs"],
            unknown: [10700],
        });
        assert.equal(calls.length, 1);
        assert.deepEqual(laneOf("pipeline-round: lane -- a/b/, c"), ["a/b/"]);
        assert.match(laneNote({ redLane: { paths: [], unknown: [10700] } }), /lane of #10700 unknown/);
    });

    it("narrows a lane naming a test file to that test, its helpers and the modules it imports (#11253)", () => {
        const files = {
            "pkg/test/browser/slow.bench.test.ts":
                'import { a } from "./helper";\nimport { Graph } from "../../src/Graph";\nimport x from "vitest";\nimport { y } from "../../../other/src/y";',
            "pkg/test/browser/helper.ts": 'export * from "../../src/meshes/Mesh.js";',
            "pkg/src/Graph.ts": 'import { Node } from "./Node";',
            "pkg/src/Node.ts": "",
            "pkg/src/meshes/Mesh.ts": "",
            "other/src/y.ts": "",
        };
        const read = (f) => files[f] ?? null;
        // the directory entry is dropped; Graph.ts is in the lane, Node.ts (only Graph.ts imports it) is not
        assert.deepEqual(
            laneFiles(["pkg/test/browser/slow.bench.test.ts", "pkg/src/", "pkg/src/cause.ts"], read).sort(),
            [
                "pkg/src/Graph.ts",
                "pkg/src/cause.ts",
                "pkg/src/meshes/Mesh.ts",
                "pkg/test/browser/helper.ts",
                "pkg/test/browser/slow.bench.test.ts",
            ],
        );
        // no test file named: the entries are the lane as written
        assert.deepEqual(laneFiles(["docs/", "graphty/src/main.tsx"], read), ["docs/", "graphty/src/main.tsx"]);
    });

    it("reads a lane comment only when it is newer than the issue's newest failed run (#11253)", () => {
        const agent = { __typename: "User", login: "graphty-agent" };
        const bot = { __typename: "Bot", login: "github-actions" };
        const note = (body, author = agent) => ({ body, author, editor: null, lastEditedAt: null, createdAt: "x" });
        const issue = (number, ...comments) => ({ number, title: "Full run red: CI", comments: { nodes: comments } });
        const run = () => ({
            search: {
                nodes: [
                    issue(
                        1,
                        note("The full run failed on aaa (CI)", bot),
                        note("pipeline-round: lane -- pkg/a/; failing"),
                    ),
                    issue(
                        2,
                        note("pipeline-round: lane -- pkg/src/; failing"),
                        note("The full run failed on bbb", bot),
                    ),
                ],
            },
        });
        assert.deepEqual(
            fetchRedLane(run, () => null),
            { issues: [1, 2], paths: ["pkg/a/"], unknown: [2] },
        );
        assert.match(laneNote({ redLane: { paths: [], unknown: [2] } }), /no lane comment since its newest failed run/);
    });

    it("offers open for a ready branch with no pull request for over 2 h, never a landed or claimed one", () => {
        const l = withPrs([]);
        for (const n of [1, 2, 3]) {
            make(l, n);
            start(l, `g${n}`, `fix/${n}-x`, NOW - 4 * HOUR);
            ready(l, `g${n}`, `sha${n}`, NOW - 3 * HOUR);
        }
        make(l, 4);
        start(l, "g4", "fix/4-x", NOW - 2 * HOUR);
        ready(l, "g4", "sha4", NOW - HOUR);
        const claims = [{ n: 2, branch: "fix/2-x", live: true }];
        const isAncestor = (sha) => sha === "sha3";
        const r = ledgerJobs(l, [], NOW, { claims, isAncestor });
        assert.deepEqual(
            r.jobs.map((j) => [j.kind, j.branch]),
            [["open", "fix/1-x"]],
        );
        assert.match(jobLines(r)[0], /^open fix\/1-x none g1 -- ready sha1 3 h ago, no pull request; issues #1$/);
        assert.equal(
            ledgerJobs({ ...l, openPrs: undefined }, [], NOW, { isAncestor }).jobs.length,
            0,
            "no pull request list",
        );
    });

    it("offers fix-red and open on branches whose own claims the real sweep keeps live only by work naming them", () => {
        // #9001's taken marker names the red pull request's branch; #3's names a ready branch with a commit 3 h ago
        const claim = (n, branch) => ({
            id: `I_${n}`,
            number: n,
            labels: { nodes: [{ id: "L_ip", name: "in-progress" }] },
            comments: {
                nodes: [
                    {
                        databaseId: n,
                        createdAt: new Date(NOW - 8 * HOUR).toISOString(),
                        body: `pipeline-round: taken by session s1, branch ${branch}, worktree .worktrees/w -- x`,
                        author: { __typename: "User", login: "graphty-agent" },
                        editor: null,
                        lastEditedAt: null,
                    },
                ],
            },
            timelineItems: { nodes: [] },
        });
        const named = namedIssues({
            prs: [{ number: 9001, headRefName: "fix/9001-x", title: "fix: x", body: "Fixes #8001" }],
            branches: [{ name: "fix/3-x", messages: "fix: three" }],
        });
        const facts = {
            namedBy: (n) => named.get(n) ?? null,
            openPrBranches: new Set(["fix/9001-x"]),
            roundSession: "round",
            branchCommitAt: () => NOW - 3 * HOUR,
            worktreeChangedAt: () => 0,
            ticketIn: () => false,
            transcriptAt: () => 0,
            sessionAlive: () => false,
            commitsAhead: () => 1,
        };
        const { claims } = sweepClaims([claim(9001, "fix/9001-x"), claim(3, "fix/3-x")], facts, NOW);
        assert.deepEqual(
            claims.map((c) => [c.n, c.live, c.byWork]),
            [
                [9001, true, true],
                [3, true, true],
            ],
        );
        const l = withPrs([pr(9001)]);
        make(l, 3);
        start(l, "g3", "fix/3-x", NOW - 4 * HOUR);
        ready(l, "g3", "sha3", NOW - 3 * HOUR);
        const r = ledgerJobs(l, [], NOW, { claims });
        assert.deepEqual(
            r.jobs.map((j) => [j.kind, j.branch]),
            [
                ["fix-red", "fix/9001-x"],
                ["open", "fix/3-x"],
            ],
        );
        const active = claims.map((c) => ({ ...c, byWork: false }));
        assert.equal(ledgerJobs(l, [], NOW, { claims: active }).jobs.length, 0, "a session's live claim holds both");
    });

    it("offers no fix-red for a branch a fresh taken marker holds, though older work names the issue (#10777)", () => {
        // a round just took red #9001's branch; another branch of #8001, active in 24 h, also names the issue
        const issue = {
            id: "I_8001",
            number: 8001,
            labels: { nodes: [{ id: "L_ip", name: "in-progress" }] },
            comments: {
                nodes: [
                    {
                        databaseId: 1,
                        createdAt: new Date(NOW - 5 * 60 * 1000).toISOString(),
                        body: "pipeline-round: taken by session s1, branch fix/9001-x, worktree .worktrees/w -- fix-red #9001",
                        author: { __typename: "User", login: "graphty-agent" },
                        editor: null,
                        lastEditedAt: null,
                    },
                ],
            },
            timelineItems: { nodes: [] },
        };
        const named = namedIssues({ branches: [{ name: "fix/8001-older", messages: "fix: older" }] });
        const facts = {
            namedBy: (n) => named.get(n) ?? null,
            openPrBranches: new Set(["fix/9001-x"]),
            roundSession: "s1",
            branchCommitAt: () => NOW - 3 * HOUR,
            worktreeChangedAt: () => 0,
            ticketIn: () => false,
            transcriptAt: () => 0,
            sessionAlive: () => true,
            commitsAhead: () => 1,
        };
        const { claims } = sweepClaims([issue], facts, NOW);
        assert.equal(claims[0].byWork, undefined);
        assert.equal(claims[0].branch, "fix/9001-x");
        assert.deepEqual(ledgerJobs(withPrs([pr(9001)]), [], NOW, { claims }).jobs, []);
        const stale = sweepClaims([issue], facts, NOW + 2 * HOUR).claims;
        assert.equal(stale[0].byWork, true, "a stale taken marker holds only the issue");
    });

    it("drops a blocked entry once its pull request merged, and a free-text one 2 h after its scan", () => {
        const l = withPrs([pr(9010)]);
        l.blocked = [
            { issue: 1, prs: [9010], reason: "file" },
            { issue: 2, prs: [9011], reason: "file (merged)" },
            { issue: 3, prs: [], reason: "owner-only?" },
        ];
        const offered = (now) =>
            ledgerJobs(l, q([1, "high"], [2, "high"], [3, "high"]), now)
                .jobs.filter((j) => !j.kind)
                .flatMap((j) => j.issues);
        assert.deepEqual(offered(NOW), [2]);
        assert.deepEqual(offered(NOW + 3 * HOUR), [2, 3]);
    });

    it("holds a blocked issue past its due time while the pull request it names is open (#10254)", () => {
        const l = withPrs([pr(9010)]);
        const due = new Date(NOW - HOUR).toISOString();
        l.blocked = [
            { issue: 1, prs: [9010], reason: "file collision with open #9010", due },
            { issue: 2, prs: [9011], reason: "file collision with merged #9011", due },
        ];
        const r = ledgerJobs(l, q([1, "high"], [2, "high"]), NOW);
        assert.deepEqual(
            r.jobs.filter((j) => !j.kind).map((j) => j.issues),
            [[2]],
        );
        assert.deepEqual(r.rescan, [2]);
    });

    it("fetches the open pull requests in one light paged query, then a red one's checks and markers", () => {
        const agent = { __typename: "User", login: "graphty-agent" };
        const c = (body, createdAt) => ({ body, createdAt, author: agent, editor: null, lastEditedAt: null });
        const node = {
            number: 9020,
            headRefName: "fix/20-x",
            isDraft: false,
            createdAt: "2026-11-16T00:00:00Z",
            mergeable: "CONFLICTING",
            author: { login: "graphty-agent" },
            labels: { nodes: [] },
            commits: {
                nodes: [
                    {
                        commit: {
                            committedDate: "2026-11-16T01:00:00Z",
                            statusCheckRollup: {
                                state: "FAILURE",
                                contexts: {
                                    nodes: [
                                        { name: "Lint", conclusion: "FAILURE" },
                                        { name: "Lint", conclusion: "SUCCESS" },
                                        { name: "PR Integrity", conclusion: "FAILURE" },
                                        { context: "legacy", state: "ERROR" },
                                        { name: "Build", conclusion: "SUCCESS" },
                                    ],
                                },
                            },
                        },
                    },
                ],
            },
            comments: {
                nodes: [
                    c("pipeline-round: fix attempt fix/20-x abc -- x", "2026-11-16T03:00:00Z"),
                    c("pipeline-round: owner-review -- code-owner review", "2026-11-16T05:00:00Z"),
                ],
            },
            closingIssuesReferences: {
                nodes: [
                    {
                        number: 20,
                        labels: { nodes: [{ name: "priority:high" }] },
                        comments: {
                            nodes: [
                                c("pipeline-round: inherited Lint > a -- waits on #1", "2026-11-16T02:00:00Z"),
                                {
                                    ...c("pipeline-round: inherited x", "2026-11-16T04:00:00Z"),
                                    author: { __typename: "User", login: "stranger" },
                                },
                            ],
                        },
                    },
                ],
            },
        };
        const pages = [];
        const details = [];
        const run = (query) => {
            if (query.includes("pullRequest(number:")) {
                details.push(query);
                return { repository: { p9020: node } };
            }
            pages.push(query);
            const after = /after: "(\w+)"/.exec(query)?.[1];
            return {
                repository: {
                    pullRequests: { pageInfo: { hasNextPage: !after, endCursor: "c1" }, nodes: after ? [] : [node] },
                },
            };
        };
        const [p] = fetchAgentPrs(run);
        assert.equal(pages.length, 2);
        assert.equal(p.priority, "high");
        assert.equal(p.headAt, "2026-11-16T01:00:00Z");
        assert.deepEqual(
            p.markers.map((m) => m.kind),
            ["inherited", "fix attempt", "owner-review"],
        );
        assert.equal(p.markers.at(-1).text, "pipeline-round: owner-review -- code-owner review", "its first line");
        assert.deepEqual(p.failing, ["PR Integrity", "legacy"], "a check's newest result counts");
        assert.doesNotMatch(pages[0], /contexts|comments/, "the page is light (#11223)");
        assert.equal(details.length, 1);
        assert.match(details[0], /p9020: pullRequest\(number: 9020\)[\s\S]*contexts\(first: 100\)/);
        assert.equal(
            fetchAgentPrs(() => ({ repository: {} })),
            null,
        );
    });
});

describe("fetchAgentPrs setup network errors", () => {
    it("asks for the failing check runs' steps of red, unconflicted pull requests only, and stores the outside cause", () => {
        const head = (state, contexts) => ({
            commits: {
                nodes: [{ commit: { committedDate: "2026-11-16T01:00:00Z", statusCheckRollup: { state, contexts } } }],
            },
        });
        const prNode = (number, state, mergeable = "MERGEABLE") => ({
            number,
            headRefName: `fix/${number}-x`,
            mergeable,
            author: { login: "graphty-agent" },
            labels: { nodes: [] },
            ...head(state, { nodes: [{ name: "Test (a)", conclusion: state === "FAILURE" ? "FAILURE" : "SUCCESS" }] }),
        });
        // the details carry only the check runs' ids; the steps are read by id for the failing ones alone (#11223)
        const detailNode = head("FAILURE", {
            nodes: [
                { id: "R5", name: "Test (a)", conclusion: "FAILURE" },
                { id: "R6", name: "Build", conclusion: "SUCCESS" },
            ],
        });
        const stepNode = {
            id: "R5",
            databaseId: 5,
            checkSuite: { workflowRun: { databaseId: 9 } },
            steps: { nodes: [{ name: "Run ./.github/actions/setup-pnpm", conclusion: "FAILURE" }] },
        };
        const queries = [];
        const run = (query) => {
            queries.push(query);
            if (query.includes("steps(first")) return { c0: stepNode };
            if (query.includes("pullRequest(number:")) return { repository: { p1: detailNode, p3: detailNode } };
            return {
                repository: {
                    pullRequests: {
                        pageInfo: { hasNextPage: false },
                        nodes: [prNode(1, "FAILURE"), prNode(2, "SUCCESS"), prNode(3, "FAILURE", "CONFLICTING")],
                    },
                },
            };
        };
        const prs = fetchAgentPrs(run, (id) => (id === 5 ? "npm error network read ETIMEDOUT" : ""));
        const steps = queries.filter((x) => x.includes("steps(first"));
        assert.equal(steps.length, 1);
        assert.match(steps[0], /c0: node\(id: "R5"\)/);
        assert.doesNotMatch(steps[0], /R6/, "never a passing check run's steps");
        const details = queries.filter((x) => x.includes("comments(last: 20)"));
        assert.equal(details.length, 1);
        assert.match(details[0], /number: 1\)[\s\S]*number: 3\)/, "details for the red and the conflicting one");
        assert.doesNotMatch(details[0], /number: 2\)/, "never for a green one");
        assert.deepEqual(prs[0].outside, { checks: ["Test (a)"], runs: [9] });
        assert.equal(prs[1].outside, undefined);
    });
});

describe("fetchAgentPrs within GitHub's query cost (#11223)", () => {
    const prNode = (number) => ({
        number,
        headRefName: `fix/${number}-x`,
        mergeable: "CONFLICTING",
        author: { login: "graphty-agent" },
        labels: { nodes: [] },
        commits: {
            nodes: [{ commit: { committedDate: "2026-11-16T01:00:00Z", statusCheckRollup: { state: "SUCCESS" } } }],
        },
    });
    const page = (n) => ({
        repository: {
            pullRequests: {
                pageInfo: { hasNextPage: false },
                nodes: Array.from({ length: n }, (_, k) => prNode(k + 1)),
            },
        },
    });
    const bad = () => {
        throw new Error("Command failed: gh api graphql (gh: HTTP 502)");
    };
    const agent = { __typename: "User", login: "graphty-agent" };
    const attempt = { body: "pipeline-round: fix attempt x", createdAt: "2026-11-16T02:00:00Z", author: agent };

    it("halves a detail batch GitHub answers with 502 and keeps every pull request's markers", () => {
        const sizes = [];
        const run = (query) => {
            if (!query.includes("pullRequest(number:")) return page(12);
            const numbers = [...query.matchAll(/p(\d+): pullRequest/g)].map((m) => Number(m[1]));
            sizes.push(numbers.length);
            if (numbers.length > 3) bad();
            return {
                repository: Object.fromEntries(numbers.map((n) => [`p${n}`, { comments: { nodes: [attempt] } }])),
            };
        };
        const prs = fetchAgentPrs(run);
        assert.equal(prs.length, 12);
        assert.ok(
            prs.every((p) => p.markers.length === 1),
            "every one read",
        );
        assert.equal(sizes[0], 10, "details batched 10 at a time");
        assert.ok(Math.max(...sizes.filter((n) => n <= 3)) <= 3);
    });

    it("throws when even one pull request's details answer 502, so check keeps the old list and marks it stale", () => {
        const run = (query) => (query.includes("pullRequest(number:") ? bad() : page(3));
        assert.throws(() => fetchAgentPrs(run), /HTTP 502/);
    });
});

describe("fetchAgentPrs with a check run whose steps GitHub cannot serve (#11385)", () => {
    const head = (contexts) => ({
        commits: {
            nodes: [
                {
                    commit: {
                        committedDate: "2026-12-04T00:00:00Z",
                        statusCheckRollup: { state: "FAILURE", contexts: { nodes: contexts } },
                    },
                },
            ],
        },
    });
    const prNode = (number) => ({
        number,
        headRefName: `fix/${number}-x`,
        mergeable: "MERGEABLE",
        author: { login: "graphty-agent" },
        labels: { nodes: [] },
        ...head([{ name: "Test (a)", conclusion: "FAILURE" }]),
    });
    const stepNode = (id, databaseId) => ({
        id,
        databaseId,
        checkSuite: { workflowRun: { databaseId: 9 } },
        steps: { nodes: [{ name: "Run ./.github/actions/setup-pnpm", conclusion: "FAILURE" }] },
    });
    // what gh does on a 502: exit 1, the nginx page on stdout, its reason on stderr; execFileSync's message starts
    // with the whole query
    const ghFailure = (stderr) =>
        ghError(
            Object.assign(new Error('Command failed: gh api graphql -f query=query { c0: node(id: "R1") {'), {
                stdout: "<html><head><title>502 Bad Gateway</title></head></html>",
                stderr,
            }),
        );
    const runWith = (stepsFail) => (query) => {
        if (query.includes("steps(first")) {
            stepsFail(query);
            const ids = [...query.matchAll(/c(\d+): node\(id: "(R\d)"\)/g)];
            return Object.fromEntries(ids.map(([, k, id]) => [`c${k}`, stepNode(id, Number(id.slice(1)) + 4)]));
        }
        if (query.includes("pullRequest(number:")) {
            return {
                repository: {
                    p1: head([{ id: "R1", name: "Test (a)", conclusion: "FAILURE" }]),
                    p2: head([{ id: "R2", name: "Test (a)", conclusion: "FAILURE" }]),
                },
            };
        }
        return { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [prNode(1), prNode(2)] } } };
    };

    it("skips the one check run GitHub answers 502 for, even alone, and keeps the others' steps", () => {
        const run = runWith((query) => {
            if (query.includes('"R1"')) throw ghFailure("gh: HTTP 502");
        });
        const prs = fetchAgentPrs(run, () => "npm error network read ETIMEDOUT");
        assert.equal(prs.length, 2);
        assert.equal(prs[0].outside, null, "the unreadable check run's pull request is not an outside cause");
        assert.deepEqual(prs[1].outside, { checks: ["Test (a)"], runs: [9] });
    });

    it("prints gh's own reason, and still throws a rate limit", () => {
        const error = ghFailure("gh: HTTP 403: API rate limit exceeded");
        assert.equal(error.message, "gh api graphql: gh: HTTP 403: API rate limit exceeded");
        const run = runWith(() => {
            throw error;
        });
        assert.throws(() => fetchAgentPrs(run), /API rate limit exceeded/);
    });
});

describe("landed branches", () => {
    it("closes a ready group whose ready commit landed off master's first-parent line, and nothing else", () => {
        const l = fresh();
        make(l, 1);
        start(l, "g1", "fix/1-x", NOW);
        ready(l, "g1", "merged-sha", NOW);
        make(l, 2);
        start(l, "g2", "fix/2-x", NOW);
        ready(l, "g2", "open-sha", NOW);
        make(l, 3);
        start(l, "g3", "fix/3-x", NOW);
        const landed = (sha) => sha === "merged-sha";
        const facts = { issues: new Map(), prs: new Map(), landed };
        const found = drift(l, facts, NOW).filter((d) => d.kind === "branch-merged");
        assert.deepEqual(
            found.map((d) => d.group),
            ["g1"],
        );
        applyFix(l, found[0], NOW);
        assert.equal(l.groups[0].state, "closed");
    });

    it("never closes a started group whose tip is a first-parent master commit", () => {
        const l = fresh();
        make(l, 1);
        start(l, "g1", "fix/1-x", NOW);
        // worktree-new.sh pushes a new branch at master's commit: landedOffLine is false for it, and a started group is
        // never judged by ancestry at all
        const facts = { issues: new Map(), prs: new Map(), landed: () => true };
        assert.deepEqual(
            drift(l, facts, NOW).filter((d) => d.kind === "branch-merged"),
            [],
        );
    });

    it("ends a wait on a branch whose tip, newer than the wait, landed on master", () => {
        const l = fresh();
        addWait(l, { n: 8197, on: "fix/8189-x", why: "same file", now: NOW });
        addWait(l, { n: 8198, on: "fix/8190-x", why: "same file", now: NOW });
        addWait(l, { n: 8199, on: "owner-figma", why: "owner", now: NOW });
        const branchLanded = (b, since) => b === "fix/8189-x" && since === NOW;
        const found = drift(l, { issues: new Map(), prs: new Map(), branchLanded }, NOW);
        assert.deepEqual(
            found.map((d) => [d.issue, d.kind, d.detail]),
            [[8197, "wait-target-done", "fix/8189-x landed on master"]],
        );
        assert.match(summary(l), /; 1 owner-blocked$/);
    });

    it("reads a pull request or branch only where the wait target leads with it (#10171)", () => {
        const l = fresh();
        const ref = (on) => waitPrRef(l, { on, test: "X6" });
        assert.deepEqual(ref("#8596"), { pr: 8596 });
        assert.deepEqual(ref("pr:9519"), { pr: 9519 });
        assert.deepEqual(ref("PR #8596 (owner review)"), { pr: 8596 });
        assert.deepEqual(ref("pull request 10090 (style sidebar) merging"), { pr: 10090 });
        assert.deepEqual(ref("pull request #8596"), { pr: 8596 });
        assert.deepEqual(ref("fix/8609-model-dialog-round-5"), { branch: "fix/8609-model-dialog-round-5" });
        assert.deepEqual(ref("branch:fix/9372-lift-2d-into-3d"), { branch: "fix/9372-lift-2d-into-3d" });
        assert.deepEqual(ref("branch fix/264-algorithm-on-session"), { branch: "fix/264-algorithm-on-session" });
        for (const prose of [
            "the next NeonLine WebKit render-parity failure, which now names the pixel (#9759)",
            "owner items #3436 #8465 #3425",
            "issue #9506",
            "full run on 9db9e0ea9",
            "owner (visual-review/trusted is owner-only)",
        ])
            assert.equal(ref(prose), null, prose);
    });

    it("ends a free-prose wait only at its due time, never on a pull request it mentions (#10171)", () => {
        const l = fresh();
        l.scannedAt = new Date(NOW).toISOString();
        const due = new Date(NOW + HOUR).toISOString();
        const on = "the next NeonLine WebKit render-parity failure, which now names the pixel (#9759)";
        addWait(l, { n: 9739, on, due, why: "intermittent", now: NOW });
        addWait(l, { n: 9083, on: "pull request 8596 (member answers) merging", why: "builds on it", now: NOW });
        addWait(l, { n: 9988, on: "pull request 10090 (x) merging", why: "same file", now: NOW });
        const prs = new Map([
            [9759, { number: 9759, state: "MERGED" }],
            [8596, { number: 8596, state: "OPEN" }],
            [10090, { number: 10090, state: "MERGED" }],
        ]);
        const found = drift(l, { issues: new Map(), prs }, NOW);
        assert.deepEqual(
            found.map((d) => [d.issue, d.detail]),
            [[9988, "#10090 merged"]],
            "the prose wait and the wait on the open pull request stay",
        );
        for (const d of found) applyFix(l, d, NOW);
        const r = ledgerJobs(l, q([9739, "critical"], [9083, "high"]), NOW);
        assert.deepEqual([r.jobs, r.rescan], [[], []], "a live wait holds its issue: no job, no unscanned job");
        assert.deepEqual(
            drift(l, { issues: new Map(), prs }, NOW + 2 * HOUR).map((d) => [d.issue, d.kind]),
            [[9739, "wait-due"]],
            "its due time ends it",
        );
    });

    it("lists live waits nothing but wait --end ends, and import-scan names the issues it skips for a wait", () => {
        const l = fresh();
        addWait(l, { n: 1, on: "owner (figma)", why: "owner", now: NOW });
        addWait(l, { n: 2, on: "#8596", why: "pr", now: NOW });
        addWait(l, { n: 3, on: "a recurrence", due: new Date(NOW + HOUR).toISOString(), why: "due", now: NOW });
        assert.deepEqual(unparsedWaitLines(l), ['waits only wait --end ends: #1 on "owner (figma)"']);
        const r = importScan(l, { builtAt: new Date(NOW).toISOString(), jobs: [{ issues: [2, 4], why: "x" }] }, NOW);
        assert.deepEqual(r.waiting, [2]);
        assert.equal(r.issues, 1);
    });
});

describe("tests never reach GitHub", () => {
    it("refuses the default GraphQL runner, since node was not started with the tool", () => {
        assert.throws(() => fetchAgentPrs(), /gh refused/);
    });
});

describe("workspaceSink", () => {
    const at = "2026-12-01T20:00:00Z";
    const later = Date.parse(at) + 2 * 3_600_000;
    it("names no sink when the owner's files block the merge, whatever conflict lies behind them (#10926)", () => {
        const sync = { at, behindSince: at, behind: 19, ahead: 0, conflict: true, dirtyBlocked: ["design/x.md"] };
        assert.equal(workspaceSink(sync, later), null);
        const v = idleVerdict({
            running: 0,
            slots: { count: 4, held: 0, waitedMs: 0 },
            load: 1,
            cores: 32,
            startable: 0,
            sinks: { workspace: workspaceSink(sync, later) },
        });
        assert.equal(v.reason, "nothing startable");
    });
    it("is a sink on a conflict, or behind master for over an hour", () => {
        assert.match(workspaceSink({ at, behind: 1, conflict: true }, later), /conflicts with master/);
        assert.match(workspaceSink({ at, behind: 3, conflict: false }, later), /^3 commits behind master/);
        assert.equal(workspaceSink({ at, behind: 3, conflict: false }, Date.parse(at)), null);
        assert.equal(workspaceSink(null, later), null);
    });
});
