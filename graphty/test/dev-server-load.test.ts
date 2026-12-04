/**
 * @file What a phone or a remote browser downloads before the graphty app's entry script has run, from the server
 * that `npm run review` starts (issue #11022). The owner opened such links on 5G Safari and from away from home and waited
 * 39 s and 17 s for the entry script: the Vite dev server sent it as about 1,400 separate, uncompressed modules.
 *
 * Starts `npm run review` itself, as servherd does, then reads `/` and follows the entry script's static imports the way
 * a browser does, counting the requests and the bytes on the wire. It asserts the entry arrives compressed and that
 * the whole set fits a slow mobile link: at most MAX_REQUESTS requests and MAX_BYTES bytes. Those are counts, not
 * times, so the test measures the same on any machine.
 *
 * Run with: npx vitest run --project=node test/dev-server-load.test.ts (in graphty/, after the packages it
 * depends on are built; the server builds the app itself).
 */

import { type ChildProcess, spawn } from "node:child_process";
import { get } from "node:http";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

import { afterAll, assert, beforeAll, it } from "vitest";

// The built app's entry reaches about 20 files; the dev server's reached about 1,400.
const MAX_REQUESTS = 60;
// About 3 s at 5G's slow end (10 Mbit/s); the dev server's uncompressed modules were tens of megabytes.
const MAX_BYTES = 4_000_000;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Vite colors its address (bold port) whenever CI is set, even without a terminal.
// eslint-disable-next-line no-control-regex -- matching the terminal's own escape codes
const ANSI = /\u001b\[[0-9;]*m/g;

let server: ChildProcess | undefined;
let origin = "";

/**
 * A free loopback port.
 * @returns the port
 */
function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const probe = createServer();
        probe.once("error", reject);
        probe.listen(0, "127.0.0.1", () => {
            const address = probe.address();
            probe.close(() =>
                typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port")),
            );
        });
    });
}

/**
 * Resolves once a started `npm run review` prints the address it serves.
 * @param child - the started process
 * @param port - the port it was told to use
 * @returns a promise that settles when it serves, or rejects when it exits first
 */
function serving(child: ChildProcess, port: number): Promise<void> {
    return new Promise((resolve, reject) => {
        let log = "";
        const hear = (chunk: Buffer): void => {
            log += chunk.toString().replaceAll(ANSI, "");
            if (log.includes(`:${String(port)}/`)) {
                resolve();
            }
        };
        child.stdout?.on("data", hear);
        child.stderr?.on("data", hear);
        child.once("exit", (code) =>
            reject(new Error(`npm run review exited (${String(code)}) before serving:\n${log}`)),
        );
    });
}

beforeAll(async () => {
    const port = await freePort();
    origin = `http://127.0.0.1:${String(port)}`;
    // Its own process group, so afterAll can end npm, the shell, the build watcher and the server together.
    server = spawn("npm", ["run", "review"], {
        cwd: root,
        env: {
            ...process.env,
            PORT: String(port),
            HOST: "127.0.0.1",
            HTTPS_CERT_PATH: "",
            HTTPS_KEY_PATH: "",
            NO_COLOR: "1",
        },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
    });
    await serving(server, port);
});

afterAll(() => {
    // The whole group: npm, the shell, the build watcher and the server.
    if (server?.pid !== undefined) {
        process.kill(-server.pid, "SIGTERM");
    }
});

/** One file as a browser fetches it. */
interface Fetched {
    body: string;
    wireBytes: number;
    encoding: string | null;
}

/**
 * Fetches a path the way a browser would (compression accepted), counting the bytes on the wire.
 * @param url - the address
 * @returns the decoded body, its size on the wire and its content encoding
 */
function fetchLikeBrowser(url: string): Promise<Fetched> {
    return new Promise((resolve, reject) => {
        get(url, { headers: { "accept-encoding": "gzip, br" } }, (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("error", reject);
            response.on("end", () => {
                if ((response.statusCode ?? 0) >= 400) {
                    reject(new Error(`${String(response.statusCode)} for ${url}`));
                    return;
                }
                const wire = Buffer.concat(chunks);
                const encoding = response.headers["content-encoding"] ?? null;
                const decode = { gzip: gunzipSync, br: brotliDecompressSync }[encoding ?? ""] ?? ((b: Buffer) => b);
                const raw = decode(wire);
                resolve({ body: raw.toString(), wireBytes: wire.byteLength, encoding });
            });
        }).on("error", reject);
    });
}

/**
 * The same-origin script addresses a module imports statically (`import ... from "x"`, `import "x"`, `export ... from`).
 * @param source - the module's source
 * @param base - its address
 * @returns the addresses
 */
function staticImports(source: string, base: string): string[] {
    const found = new Set<string>();
    const pattern = /(?:\bimport|\bexport)\s*(?:[\w*{}\s,$]+?\s*from\s*)?["']([^"']+)["']/g;
    for (const match of source.matchAll(pattern)) {
        const spec = match[1];
        if (spec.startsWith("/") || spec.startsWith(".")) {
            const url = new URL(spec, base);
            if (url.origin === origin) {
                found.add(url.href);
            }
        }
    }
    return [...found];
}

it("sends the entry script compressed and in few enough files and bytes for a phone", async () => {
    const page = await fetchLikeBrowser(`${origin}/`);
    const entries = [...page.body.matchAll(/<script[^>]*type="module"[^>]*src="([^"]+)"/g)].map(
        (m) => new URL(m[1], `${origin}/`).href,
    );
    assert.isNotEmpty(entries, "the page names no module entry script");

    const seen = new Map<string, Fetched>();
    const queue = [...entries];
    while (queue.length > 0 && seen.size <= MAX_REQUESTS) {
        const batch = queue.splice(0, 16).filter((url) => !seen.has(url));
        const got = await Promise.all(batch.map(async (url) => [url, await fetchLikeBrowser(url)] as const));
        for (const [url, file] of got) {
            seen.set(url, file);
            queue.push(...staticImports(file.body, url).filter((next) => !seen.has(next)));
        }
    }

    const bytes = page.wireBytes + [...seen.values()].reduce((sum, file) => sum + file.wireBytes, 0);
    const entry = seen.get(entries[0]);
    console.log(
        `[dev-server-load] ${String(seen.size)} scripts, ${String(bytes)} bytes, entry ${entry?.encoding ?? "uncompressed"}`,
    );
    assert.include(["gzip", "br"], entry?.encoding, "the entry script is not sent compressed");
    assert.isAtMost(seen.size, MAX_REQUESTS, "the entry script pulls in too many separate files");
    assert.isAtMost(bytes, MAX_BYTES, "the entry script and its imports are too many bytes for a phone");
});
