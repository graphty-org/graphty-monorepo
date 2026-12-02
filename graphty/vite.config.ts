import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin, UserConfig } from "vite";

import { aliases, elementSourcePlugins } from "./vite.aliases";
import { bootFilesPlugin } from "./vite.boot-files";
import { buildStampPlugin } from "./vite.build-stamp";
import { keepPageOnReconnect } from "./vite.keep-page";
import { sampleDataPlugin } from "./vite.sample-data";
import { workspaceSourcePlugin } from "./vite.workspace-source";

/**
 * Serves the dev server's unversioned pre-bundled chunks with `no-cache` instead of Vite's
 * `immutable`.
 *
 * Vite marks every file under `node_modules/.vite/deps/` immutable, including the chunks Babylon.js
 * imports lazily (its shaders), which are fetched without a `?v=` version. Their bodies import
 * other chunks WITH the current version, so after the dependencies are optimized again (a restart
 * with a changed lockfile or config, another branch) a browser that cached one runs the old body,
 * asks for a chunk at the old version, gets Vite's 504 "Outdated Optimize Dep", and the import
 * fails ("Importing a module script failed." in Safari). Versioned URLs stay immutable.
 * @returns The dev-server plugin.
 */
function unversionedDepsNotImmutable(): Plugin {
    return {
        name: "graphty:unversioned-deps-not-immutable",
        apply: "serve",
        configureServer(server) {
            server.middlewares.use((req, res, next) => {
                const url = req.url ?? "";
                if (url.includes("/.vite/deps/") && !/[?&]v=/.test(url)) {
                    const setHeader = res.setHeader.bind(res);
                    res.setHeader = (name, value) =>
                        setHeader(name, name.toLowerCase() === "cache-control" ? "no-cache" : value);
                }
                next();
            });
        },
    };
}

/**
 * Serves the https dev server over HTTP/1.1 instead of HTTP/2.
 *
 * Vite always serves https over HTTP/2. Its dev server sends the app as roughly 1,400 separate
 * modules, and on that connection iPad Safari (27.2) fails a few module requests at random without
 * telling the page: the server finishes every stream, the file re-fetches fine, yet the import fails
 * ("Importing a module script failed.") and the app cannot start (#6223). Over HTTP/1.1 it loads.
 * Offering only `http/1.1` in the TLS handshake keeps https and makes every browser use HTTP/1.1.
 * @returns The dev-server plugin.
 */
function http1DevServer(): Plugin {
    return {
        name: "graphty:http1-dev-server",
        apply: "serve",
        configureServer(server) {
            // The TLS server reads this wire-format ALPN list for each new connection.
            const tlsServer = server.httpServer as { ALPNProtocols?: Buffer } | null;
            if (server.config.server.https && tlsServer) {
                tlsServer.ALPNProtocols = Buffer.from("\x08http/1.1", "latin1");
            }
        },
    };
}

/**
 * Loads the remote logger's browser script ahead of everything else in the dev server's page.
 * @param server - the log server's address.
 * @returns the Vite plugin.
 */
function remoteLogScript(server: string): Plugin {
    return {
        name: "graphty-remote-log-script",
        apply: "serve",
        transformIndexHtml: () => [
            { tag: "script", attrs: { src: `${server}/remote-logger.js` }, injectTo: "head-prepend" },
        ],
    };
}

/**
 * Finds the Babylon.js modules that only a model or a map needs, so the `babylon` code-splitting
 * group below can put them in a chunk of their own that the first frame does not wait for (#9217).
 *
 * graphty-element loads babylonjs-models, babylonjs-map and its own model chunk with a dynamic
 * `import()`, but one group holding every Babylon.js module put what they reach into the chunk the
 * first frame waits for: the model loaders (glTF, OBJ, FBX, USD, the PBR material) and, through
 * babylonjs-map's `@babylonjs/core` barrel import, the rest of Babylon.js. This walks the module
 * graph from the entry points, following every static import and every dynamic import except one
 * into babylonjs-models, babylonjs-map or graphty-element's model chunk; a Babylon.js module the walk
 * never reaches is needed only by those.
 * @returns The build plugin, and the test the group's `name` uses.
 */
function lazyBabylon(): { plugin: Plugin; isLazy: (id: string) => boolean } {
    const reached = new Set<string>();
    const intoLazy = (id: string): boolean =>
        /\/babylonjs-(models|map)\/|\/graphty-element\/src\/models\/chunk\.ts$/.test(id);
    return {
        plugin: {
            name: "graphty:lazy-babylon",
            apply: "build",
            buildEnd() {
                reached.clear();
                const stack = [...this.getModuleIds()].filter((id) => this.getModuleInfo(id)?.isEntry);
                for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
                    const info = reached.has(id) ? null : this.getModuleInfo(id);
                    reached.add(id);
                    if (info) {
                        stack.push(...info.importedIds, ...info.dynamicallyImportedIds.filter((d) => !intoLazy(d)));
                    }
                }
            },
        },
        isLazy: (id) => !reached.has(id),
    };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
    // Load env file from monorepo root (one level up from this package).
    // Set the third parameter to '' to load all env regardless of the `VITE_` prefix.
    const monorepoRoot = resolve(__dirname, "..");
    const env = loadEnv(mode, monorepoRoot, "");
    const babylonSplit = lazyBabylon();
    const plugins = [
        react(),
        ...elementSourcePlugins,
        unversionedDepsNotImmutable(),
        http1DevServer(),
        // No reload when the reader returns to the tab and nothing changed (dev server only).
        keepPageOnReconnect(),
        // The workspace packages from source, so rebuilding one cannot break a running dev server.
        workspaceSourcePlugin(),
        // The commit and release tag in a <meta name="graphty-build">, read by Help > About.
        buildStampPlugin(),
        // The files each loading step waits for, so the loading screen's log can measure them.
        bootFilesPlugin(),
        // Which Babylon.js modules only a model or a map needs (build only; see the `babylon` group).
        babylonSplit.plugin,
        // graph-samples' datasets at graphty.app's path, from this machine (dev server only).
        sampleDataPlugin(),
        // The remote logger's script, first in the page so it hears a load that fails before the
        // app starts (dev server only; VITE_REMOTE_LOG_URL is the log server's address).
        ...(env.VITE_REMOTE_LOG_URL ? [remoteLogScript(env.VITE_REMOTE_LOG_URL)] : []),
    ];

    const config: UserConfig = {
        plugins,
        // Set base path for GitHub Pages deployment
        base: env.VITE_BASE_PATH || "/",
        resolve: { alias: aliases },
        // graphty-element is compiled from source here (vite.aliases.ts), so its version, which its
        // own build stamps into every saved project file, is stamped the same way.
        define: {
            __GRAPHTY_ELEMENT_VERSION__: JSON.stringify(
                (
                    JSON.parse(readFileSync(resolve(__dirname, "../graphty-element/package.json"), "utf8")) as {
                        version: string;
                    }
                ).version,
            ),
            // The release Sentry files this build's events under (the SDK reads __SENTRY_RELEASE__).
            // CI sets it to the commit and uploads the source maps under the same name after the
            // build (.github/workflows/ci.yml, "Upload graphty's source maps to Sentry").
            ...(process.env.SENTRY_RELEASE ? { __SENTRY_RELEASE__: JSON.stringify(process.env.SENTRY_RELEASE) } : {}),
        },
        // A dependency the dev server first meets after the page is up -- the model loaders, fflate
        // and the PBR material loaded with the first model -- is optimized then, and the page
        // reloads under the reader: a chosen model file seemed to do nothing. graphty-element is reached through an import
        // the scan does not follow, so its entry points and babylonjs-models are scanned too, and
        // everything they can load is optimized at startup. Dev server only.
        optimizeDeps: {
            entries: ["index.html", "../graphty-element/src/**/*.ts", "!**/*.d.ts", "!**/*.test.ts"],
            // babylonjs-models imports Babylon's FBX and USD loaders when such a model first loads.
            include: [
                "@babylonjs/loaders/FBX/fbxFileLoader.pure.js",
                "@babylonjs/loaders/USD/usdFileLoader.pure.js",
                "@babylonjs/core/Meshes/Builders/tubeBuilder.js",
            ],
        },
        server: {
            host: true,
            fs: {
                allow: [
                    // Allow serving files from the project root
                    resolve(__dirname, ".."),
                ],
            },
        },
        build: {
            outDir: "dist",
            sourcemap: true,
            rolldownOptions: {
                output: {
                    // Babylon.js in a chunk of its own. In one entry chunk with the app it made an
                    // 11 MB chunk whose 44 MB sourcemap took the build past Node's default heap
                    // (#2563). graphty-element (bundled from source, see vite.aliases.ts) is not
                    // named here: the app loads its renderer with a dynamic import
                    // (src/elementLoader.ts), so it gets a chunk of its own, and the Node-safe
                    // entries the start page imports (session types, schema, catalog) stay with
                    // the app instead of pulling Babylon.js into the first load.
                    //
                    // Vite's dynamic-import helper gets a chunk of its own, listed first so it
                    // wins: left to the bundler it lands in the Babylon.js chunk, and every
                    // import() in the first load then fetches all of Babylon.js before the start
                    // page shows (issue #8225). Rolldown never passes the helper to a
                    // `manualChunks` function, so this is a `codeSplitting` group.
                    codeSplitting: {
                        groups: [
                            //
                            // jmespath (CommonJS) rides in the same chunk (#9616). In the `start` group
                            // below it landed in one start chunk while a module that calls it at top
                            // level landed in another, the two chunks importing each other: the
                            // caller's chunk ran first and the landing page threw "nn is not a
                            // function". This chunk imports nothing of the app, so no cycle can form,
                            // and it is on the start page already, so no extra request.
                            {
                                name: "preload-helper",
                                test: /vite\/preload-helper|\/node_modules\/.*\/jmespath\//,
                                priority: 2,
                            },
                            // The Babylon.js code only a model or a map needs is a chunk of its own,
                            // fetched with the first model or map, not before the first frame (#9217).
                            {
                                name: (id) => (babylonSplit.isLazy(id) ? "babylon-lazy" : "babylon"),
                                test: /\/node_modules\/@babylonjs\//,
                                priority: 1,
                            },
                            // The rest of what the start page loads before any import(), in a few
                            // chunks instead of about 70 (#8523). Each is a request on the start
                            // page's critical path. `$initial` alone over-reaches: it follows the
                            // static imports of re-export barrels (graph-io's, graphty-element's)
                            // that tree-shaking drops, and one such group put graph-io's importers
                            // back in the first load. `entriesAware` keeps the bundler's own split
                            // by which entries use a module, and the threshold (source bytes) merges
                            // the small pieces. At 200 KB, graphty-element's on-demand figure export
                            // and model preview split the start page into two more pieces (#10135).
                            // Above about 300 KB it merges a lazy-only piece into
                            // the start page (+450 KiB gzip); check-size.mjs's budgets catch that.
                            {
                                name: "start",
                                tags: ["$initial"],
                                entriesAware: true,
                                entriesAwareMergeThreshold: 250_000,
                            },
                        ],
                    },
                },
            },
        },
    };

    if (env.HOST && config.server) {
        config.server.host = env.HOST;
    }

    if (env.HTTPS_KEY_PATH && env.HTTPS_CERT_PATH && config.server) {
        config.server.https = {
            key: readFileSync(env.HTTPS_KEY_PATH),
            cert: readFileSync(env.HTTPS_CERT_PATH),
        };
    }

    return config;
});
