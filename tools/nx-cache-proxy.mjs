// A local proxy between nx and its self-hosted remote cache (tools/nx-cache-worker/) that gives every request
// a time limit. nx 22's cache client (packages/nx/src/native/cache/http_remote_cache.rs) builds its HTTP client
// with no timeout and fails the task on a request error, so one stalled GET or PUT hung a master Build job until
// its 12-minute limit (issue #4193). Here a stall becomes what nx already treats as harmless: a GET that stalls
// answers 404 (a miss: nx builds the task itself) and a PUT that stalls answers 403 (nx skips the store). The same
// goes for a 429 (the Worker's daily cap, tools/nx-cache-worker/src/cap.js) or a 5xx: nx fails the task on either,
// so they become a miss or a refused store, once, with no retry.
//
// Usage: node tools/nx-cache-proxy.mjs <upstream url>. Prints its own URL on one line on stdout, then serves
// until it is killed (in CI, at the end of the job). Log lines go to stderr.
// NX_CACHE_PROXY_TIMEOUT_MS (default 20000): the longest wait for the upstream's headers, for each chunk
// of a GET's body, and for a whole PUT.
// NX_CACHE_PROXY_TOTAL_MS (default 120000): the longest a whole GET may take, so a body that trickles in (a chunk
// inside every per-chunk limit, but never finishing) becomes a miss instead of holding the nx task (#11524).

import { createServer } from "node:http";

const upstream = process.argv[2]?.replace(/\/$/, "");
if (!upstream) {
    console.error("usage: node tools/nx-cache-proxy.mjs <upstream url>");
    process.exit(2);
}
const limit = Number(process.env.NX_CACHE_PROXY_TIMEOUT_MS) || 20000;
const totalLimit = Number(process.env.NX_CACHE_PROXY_TOTAL_MS) || 120000;
const log = (line) => console.error(`${new Date().toISOString()} ${line}`);

const readAll = async (stream) => {
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
};

/**
 * Reads a fetch response's body, aborting when no chunk arrives within the limit.
 * @param response the upstream response
 * @param controller the request's abort controller
 * @returns the body
 */
async function readBody(response, controller) {
    const chunks = [];
    const reader = response.body.getReader();
    for (;;) {
        const timer = setTimeout(() => controller.abort(), limit);
        const { done, value } = await reader.read().finally(() => clearTimeout(timer));
        if (done) return Buffer.concat(chunks);
        chunks.push(value);
    }
}

/**
 * Forwards one request upstream within the time limits.
 * @param req the request from nx
 * @returns the status and body to answer nx with
 */
async function forward(req) {
    const controller = new AbortController();
    const put = req.method === "PUT";
    // A PUT is limited as a whole; a GET until its headers, then per body chunk, and as a whole by totalLimit.
    const timer = setTimeout(() => controller.abort(), limit);
    let overTotal = false;
    const totalTimer = put
        ? undefined
        : setTimeout(() => {
              overTotal = true;
              controller.abort();
          }, totalLimit);
    try {
        // Inside the try: nx resetting a PUT mid-body rejects here, and uncaught that ended the proxy (#9560).
        const body = put ? await readAll(req) : undefined;
        const response = await fetch(upstream + req.url, {
            method: req.method,
            headers: { authorization: req.headers.authorization ?? "", "content-type": "application/octet-stream" },
            body,
            signal: controller.signal,
        });
        if (!put) clearTimeout(timer);
        const answer = await readBody(response, controller);
        if (response.status === 429 || response.status >= 500) {
            log(`${req.method} ${req.url}: upstream answered ${response.status}`);
            return { status: put ? 403 : 404, body: answer };
        }
        return { status: response.status, body: answer };
    } catch (error) {
        let why = error.name === "AbortError" ? `no answer in ${limit} ms` : error.message;
        if (overTotal) why = `not finished in ${totalLimit} ms`;
        log(`${req.method} ${req.url}: ${why}`);
        return { status: put ? 403 : 404, body: Buffer.from("nx-cache-proxy: upstream stalled or failed") };
    } finally {
        clearTimeout(timer);
        clearTimeout(totalTimer);
    }
}

// Every answer closes its connection: nx's client pools connections, and a request it sends on one this server is
// closing as idle (Node's 5 s keep-alive) fails with the same "error sending request" that fails the task.
const server = createServer(async (req, res) => {
    const { status, body } = await forward(req);
    if (status !== 200 && status !== 404) log(`${req.method} ${req.url}: ${status}`);
    if (!res.destroyed)
        res.writeHead(status, { "content-type": "application/octet-stream", connection: "close" }).end(body);
});
// A dead proxy fails every later nx task in the job, so no error may end it: log it and keep serving.
process.on("uncaughtException", (error) => log(`uncaught: ${error.stack ?? error}`));
server.listen(0, "127.0.0.1", () => console.log(`http://127.0.0.1:${server.address().port}`));
