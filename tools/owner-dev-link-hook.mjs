#!/usr/bin/env node
// Claude Code Stop hook, registered in .claude/settings.json: a reply may not hand the owner a link to the graphty
// app's Vite dev server. That server sends the app as about 1,400 separate modules, so any reload of its page takes
// about 15 s over his remote link (17-39 s on 5G Safari), and Safari may reload a background tab at any time. The
// built app (`npm run review`) reloads in under 2 s. Owner, 2026-11-24: "every time I switch away from graphty and
// switch back, it reloads and the reload takes ~15 seconds".
//
// It reads the reply's URLs, looks each port up in servherd's registry, and blocks (decision "block", with the
// reason saying what to do) when the newest server on a port was started in a graphty app folder by the dev command.
// It never blocks a continuation (stop_hook_active), so a reply that must still name the dev server gets through.
//
//   echo '{"last_assistant_message":"..."}' | node tools/owner-dev-link-hook.mjs
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Whether a servherd entry is the graphty app's Vite dev server (not the built review server, nor Storybook).
 * @param entry - a servherd registry entry
 * @returns true for the dev server
 */
export function isGraphtyDevServer(entry) {
    const command = `${entry.command ?? ""} ${entry.resolvedCommand ?? ""}`;
    return (
        basename(entry.cwd ?? "") === "graphty" &&
        /\b(npm run dev|pnpm (run )?dev|vite)\b/.test(command) &&
        !/\b(review|preview|build|storybook)\b/.test(command)
    );
}

/**
 * The hook's answer for one Stop input.
 * @param input - the hook's input
 * @param servers - servherd's registry entries
 * @returns the stdout: empty to allow the stop, or a block decision
 */
export function respond(input, servers) {
    if (!input || input.stop_hook_active) return "";
    const text = String(input.last_assistant_message ?? "");
    for (const match of text.matchAll(/https?:\/\/[\w.-]+:(\d{2,5})\S*/g)) {
        // servherd keeps entries of stopped servers; the newest one on a port is what answers there now.
        const server = servers
            .filter((s) => String(s.port) === match[1])
            .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")))[0];
        if (server && isGraphtyDevServer(server)) {
            return JSON.stringify({
                decision: "block",
                reason:
                    `Your reply gives the owner ${match[0]}, the graphty app's Vite dev server (servherd "${server.name}"). ` +
                    "Each reload of that page takes about 15 s over his link. Start the built app through servherd " +
                    '(command "npm run review", cwd the graphty folder, env PORT={{port}}; tools/README.md, ' +
                    '"Starting Servers") and give him that URL instead.',
            });
        }
    }
    return "";
}

/**
 * servherd's registry entries, or none when it cannot be read.
 * @param file - the registry file
 * @returns the entries
 */
function readServers(file) {
    try {
        const data = JSON.parse(readFileSync(file, "utf8"));
        return Array.isArray(data) ? data : (data.servers ?? []);
    } catch {
        return [];
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    let input = null;
    try {
        input = JSON.parse(readFileSync(0, "utf8"));
    } catch {
        // no input: allow
    }
    const registry = process.env.SERVHERD_REGISTRY ?? `${homedir()}/.servherd/registry.json`;
    process.stdout.write(respond(input, readServers(registry)));
}
