/**
 * W286 Security Review and Deployment of an Embedded Graph: a security reviewer confirms the product
 * runs under a strict Content-Security-Policy with the network cut off: a 50,000-node file loads and
 * draws, no request leaves the app's origin, and the GPU status is reported.
 *
 * Preparing (harness configuration, before the page loads): every request is routed; the app's
 * document gets a strict Content-Security-Policy header (no other origin, no evaluated script, inline
 * script only by its hash), and every request outside the app's origin is aborted and logged, so nothing reaches a
 * CDN. The page is then loaded again under that policy, and the base open is the 50,000-node file.
 * The data is design/ui/studio/tool/files/staff-50k.graphml, written by big-50k.py beside it, which
 * this test runs when the file is missing (git ignores it).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W286.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";

import { fileOf } from "../fixtures/prepared-state.mjs";

/**
 * The policy: nothing from another origin, no evaluated script, and inline script only by hash. The
 * app's page boots from two inline scripts (its loading screen), which a deployment that serves a
 * strict policy allows by their hashes, as this does.
 * @param scriptHashes the 'sha256-...' sources of the page's inline scripts
 * @returns the header's value
 */
const policy = (scriptHashes) =>
    [
        "default-src 'self'",
        `script-src 'self' 'wasm-unsafe-eval' ${scriptHashes.join(" ")}`,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        "worker-src 'self' blob:",
        "connect-src 'self' data: blob:",
        "object-src 'none'",
        "base-uri 'self'",
    ].join("; ");

/**
 * The hash sources of a page's inline scripts (not a script with src, not a JSON data block).
 * @param html the page
 * @returns one 'sha256-...' source per inline script
 */
const inlineScriptHashes = (html) =>
    [...html.matchAll(/<script(?![^>]*\bsrc=)(?![^>]*application\/json)[^>]*>([\s\S]*?)<\/script>/g)].map(
        ([, body]) => `'sha256-${createHash("sha256").update(body).digest("base64")}'`,
    );

// what the harness saw, read by the checks (Node side)
const aborted = [];
const violations = [];

export default {
    id: "W286",
    name: "Security Review and Deployment of an Embedded Graph",
    data: "design/ui/studio/tool/files/staff-50k.graphml under a strict CSP, offline",

    async prepare(p) {
        if (!existsSync(fileOf("staff-50k.graphml")))
            execFileSync("/usr/bin/python3", [fileOf("big-50k.py")], { stdio: "inherit" });
        aborted.length = 0;
        violations.length = 0;
        const origin = new URL(p.page.url()).origin;
        await p.page.route("**/*", async (route) => {
            const request = route.request();
            if (new URL(request.url()).origin !== origin) {
                aborted.push(request.url());
                return route.abort("internetdisconnected");
            }
            if (request.resourceType() !== "document") return route.continue();
            const response = await route.fetch();
            const body = await response.text();
            return route.fulfill({
                response,
                body,
                headers: { ...response.headers(), "content-security-policy": policy(inlineScriptHashes(body)) },
            });
        });
        p.page.on("console", (message) => {
            if (/Content Security Policy|Refused to/i.test(message.text())) violations.push(message.text());
        });
        await p.page.reload();
        await p.openFile("staff-50k.graphml");
    },

    async walk(u) {
        await u.step("1. Read whether WebGPU or workers were refused under the policy", async () => {
            // the open either holds (the status bar's WebGPU chip shows) or the app goes back to the start
            // page with the reason in an alert
            const chip = u.page.getByText(/^WebGPU: (enabled|disabled)$/);
            const refused = u.page.getByRole("alert").filter({ hasText: /could not be read/ });
            await chip.or(refused).first().waitFor();
            if (await refused.isVisible()) throw new Error(`the open failed: ${await refused.innerText()}`);
        });
    },

    checks: {
        "the status chip matches the element's acceleration status": async (g) => {
            const chip = (await g.page.getByText(/^WebGPU: (enabled|disabled)$/).innerText()).trim();
            const state = await g.session((s) => s.capabilities.acceleration.state);
            assert.equal(
                chip,
                ["active", "idle"].includes(state) ? "WebGPU: enabled" : "WebGPU: disabled",
                `state ${state}`,
            );
        },
        "the 50,000 nodes are loaded and drawn": async (g) => {
            const { nodes, placed } = await g.session((s) => ({
                nodes: s.data.nodes().length,
                placed: s.data.nodes().filter((n) => Number.isFinite(s.positions.get(n.id)?.x)).length,
            }));
            assert.equal(nodes, 50000);
            assert.equal(placed, 50000);
        },
        "no request left the app's origin": async () => assert.deepEqual(aborted, []),
        "the policy refused nothing the app needs": async () => assert.deepEqual(violations, []),
    },

    pending: [],
    knownBugs: [
        {
            step: "1. Read whether WebGPU or workers were refused under the policy",
            bug: 11468,
        },
    ],
};
