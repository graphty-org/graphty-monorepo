import { randomUUID } from "node:crypto";

import type { Plugin } from "vite";

/** Where the dev server answers with its run's id and how many source changes it has sent. */
const STATE = "@graphty/dev-state";

// Vite's client (vite/dist/client/client.mjs) reloads the page after its WebSocket closes and the
// server answers a ping again. These are the lines that do it, and the line that starts a message.
const RELOAD = "await waitForSuccessfulPing(url.href);\n\t\t\t\t\tlocation.reload();";
const HANDLER = "async function handleMessage(payload) {";

const CLIENT_CODE = `
function __graphtyDevState() {
	return fetch(base + ${JSON.stringify(STATE)}, { cache: "no-store" }).then((r) => r.json()).catch(() => null);
}
let __graphtySeen = __graphtyDevState();
async function __graphtyPageIsCurrent() {
	const [seen, now] = await Promise.all([__graphtySeen, __graphtyDevState()]);
	return !!seen && !!now && seen.run === now.run && seen.changes === now.changes;
}
`;

/**
 * Keeps the dev server's page when its WebSocket drops but nothing changed, instead of reloading it.
 *
 * Vite's client reloads the page whenever its WebSocket closes and the server answers again. Safari
 * closes it when the reader switches away from the tab or the machine sleeps, so each return to a
 * graphty dev-server tab reloaded the whole app, about 15 s of unbundled modules. Now the client
 * reloads only when the server restarted or sent a source change the page missed; otherwise it
 * opens a new WebSocket and the page stays as it was, hot updates included. Dev server only.
 * @returns The dev-server plugin.
 */
export function keepPageOnReconnect(): Plugin {
    let run = "";
    let changes = 0;
    return {
        name: "graphty:keep-page-on-reconnect",
        apply: "serve",
        configureServer(server) {
            // A new id for each start or restart of the server, whose pages all reload.
            run = randomUUID();
            changes = 0;
            server.middlewares.use(`${server.config.base}${STATE}`, (_req, res) => {
                res.setHeader("Content-Type", "application/json");
                res.setHeader("Cache-Control", "no-store");
                res.end(JSON.stringify({ run, changes }));
            });
        },
        hotUpdate(options) {
            if (this.environment.name === "client" && options.modules.length > 0) {
                changes++;
            }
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
                        "\t\t\t\t\tif (await __graphtyPageIsCurrent()) { transport.connect(createHMRHandler(handleMessage)); return; }\n" +
                        "\t\t\t\t\tlocation.reload();",
                )
                .replace(
                    HANDLER,
                    `${CLIENT_CODE}${HANDLER}\n\tif (payload.type === "update") __graphtySeen = __graphtyDevState();`,
                );
        },
    };
}
