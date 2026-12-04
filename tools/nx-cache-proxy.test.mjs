// tools/nx-cache-proxy.mjs: a stalled cache request must end as what nx treats as harmless (a GET miss, a PUT
// refused), never hang the build (#4193); an answering cache passes through unchanged.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { after, before, describe, it } from "node:test";

describe("nx-cache-proxy", () => {
    let upstream;
    const proxies = [];
    // Answering requests go through a proxy with its own limit: a short one raced them on a loaded machine and
    // answered a hit as a miss. Only a stall, which the upstream below never ends, meets the short limit.
    let url;
    let stallingUrl;
    let tricklingUrl;
    const stalled = [];

    before(async () => {
        upstream = createServer((req, res) => {
            const hash = req.url.split("/").pop();
            if (hash === "stall-headers") return stalled.push(res);
            if (hash === "stall-body") {
                res.writeHead(200).write("part");
                return stalled.push(res);
            }
            if (hash === "trickle-body") {
                // A chunk every 50 ms, well inside the per-chunk limit, never ending.
                res.writeHead(200);
                const drip = setInterval(() => res.write("."), 50);
                res.on("close", () => clearInterval(drip));
                return stalled.push(res);
            }
            if (hash === "capped") return res.writeHead(429).end("daily REQUESTS cap reached");
            if (hash === "broken") return res.writeHead(502).end();
            if (hash === "reset-body") {
                res.writeHead(200).write("part");
                return res.destroy();
            }
            if (req.method === "PUT") {
                if (req.headers.authorization !== "Bearer w") return res.writeHead(403).end();
                return req.resume().on("end", () => res.writeHead(200).end("stored"));
            }
            if (hash === "hit") return res.writeHead(200).end("tarball bytes");
            if (req.headers.authorization !== "Bearer r") return res.writeHead(401).end();
            res.writeHead(404).end();
        }).listen(0, "127.0.0.1");
        await once(upstream, "listening");
        const startProxy = async (env) => {
            const proxy = spawn(
                process.execPath,
                [
                    new URL("nx-cache-proxy.mjs", import.meta.url).pathname,
                    `http://127.0.0.1:${upstream.address().port}/`,
                ],
                { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "ignore"] },
            );
            proxies.push(proxy);
            const [line] = await once(proxy.stdout, "data");
            return line.toString().trim();
        };
        url = await startProxy({ NX_CACHE_PROXY_TIMEOUT_MS: undefined });
        stallingUrl = await startProxy({ NX_CACHE_PROXY_TIMEOUT_MS: "300" });
        tricklingUrl = await startProxy({ NX_CACHE_PROXY_TIMEOUT_MS: undefined, NX_CACHE_PROXY_TOTAL_MS: "500" });
    });

    after(() => {
        for (const proxy of proxies) proxy.kill();
        for (const res of stalled) res.destroy();
        upstream.close();
    });

    const get = (hash, token = "r", via = url) =>
        fetch(`${via}/v1/cache/${hash}`, { headers: { authorization: `Bearer ${token}` } });

    it("passes a hit, a miss and a refused token through", async () => {
        const hit = await get("hit");
        assert.equal(hit.status, 200);
        assert.equal(await hit.text(), "tarball bytes");
        assert.equal((await get("missing")).status, 404);
        assert.equal((await get("missing", "nope")).status, 401);
    });

    it("answers a GET whose headers never come as a miss", async () => {
        assert.equal((await get("stall-headers", "r", stallingUrl)).status, 404);
    });

    it("answers a GET whose body stops as a miss, not a truncated hit", async () => {
        assert.equal((await get("stall-body", "r", stallingUrl)).status, 404);
    });

    it("answers a GET whose body trickles past the total limit as a miss (#11524)", async () => {
        assert.equal((await get("trickle-body", "r", tricklingUrl)).status, 404);
    });

    it("stores a PUT, and answers a stalled one as refused so nx skips the store", async () => {
        const put = (hash, token, via = url) =>
            fetch(`${via}/v1/cache/${hash}`, {
                method: "PUT",
                body: "x",
                headers: { authorization: `Bearer ${token}` },
            });
        assert.equal((await put("new", "w")).status, 200);
        assert.equal((await put("new", "r")).status, 403);
        assert.equal((await put("stall-headers", "w", stallingUrl)).status, 403);
    });

    it("answers the Worker's daily cap (429) and a 5xx as a miss for a GET and a refused store for a PUT", async () => {
        assert.equal((await get("capped")).status, 404);
        assert.equal((await get("broken")).status, 404);
        const put = await fetch(`${url}/v1/cache/capped`, {
            method: "PUT",
            body: "x",
            headers: { authorization: "Bearer w" },
        });
        assert.equal(put.status, 403);
    });

    it("answers a GET whose upstream resets mid-body as a miss, on a connection it then closes", async () => {
        const reset = await get("reset-body");
        assert.equal(reset.status, 404);
        assert.equal(reset.headers.get("connection"), "close");
    });

    it("keeps serving after nx resets a PUT mid-body (#9560)", async () => {
        const { hostname, port } = new URL(url);
        // 100-continue: the proxy is reading this PUT's body once it says continue; the reset comes mid-body.
        const put = request({
            hostname,
            port,
            path: "/v1/cache/half",
            method: "PUT",
            headers: { "content-length": 100, expect: "100-continue" },
        });
        const closed = new Promise((resolve) => put.on("error", resolve));
        await once(put, "continue");
        put.write("half");
        put.destroy();
        await closed;
        assert.equal((await get("hit")).status, 200);
    });
});
