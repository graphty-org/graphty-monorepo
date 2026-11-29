// Tests of tools/worktree-cleanup.mjs on throwaway repositories: a bare "origin" and a main checkout
// whose finished worktrees are removed or kept.
//
//   node tools/worktree-cleanup.test.mjs   (part of pnpm run test:ci-workflows)
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";

import { isolateGit } from "./isolated-git-env.mjs";
import { cleanup, closedPulls, KEEP } from "./worktree-cleanup.mjs";

isolateGit();

let tmp;
let root;
let home;
const children = [];

function git(cwd, ...args) {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
}

function put(path, data) {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, data);
}

beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "worktree-cleanup-"));
    root = join(tmp, "root");
    home = join(tmp, "home");
    mkdirSync(home);
    git(tmp, "init", "-q", "--bare", "-b", "master", "remote.git");
    git(tmp, "clone", "-q", join(tmp, "remote.git"), "root");
    put(join(root, "README"), "r\n");
    put(join(root, ".gitignore"), "node_modules/\ntmp/\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "init");
    git(root, "push", "-q", "origin", "master");
});

after(() => {
    for (const c of children) process.kill(-c.pid, "SIGKILL");
    rmSync(tmp, { recursive: true, force: true });
});

const dir = (name) => join(root, ".worktrees", name);

/**
 * A worktree on a new branch with one commit, merged into master with a merge commit and pushed.
 * @param name the branch and directory name
 * @returns the worktree
 */
function mergedTree(name) {
    const d = dir(name);
    git(root, "worktree", "add", "-q", "-b", name, d, "master");
    put(join(d, `${name}.txt`), "work\n");
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", `feat: ${name}`);
    git(root, "merge", "-q", "--no-ff", "--no-edit", name);
    git(root, "push", "-q", "origin", "master");
    return d;
}

/**
 * A worktree on a new branch pushed to origin with no commits of its own, as tools/worktree-new.sh leaves it.
 * @param name the branch and directory name
 * @returns the worktree
 */
function fresh(name) {
    const d = dir(name);
    git(root, "worktree", "add", "-q", "-b", name, d, "master");
    git(d, "push", "-q", "-u", "origin", name);
    return d;
}

const noClosed = () => new Map();
const pass = (o = {}) =>
    cleanup({ root, apply: true, max: 50, recentHours: 0, home, log: () => {}, closedPulls: noClosed, ...o });

/**
 * A worktree on a new branch with one commit, pushed to origin and never merged.
 * @param name the branch and directory name
 * @returns the worktree
 */
function pushedTree(name) {
    const d = dir(name);
    git(root, "worktree", "add", "-q", "-b", name, d, "master");
    put(join(d, `${name}.txt`), "work\n");
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", `feat: ${name}`);
    git(d, "push", "-q", "-u", "origin", name);
    return d;
}

describe("worktree-cleanup", () => {
    it("removes a clean merged worktree, keeps its ignored tmp/ and deletes its merged branch", () => {
        const d = mergedTree("done");
        put(join(d, "node_modules/x.js"), "rebuildable\n");
        put(join(d, "tmp/notes.txt"), "scratch\n");
        const r = pass();
        assert.deepEqual(r.removed, [d]);
        assert.equal(existsSync(d), false);
        assert.equal(git(root, "branch", "--list", "done"), "");
        assert.equal(readFileSync(join(root, "tmp/worktree-tmp/done/notes.txt"), "utf8"), "scratch\n");
        assert.match(readFileSync(join(root, "tmp/worktree-cleanup/log.jsonl"), "utf8"), /"worktree-removed"/);
    });

    it("removes a detached worktree at a commit already in master", () => {
        const d = dir("scratch");
        git(root, "worktree", "add", "-q", "--detach", d, "master");
        assert.deepEqual(pass().removed, [d]);
    });

    it("leaves alone a branch that is neither merged nor gone", () => {
        const open = dir("open");
        git(root, "worktree", "add", "-q", "-b", "open", open, "master");
        put(join(open, "x.txt"), "x\n");
        git(open, "add", "-A");
        git(open, "commit", "-q", "-m", "feat: open");
        git(open, "push", "-q", "origin", "open");
        const r = pass();
        assert.deepEqual(r.removed, []);
        assert.deepEqual(r.kept, {});
        assert.match(r.text, /1 not finished/);
    });

    // 2026-11-29: 175 worktrees made by worktree-new.sh, pushed and never committed to were kept forever.
    it("removes a clean worktree with no commits of its own, pushed and never committed to", () => {
        const d = fresh("fresh");
        put(join(d, "node_modules/x.js"), "ignored output\n");
        const r = pass();
        assert.deepEqual(r.removed, [d]);
        assert.equal(git(root, "branch", "--list", "fresh"), "");
    });

    it("keeps a worktree with no commits of its own and an untracked file", () => {
        const d = fresh("fresh");
        put(join(d, "notes.txt"), "mine\n");
        assert.deepEqual(pass().kept, { [KEEP.dirty]: 1 });
        assert.equal(existsSync(join(d, "notes.txt")), true);
    });

    // 2026-11-29: 28 taken markers of dead sessions held about 89 GB.
    it("a dead session's taken marker no longer keeps a finished worktree; a live one's still does", () => {
        const dead = fresh("dead");
        const live = mergedTree("live");
        const start = readFileSync("/proc/self/stat", "utf8").split(") ")[1].split(" ")[19];
        const session = { sessionId: "s-live", pid: process.pid, procStart: start };
        put(join(home, ".claude/sessions/1.json"), JSON.stringify(session));
        put(
            join(home, ".claude/sessions/2.json"),
            JSON.stringify({ sessionId: "s-dead", pid: process.pid, procStart: "1" }),
        );
        const marker = (s, b) => `pipeline-round: taken by session ${s}, branch ${b}, worktree .worktrees/${b} -- why`;
        put(
            join(root, "tmp/issue-round/state.json"),
            JSON.stringify({ m: [marker("s-dead", "dead"), marker("s-live", "live")] }),
        );
        const r = pass();
        assert.deepEqual(r.removed, [dead]);
        assert.deepEqual(r.kept, { [KEEP.held]: 1 });
        assert.equal(existsSync(live), true);
    });

    it("keeps a merged worktree with untracked files", () => {
        const d = mergedTree("dirty");
        put(join(d, "notes.txt"), "mine\n");
        assert.deepEqual(pass().kept, { [KEEP.dirty]: 1 });
        assert.equal(existsSync(join(d, "notes.txt")), true);
    });

    it("keeps a worktree whose branch is gone from origin but has a commit no remote has", () => {
        const d = dir("gone");
        git(root, "worktree", "add", "-q", "-b", "gone", d, "master");
        put(join(d, "a.txt"), "a\n");
        git(d, "add", "-A");
        git(d, "commit", "-q", "-m", "feat: pushed");
        git(d, "push", "-q", "-u", "origin", "gone");
        put(join(d, "b.txt"), "b\n");
        git(d, "add", "-A");
        git(d, "commit", "-q", "-m", "feat: never pushed");
        git(root, "push", "-q", "origin", "--delete", "gone");
        assert.deepEqual(pass().kept, { [KEEP.unpushed]: 1 });
        assert.equal(existsSync(d), true);
    });

    it("keeps a worktree a live process has its cwd in", () => {
        const d = mergedTree("busy");
        children.push(spawn("sleep", ["600"], { cwd: d, detached: true, stdio: "ignore" }));
        assert.deepEqual(pass().kept, { [KEEP.process]: 1 });
    });

    it("keeps a live tool's worktree, a servherd server's cwd, a locked one and a taken branch", () => {
        mergedTree("tool");
        const served = mergedTree("served");
        const locked = mergedTree("locked");
        mergedTree("taken");
        git(root, "worktree", "lock", locked);
        put(join(root, "tools/live-tools.json"), JSON.stringify({ t: { worktree: ".worktrees/tool" } }));
        put(join(home, ".servherd/pm2/pids/servherd-up-3.pid"), String(process.pid));
        const servers = [{ cwd: join(served, "pkg"), pm2Name: "servherd-up" }];
        put(join(home, ".servherd/registry.json"), JSON.stringify({ servers }));
        const start = readFileSync("/proc/self/stat", "utf8").split(") ")[1].split(" ")[19];
        put(
            join(home, ".claude/sessions/1.json"),
            JSON.stringify({ sessionId: "x", pid: process.pid, procStart: start }),
        );
        put(join(root, "tmp/pipeline-round/state.json"), '{"m":"taken by session x, branch taken, worktree w"}');
        const r = pass();
        assert.deepEqual(r.removed, []);
        assert.deepEqual(r.kept, { [KEEP.tool]: 2, [KEEP.locked]: 1, [KEEP.held]: 1 });
    });

    it("removes a stopped servherd server's worktree (no pid file, or a dead pid)", () => {
        const stopped = mergedTree("stopped");
        const crashed = mergedTree("crashed");
        const dead = spawnSync("true").pid;
        put(join(home, ".servherd/pm2/pids/servherd-crashed-4.pid"), String(dead));
        // A live pid under a longer name that shares the prefix does not make "servherd-stopped" online.
        put(join(home, ".servherd/pm2/pids/servherd-stopped-2-5.pid"), String(process.pid));
        const servers = [
            { cwd: stopped, pm2Name: "servherd-stopped" },
            { cwd: crashed, pm2Name: "servherd-crashed" },
        ];
        put(join(home, ".servherd/registry.json"), JSON.stringify({ servers }));
        assert.deepEqual(pass().removed.sort(), [crashed, stopped]);
    });

    it("removes a worktree whose branch tracks a file under tmp/, keeping that file with the moved tmp/", () => {
        put(join(root, "tmp/stage/proof.md"), "proof\n");
        git(root, "add", "-f", "tmp/stage/proof.md");
        git(root, "commit", "-q", "-m", "docs: proof by mistake");
        git(root, "push", "-q", "origin", "master");
        const d = mergedTree("tracked-tmp");
        put(join(d, "tmp/notes.txt"), "scratch\n");
        const r = pass();
        assert.deepEqual(r.removed, [d]);
        assert.equal(existsSync(d), false);
        assert.equal(readFileSync(join(root, "tmp/worktree-tmp/tracked-tmp/stage/proof.md"), "utf8"), "proof\n");
        assert.equal(readFileSync(join(root, "tmp/worktree-tmp/tracked-tmp/notes.txt"), "utf8"), "scratch\n");
    });

    it("keeps a worktree with a tracked tmp/ file and a real edit, and never forces it", () => {
        put(join(root, "tmp/stage/proof.md"), "proof\n");
        git(root, "add", "-f", "tmp/stage/proof.md");
        git(root, "commit", "-q", "-m", "docs: proof by mistake");
        git(root, "push", "-q", "origin", "master");
        const d = mergedTree("edited");
        put(join(d, "README"), "edited\n");
        assert.deepEqual(pass().kept, { [KEEP.dirty]: 1 });
        assert.equal(readFileSync(join(d, "README"), "utf8"), "edited\n");
        assert.equal(existsSync(join(d, "tmp/stage/proof.md")), true);
    });

    it("removes a worktree whose only untracked output is ignored by master's newer .gitignore", () => {
        const d = mergedTree("old-ignores");
        put(join(root, ".gitignore"), "node_modules/\ntmp/\n.reports/\n");
        git(root, "commit", "-q", "-am", "chore: ignore reports");
        git(root, "push", "-q", "origin", "master");
        put(join(d, ".reports/r.json"), "{}\n");
        assert.match(git(d, "status", "--porcelain"), /\?\? \.reports\//);
        assert.deepEqual(pass().removed, [d]);
    });

    it("keeps a worktree with untracked files neither its branch nor master ignores", () => {
        const d = mergedTree("both-see");
        put(join(root, ".gitignore"), "node_modules/\ntmp/\n.reports/\n");
        git(root, "commit", "-q", "-am", "chore: ignore reports");
        git(root, "push", "-q", "origin", "master");
        put(join(d, ".reports/r.json"), "{}\n");
        put(join(d, "mine.txt"), "mine\n");
        const r = pass();
        assert.deepEqual(r.kept, { [KEEP.dirty]: 1 });
        assert.deepEqual(
            r.keptTrees.map((t) => [t.dir, t.why]),
            [[d, KEEP.dirty]],
        );
    });

    it("keeps a worktree with recent git activity", () => {
        mergedTree("recent");
        assert.deepEqual(pass({ recentHours: 3 }).kept, { [KEEP.recent]: 1 });
    });

    it("removes at most max a run and in a dry run removes nothing", () => {
        const dirs = ["c1", "c2", "c3"].map(mergedTree);
        const dry = pass({ apply: false });
        assert.deepEqual(dry.would, dirs);
        assert.deepEqual(
            dry.wouldTrees.map((t) => t.finished),
            ["merged", "merged", "merged"],
        );
        assert.equal(
            dirs.every((d) => existsSync(d)),
            true,
        );
        const r = pass({ max: 2 });
        assert.deepEqual(r.removed, dirs.slice(0, 2));
        assert.equal(r.waiting, 1);
        assert.match(r.text, /1 more wait for the next run/);
    });

    it("removes a worktree whose newest pull request was closed unmerged, and the branch stays on origin", () => {
        const d = pushedTree("closed");
        pushedTree("still-open");
        const asked = [];
        const r = pass({
            closedPulls: (branches) => {
                asked.push(branches);
                return new Map([["closed", 7]]);
            },
        });
        assert.deepEqual(asked, [["closed", "still-open"]]);
        assert.deepEqual(r.removed, [d]);
        assert.equal(git(root, "ls-remote", "--heads", "origin", "closed").endsWith("refs/heads/closed"), true);
        assert.match(r.text, /1 not finished, 1 finished/);
    });

    it("keeps a closed-unmerged worktree that fails a safety check: unpushed commits or untracked files", () => {
        const ahead = pushedTree("closed-ahead");
        put(join(ahead, "late.txt"), "late\n");
        git(ahead, "add", "-A");
        git(ahead, "commit", "-q", "-m", "feat: after the close");
        const dirty = pushedTree("closed-dirty");
        put(join(dirty, "notes.txt"), "mine\n");
        const closed = () =>
            new Map([
                ["closed-ahead", 1],
                ["closed-dirty", 2],
            ]);
        const dry = pass({ apply: false, closedPulls: closed });
        assert.deepEqual(dry.would, []);
        assert.deepEqual(dry.kept, { [KEEP.unpushed]: 1, [KEEP.dirty]: 1 });
        assert.deepEqual(
            dry.keptTrees.map((t) => t.finished),
            ["pull request #1 closed without merging", "pull request #2 closed without merging"],
        );
    });

    it("asks GitHub once for every branch and reads only a CLOSED newest pull request as finished", () => {
        const bin = join(tmp, "bin");
        const argsFile = join(tmp, "gh-args");
        put(
            join(bin, "gh"),
            `#!/bin/sh\nprintf '%s\\n' "$@" >> "${argsFile}"\necho '{"data":{"repository":{"b0":{"nodes":[{"number":5,"state":"CLOSED"}]},"b1":{"nodes":[{"number":6,"state":"MERGED"}]},"b2":{"nodes":[]}}}}'\n`,
        );
        chmodSync(join(bin, "gh"), 0o755);
        const path = process.env.PATH;
        process.env.PATH = `${bin}:${path}`;
        try {
            assert.deepEqual([...closedPulls(["a", "b/c", "d"], root)], [["a", 5]]);
            assert.deepEqual(closedPulls([], root), new Map());
        } finally {
            process.env.PATH = path;
        }
        const args = readFileSync(argsFile, "utf8");
        assert.equal(args.match(/^graphql$/gm).length, 1);
        assert.match(args, /^b1=b\/c$/m);
        put(join(bin, "gh"), "#!/bin/sh\nexit 1\n");
        process.env.PATH = `${bin}:${path}`;
        try {
            assert.deepEqual(closedPulls(["a"], root), new Map());
        } finally {
            process.env.PATH = path;
        }
    });
});
