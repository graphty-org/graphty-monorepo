import { randomUUID } from "node:crypto";

import type { HotPayload, Plugin } from "vite";

/** Where the dev server answers with its run's id and the messages it sent after a given one. */
const STATE = "@graphty/dev-state";
/** Where each message carries its number, so a page knows which ones it has seen. */
const SEQ = "__graphtySeq";
/** How many sent messages the server keeps for pages that were away; a page that missed more reloads. */
const KEPT = 500;

// Vite's client (vite/dist/client/client.mjs) reloads the page after its WebSocket closes and the
// server answers a ping again. These are the lines that do it, and the line that starts a message.
const RELOAD = "await waitForSuccessfulPing(url.href);\n\t\t\t\t\tlocation.reload();";
const HANDLER = "async function handleMessage(payload) {";

const CLIENT_CODE = `
const __graphtyHandled = new Set();
function __graphtyDevState(since) {
	return fetch(base + ${JSON.stringify(STATE)} + "?since=" + since, { cache: "no-store" }).then((r) => r.json()).catch(() => null);
}
const __graphtyStart = __graphtyDevState(-1);
// Reconnects and plays the messages the page missed while away; false when it must reload instead.
async function __graphtyCatchUp() {
	const start = await __graphtyStart;
	if (!start) return false;
	transport.connect(createHMRHandler(handleMessage));
	const now = await __graphtyDevState(start.seq);
	if (!now || now.run !== start.run || !now.missed) return false;
	for (const missed of now.missed) await handleMessage(missed);
	return true;
}
`;

/**
 * Keeps the dev server's page when its WebSocket drops, instead of reloading it.
 *
 * Vite's client reloads the page whenever its WebSocket closes and the server answers again. Safari
 * closes it when the reader switches away from the tab or the machine sleeps, so each return to a
 * graphty dev-server tab reloaded the whole app, about 15 s of unbundled modules over a remote link.
 * Now the client opens a new WebSocket and plays the hot updates it missed while away, as it would
 * have had it stayed connected. It reloads only when the server restarted, it missed more than the
 * server keeps, or a missed change needs a full reload anyway. Dev server only.
 * @returns The dev-server plugin.
 */
export function keepPageOnReconnect(): Plugin {
    return {
        name: "graphty:keep-page-on-reconnect",
        apply: "serve",
        configureServer(server) {
            // A new id for each start or restart of the server, whose pages all reload.
            const run = randomUUID();
            type Numbered = HotPayload & { [SEQ]: number };
            const sent: Numbered[] = [];
            let seq = 0;
            const { hot } = server.environments.client;
            const send = hot.send.bind(hot);
            // send(payload) or send(event, data), as Vite's HotChannel takes either.
            const numberedSend = (...args: unknown[]): void => {
                const payload: HotPayload =
                    typeof args[0] === "string"
                        ? { type: "custom", event: args[0], data: args[1] }
                        : (args[0] as HotPayload);
                if (payload.type === "connected" || payload.type === "ping") {
                    send(payload);
                    return;
                }
                const numbered: Numbered = { ...payload, [SEQ]: ++seq };
                sent.push(numbered);
                if (sent.length > KEPT) {
                    sent.shift();
                }
                send(numbered);
            };
            hot.send = numberedSend;
            server.middlewares.use(`${server.config.base}${STATE}`, (req, res) => {
                const since = Number(new URLSearchParams((req.url ?? "").split("?")[1]).get("since") ?? -1);
                const oldest = sent.length > 0 ? sent[0][SEQ] : seq + 1;
                const missed = since < 0 || since + 1 < oldest ? null : sent.filter((p) => p[SEQ] > since);
                res.setHeader("Content-Type", "application/json");
                res.setHeader("Cache-Control", "no-store");
                res.end(JSON.stringify({ run, seq, missed }));
            });
        },
        transform(code, id) {
            if (!id.endsWith("/vite/dist/client/client.mjs")) {
                return undefined;
            }
            if (!code.includes(RELOAD) || !code.includes(HANDLER)) {
                this.error("graphty:keep-page-on-reconnect no longer matches Vite's client; update vite.keep-page.ts");
            }
            return code
                .replace(
                    RELOAD,
                    "await waitForSuccessfulPing(url.href);\n" +
                        "\t\t\t\t\tif (await __graphtyCatchUp()) return;\n" +
                        "\t\t\t\t\tlocation.reload();",
                )
                .replace(
                    HANDLER,
                    // A message seen twice (on the new WebSocket and in the missed list) is played once.
                    `${CLIENT_CODE}${HANDLER}\n\tif (payload.${SEQ}) { if (__graphtyHandled.has(payload.${SEQ})) return; __graphtyHandled.add(payload.${SEQ}); }`,
                );
        },
    };
}
