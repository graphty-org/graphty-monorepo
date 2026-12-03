// tools/setup-pnpm-retry.sh: retries installing pnpm only on a network error, never on a real one (#11219).
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./setup-pnpm-retry.sh", import.meta.url));
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

// a fake npm that prints the next of `outputs` each call (exit 1 when it starts with "npm error")
function run(outputs) {
    const dir = mkdtempSync(join(tmpdir(), "setup-pnpm-retry-"));
    dirs.push(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ packageManager: "pnpm@10.34.5" }));
    writeFileSync(join(dir, "outputs.json"), JSON.stringify(outputs));
    writeFileSync(join(dir, "calls"), "");
    const bin = join(dir, "bin");
    const npm = `#!/usr/bin/env node
const fs = require("fs");
const calls = fs.readFileSync(${JSON.stringify(join(dir, "calls"))}, "utf8").length;
fs.appendFileSync(${JSON.stringify(join(dir, "calls"))}, "x");
const out = JSON.parse(fs.readFileSync(${JSON.stringify(join(dir, "outputs.json"))}, "utf8"))[calls];
console.log(process.argv.slice(2).join(" ") + "\\n" + out);
process.exit(out.startsWith("npm error") ? 1 : 0);
`;
    mkdirSync(bin);
    writeFileSync(join(bin, "npm"), npm);
    chmodSync(join(bin, "npm"), 0o755);
    const githubPath = join(dir, "github_path");
    writeFileSync(githubPath, "");
    const r = spawnSync("bash", [script], {
        cwd: dir,
        encoding: "utf8",
        env: {
            ...process.env,
            PATH: `${bin}${delimiter}${process.env.PATH}`,
            RUNNER_TEMP: dir,
            GITHUB_PATH: githubPath,
            SETUP_PNPM_DELAY: "0",
        },
    });
    return {
        status: r.status,
        out: r.stdout + r.stderr,
        calls: readFileSync(join(dir, "calls"), "utf8").length,
        path: readFileSync(githubPath, "utf8"),
    };
}

test("a registry timeout is tried again, and the second try puts pnpm on PATH", () => {
    const r = run(["npm error code EIDLETIMEOUT", "added 1 package"]);
    assert.equal(r.status, 0, r.out);
    assert.equal(r.calls, 2);
    assert.match(r.out, /pnpm@10\.34\.5/);
    assert.match(r.path, /setup-pnpm-retry\/node_modules\/\.bin\n$/);
});

test("a real error fails at once, without a retry", () => {
    const r = run(["npm error code E404", "added 1 package"]);
    assert.equal(r.status, 1, r.out);
    assert.equal(r.calls, 1);
    assert.match(r.out, /not on a network error/);
    assert.equal(r.path, "");
});

test("network errors on every try fail after the bounded number of tries", () => {
    const r = run(["npm error network read ETIMEDOUT", "npm error code ECONNRESET", "added 1 package"]);
    assert.equal(r.status, 1, r.out);
    assert.equal(r.calls, 2);
    assert.equal(r.path, "");
});
