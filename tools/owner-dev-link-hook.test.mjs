// node --test tools/owner-dev-link-hook.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("owner-dev-link-hook.mjs", import.meta.url));
const APP = "/home/me/repo/.worktrees/fix-x/graphty";
// Commands servherd's registry really holds for the graphty app folder.
const SERVERS = [
    {
        name: "app-dev",
        port: 9301,
        cwd: APP,
        command: "env HTTPS_CERT_PATH={{httpsCert}} HTTPS_KEY_PATH={{httpsKey}} npm run dev",
        createdAt: "2026-11-01T00:00:00Z",
    },
    {
        name: "app-vite",
        port: 9302,
        cwd: APP,
        command: "pnpm exec vite --port {{port}} --strictPort --host",
        createdAt: "2026-11-01T00:00:00Z",
    },
    { name: "app-review", port: 9303, cwd: APP, command: "npm run review", createdAt: "2026-11-01T00:00:00Z" },
    {
        name: "app-preview",
        port: 9304,
        cwd: APP,
        command: "npx vite preview --port {{port}} --strictPort --host 0.0.0.0",
        createdAt: "2026-11-01T00:00:00Z",
    },
    {
        name: "app-storybook",
        port: 9305,
        cwd: APP,
        command: "env HTTPS_CERT_PATH={{httpsCert}} HTTPS_KEY_PATH={{httpsKey}} npm run storybook",
        createdAt: "2026-11-01T00:00:00Z",
    },
    {
        name: "element-dev",
        port: 9306,
        cwd: "/home/me/repo/graphty-element",
        command: "npm run dev",
        createdAt: "2026-11-01T00:00:00Z",
    },
    // An old dev server's entry, its port now held by a review server.
    { name: "old-dev", port: 9307, cwd: APP, command: "npm run dev", createdAt: "2026-10-01T00:00:00Z" },
    {
        name: "new-review",
        port: 9307,
        cwd: APP,
        command: "bash scripts/serve-review.sh",
        createdAt: "2026-11-20T00:00:00Z",
    },
];

/**
 * Runs the hook as Claude Code does, with a registry file holding SERVERS.
 * @param input - the Stop hook's input
 * @returns the hook's stdout
 */
function run(input) {
    const registry = join(mkdtempSync(join(tmpdir(), "dev-link-")), "registry.json");
    writeFileSync(registry, JSON.stringify({ servers: SERVERS }));
    return execFileSync("node", [HOOK], {
        input: JSON.stringify(input),
        env: { ...process.env, SERVHERD_REGISTRY: registry },
        encoding: "utf8",
    });
}

for (const url of ["https://dev.ato.ms:9301/?project=x", "http://localhost:9302/"]) {
    test(`blocks a reply that gives the owner the graphty dev server (${url})`, () => {
        const out = JSON.parse(run({ last_assistant_message: `Done. Open ${url} to review.` }));
        assert.equal(out.decision, "block");
        assert.match(out.reason, /npm run review/);
    });
}

for (const port of [9303, 9304, 9305, 9306, 9307, 9999]) {
    test(`allows a link to anything but the graphty dev server (port ${port})`, () => {
        assert.equal(run({ last_assistant_message: `Open https://dev.ato.ms:${port}/ to review.` }), "");
    });
}

test("allows the reply on the second try and a reply with no link", () => {
    assert.equal(run({ last_assistant_message: "See https://dev.ato.ms:9301/", stop_hook_active: true }), "");
    assert.equal(run({ last_assistant_message: "Nothing to open." }), "");
});
