import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";
import type { BrowserCommand } from "vitest/node";

import { withFeaturesOn } from "../tools/features-on.mjs";
import { shardCacheDir } from "../tools/test-slots.mjs";
import { withTestGuards } from "../tools/test-wait-guard.mjs";
import { rawModelWorkers } from "../tools/vite-raw-model-workers.mjs";
import { PRODUCTION, visualStoryTest } from "../visual-review/capture/story-test.mjs";
import { withBabylonCompilers } from "../vitest.babylon-compilers.mjs";
import { baseTest } from "../vitest.base.mjs";
import { mapTileCommands } from "../vitest.map-tiles.mjs";
import { StoryShardSequencer } from "./test/story-shards";
import { aliases, elementSourcePlugins } from "./vite.aliases";
import { sampleDataPlugin } from "./vite.sample-data";

const dirname = path.dirname(fileURLToPath(import.meta.url));

/** The tests that mount the real graphty-element, unmocked. */
const REAL_ELEMENT_TESTS = "src/**/*.real-element.test.tsx";
/** Long enough that each file needs a CI shard of its own (tools/ci-test-matrix.mjs, graphty-large-graph-N). */
const LARGE_GRAPH_TESTS = "src/workspace/selection/__tests__/LargeGraph.*.real-element.test.tsx";
/** Serves map tiles from a local fixture in every browser project (vitest.map-tiles.mjs). */
const MAP_TILES_SETUP = "../vitest.map-tiles-setup.ts";
const BASE_EXCLUDE = ["**/node_modules/**", "**/dist/**", "**/.worktrees/**"];

/**
 * Answers the next file picker the page opens with one file, as the reader choosing it. Headless
 * Chromium cancels a file picker nobody answers, so a test calls this before the click that opens
 * the picker; the app's own input then gets the file and its change event.
 * @param ctx - the browser command context.
 * @param name - the file's name.
 * @param mimeType - the file's type.
 * @param text - the file's contents.
 */
const chooseNextFile: BrowserCommand<[name: string, mimeType: string, text: string]> = (ctx, name, mimeType, text) => {
    ctx.page.once("filechooser", (chooser) => {
        void chooser.setFiles({ name, mimeType, buffer: Buffer.from(text) });
    });
};

/** A file a test chooses: a path from this package's folder (a folder chooses all of it), or its bytes. */
type ChosenFile =
    { readonly path: string } | { readonly name: string; readonly mimeType: string; readonly base64: string };

/**
 * Answers the next file picker the page opens with several files, or a folder, as the reader
 * choosing them; call it before the click that opens the picker, as {@link chooseNextFile}. A path
 * that names a folder chooses that folder (a picker opened for a folder).
 * @param ctx - the browser command context.
 * @param files - the files, by path from this package's folder or by their bytes.
 */
const chooseNextFiles: BrowserCommand<[files: ChosenFile[]]> = (ctx, files) => {
    const folder = files.find((file) => "path" in file && statSync(path.resolve(dirname, file.path)).isDirectory());
    const payloads = (): { name: string; mimeType: string; buffer: Buffer }[] =>
        files.map((file) =>
            "path" in file
                ? {
                      name: path.basename(file.path),
                      mimeType: "",
                      buffer: readFileSync(path.resolve(dirname, file.path)),
                  }
                : { name: file.name, mimeType: file.mimeType, buffer: Buffer.from(file.base64, "base64") },
        );
    const chosen = folder !== undefined && "path" in folder ? path.resolve(dirname, folder.path) : payloads();
    // Settles once the picker opens, so a test asking about it right after the click waits for it.
    lastChooser = new Promise((resolve) => {
        ctx.page.once("filechooser", (chooser) => {
            void chooser
                .element()
                .getAttribute("accept")
                .then((accept) => {
                    resolve({ accept, multiple: chooser.isMultiple() });
                });
            void chooser.setFiles(chosen);
        });
    });
};

/** What the last picker {@link chooseNextFiles} answered offered: its `accept` and whether it took several files. */
let lastChooser: Promise<{ accept: string | null; multiple: boolean }> | undefined;

/**
 * The `accept` attribute and the multiple flag of the last file picker {@link chooseNextFiles} answered.
 * @returns them, or null before any picker.
 */
const lastFileChooser: BrowserCommand<[]> = async () => (await lastChooser) ?? null;

/**
 * Lets the page read and write the clipboard, as a reader who allowed it, so a test can press
 * Control+V and Copy against the real clipboard.
 * @param ctx - the browser command context.
 * @returns when the permissions are granted.
 */
const grantClipboard: BrowserCommand<[]> = async (ctx) => {
    await ctx.context.grantPermissions(["clipboard-read", "clipboard-write"]);
};

/**
 * Makes every request whose URL holds `fragment` fail with 404, as a code file does on a page
 * whose build was replaced under it; `false` lets them through again.
 * @param ctx - the browser command context.
 * @param fragment - a piece of the URL.
 * @param failing - whether they fail.
 */
const failRequests: BrowserCommand<[fragment: string, failing: boolean]> = async (ctx, fragment, failing) => {
    const glob = `**/*${fragment}*`;
    await (failing
        ? ctx.page.route(glob, (route) => route.fulfill({ status: 404, body: "gone" }))
        : ctx.page.unroute(glob));
};

/** Per browser context: the off-origin requests seen since the last takeOffOriginRequests. */
const offOrigin = new WeakMap<object, string[]>();

/**
 * Starts (or restarts) listing every request the page and its workers make to a host other than
 * the test server, so a test can prove nothing reached a third-party CDN. A listener, not a route:
 * a route switches the browser's HTTP cache off (issue #3350).
 * @param ctx - the browser command context.
 */
const watchOffOriginRequests: BrowserCommand<[]> = (ctx) => {
    if (!offOrigin.has(ctx.context)) {
        const seen: string[] = [];
        offOrigin.set(ctx.context, seen);
        ctx.context.on("request", (request) => {
            const url = new URL(request.url());
            if (/^https?:$/.test(url.protocol) && url.origin !== new URL(ctx.page.url()).origin) {
                seen.push(request.url());
            }
        });
    }
    offOrigin.get(ctx.context)?.splice(0);
};

/**
 * The off-origin requests seen since watchOffOriginRequests, emptying the list.
 * @param ctx - the browser command context.
 * @returns their URLs.
 */
const takeOffOriginRequests: BrowserCommand<[]> = (ctx) => offOrigin.get(ctx.context)?.splice(0) ?? [];

/**
 * The two app modules the app's own tests replace, swapped by Vite as it serves them rather than by
 * `vi.mock` in the setup file. Every `vi.mock` makes Vitest add a Playwright route to the page's
 * context, and while a context has a route Playwright switches the browser's HTTP cache off and
 * holds every request until this process answers it. Registered in the setup file, those routes
 * covered every test file: each one fetched its whole module graph again, megabytes of dependency
 * bundles included, through the same Node process that carries every click and keystroke of the
 * other pages, and on a loaded core one file starting held a neighbor's `userEvent` call for 10 to
 * 15 seconds (issue #3350).
 *
 * - `src/elementLoader.ts` never loads `<graphty-element>`: a test that wants the real element
 *   imports "@graphty/graphty-element" itself (the real-element project), and every other test
 *   keeps the tag an empty box.
 * - `src/workspace/Workspace.tsx` waits for the project frame first. The app loads the frame on
 *   demand (`workspace/frameLoader.ts`); a test has it from the start, so a project it opens shows
 *   at once. Only a file that imports the workspace pays for it: the frame is most of the app's
 *   code, and loading it for every file took about 5 seconds a file on an idle machine and 15 to 20
 *   on a loaded core (issues #3347 and #3348). A file's own module mocks (Sentry's, most of all) are
 *   registered before its imports, so they are the ones the frame gets. A file that mocks a module
 *   the frame needs cannot load it, and goes on without it.
 * @returns the plugin.
 */
const testStandIns = (): Plugin => {
    const elementLoader = path.join(dirname, "src/elementLoader.ts");
    const workspace = path.join(dirname, "src/workspace/Workspace.tsx");
    return {
        name: "graphty-test-stand-ins",
        enforce: "pre",
        // Only the module itself: a test reading a source file's text (`?raw`) gets it unchanged.
        transform(code, id) {
            if (id === elementLoader) {
                return { code: "export const loadGraphtyElement = () => Promise.resolve();", map: { mappings: "" } };
            }
            if (id === workspace) {
                // On the first line, so every original line keeps its number (and its coverage).
                const preload =
                    'import { loadFrame as __loadFrame } from "./frameLoader"; await __loadFrame().catch(() => undefined); ';
                return { code: preload + code, map: null };
            }
            return null;
        },
    };
};

/**
 * Screenshots taken inside the story tests (@graphty/visual-review/vitest), off unless
 * VISUAL_REVIEW_STORY_OUT names the directory this run's partial capture goes to: the storybook
 * project then runs with production semantics, shoots every story and mode at the end of its test
 * and compares it with its baseline, as `visual-review capture` does with the built Storybook.
 * `visual-review merge-results` turns the partials into the capture the review page and the gate read.
 */
const VISUAL = process.env.VISUAL_REVIEW_STORY_OUT
    ? visualStoryTest({ project: "graphty", out: path.resolve(process.env.VISUAL_REVIEW_STORY_OUT) })
    : null;

/**
 * A fresh headless Chromium config per project: vitest writes each instance's name into the
 * object it is handed, so two projects must not share one.
 * @returns the browser config.
 */
const chromium = () => ({
    enabled: true,
    headless: true,
    // The clipboard, so Paste reads what a test wrote, as a reader's browser lets it after asking.
    provider: playwright({ contextOptions: { permissions: ["clipboard-read", "clipboard-write"] } }),
    instances: [{ browser: "chromium" as const }],
    commands: {
        chooseNextFile,
        chooseNextFiles,
        lastFileChooser,
        failRequests,
        grantClipboard,
        watchOffOriginRequests,
        takeOffOriginRequests,
        ...mapTileCommands,
    },
});

/**
 * A project of tests that mount the real graphty-element.
 * @param name - the project's name.
 * @param files - which files it runs, over all of REAL_ELEMENT_TESTS unless `include` says otherwise.
 * @param files.include - the files it runs.
 * @param files.exclude - the files it leaves out.
 * @returns the project.
 */
const realElementProject = (
    name: string,
    { include = [REAL_ELEMENT_TESTS], exclude = BASE_EXCLUDE }: { include?: string[]; exclude?: string[] },
) => ({
    extends: true,
    plugins: [testStandIns()],
    test: {
        name,
        include,
        exclude,
        sequence: { groupOrder: 1 },
        browser: chromium(),
        // First: frees earlier files' pages, which v8 coverage keeps alive (issue #2247).
        setupFiles: ["../vitest.browser-coverage-setup.ts", MAP_TILES_SETUP, "./src/test/setup.ts"],
        // One file at a time. Every file mounts a real element, and the files share
        // the renderer's main thread: in parallel, nine files took 158 s and single
        // tests up to 29 s (past the 15 s test timeout), against 90 s and at most
        // 4.5 s one after another.
        fileParallelism: false,
    },
});

/** The bad-input sweep that also runs in WebKit (issue #11112): the owner's paste freeze was likely on an iPad. */
const BAD_INPUT_TESTS = [
    "src/workspace/start/__tests__/BadInputEverySurface.real-element.test.tsx",
    "src/workspace/start/__tests__/OpenAgainAndAddAgain.real-element.test.tsx",
];

/**
 * Every block of the sweep file but its file drops, and only the Paste block of the other (its other
 * blocks do not handle pasted data). Playwright cannot drag a file in from the desktop in WebKit (it
 * has no DevTools protocol, and a dispatched DragEvent is not a reader's drag), so the drops run with
 * real input in Chromium only.
 */
const BAD_INPUT_CASES =
    /^(?!a tab reloaded before|a file taken in again |Open\.\.\. with a file that is not a graph |.* dropped on )/;

/**
 * The cases of BAD_INPUT_CASES that still make sense when the browser refuses every clipboard read:
 * those that paste bad data and ask only that the paste is answered and the app keeps working, and
 * the refusal case itself. The rest need a read to succeed (a good paste after the bad one, people
 * opened by pasting their address) and run with the clipboard readable.
 */
const REFUSED_CLIPBOARD_CASES =
    /^(Paste from a menu answers .* with the Sources "\+" Paste|Paste keeps the app working after pasting (a|an|binary|only|truncated) |Paste says so when the browser refuses)/;

/**
 * A project of the bad-input sweep in headless WebKit, Safari's engine (issue #11112): the cases of
 * BadInputEverySurface and the Paste cases of OpenAgainAndAddAgain. Its own CI shard
 * (tools/ci-test-matrix.mjs, graphty-bad-input-webkit). No coverage: v8 coverage cannot instrument WebKit.
 *
 * Playwright's WebKit refuses every clipboard read whatever the context's permissions, and its Meta+V
 * fires no paste event, so it plays only a reader who dismissed Safari's Paste prompt. The readable
 * project plays the reader who tapped Paste with src/test/setup-webkit-clipboard.ts.
 * @param name - the project's name.
 * @param readable - whether a clipboard read gets what the page wrote, as a reader who tapped Paste;
 *   otherwise every read is refused, as WebKit does here, and only REFUSED_CLIPBOARD_CASES run.
 * @returns the project.
 */
const badInputWebkitProject = (name: string, readable: boolean) => ({
    extends: true,
    plugins: [testStandIns()],
    test: {
        name,
        include: BAD_INPUT_TESTS,
        exclude: BASE_EXCLUDE,
        testNamePattern: readable ? BAD_INPUT_CASES : REFUSED_CLIPBOARD_CASES,
        // One after the other, as every real-element file runs alone.
        sequence: { groupOrder: readable ? 1 : 3 },
        browser: { ...chromium(), provider: playwright(), instances: [{ browser: "webkit" as const }] },
        setupFiles: [
            MAP_TILES_SETUP,
            "./src/test/setup.ts",
            ...(readable ? ["./src/test/setup-webkit-clipboard.ts"] : []),
        ],
        fileParallelism: false,
    },
});

/**
 * Answers the site's `site.json` with a 404 on the test server. The stories (through
 * src/elementLoader.ts) and the app's boot read it; without this the dev server's single-page
 * fallback answers with index.html, which makes Vite pre-transform src/main.tsx mid-run, the hazard
 * `optimizeDeps` below describes: a dependency found then re-bundles and reloads the test page, and
 * every story of the file running fails at once (the SurveyCard stories once all failed with an
 * empty TypeError). A test that needs a site configuration loads a `data:` URL.
 * @returns the plugin.
 */
const noSiteFile = (): Plugin => ({
    name: "graphty-no-site-file",
    configureServer(server) {
        server.middlewares.use((request, response, next) => {
            if (request.url?.split("?")[0]?.endsWith("/site.json") === true) {
                response.statusCode = 404;
                response.end();
                return;
            }
            next();
        });
    },
});

const config = defineConfig({
    plugins: [react(), sampleDataPlugin(), noSiteFile(), ...elementSourcePlugins, rawModelWorkers()],
    // The same aliases as the dev server, so tests run graphty-element from source rather
    // than a prebundled copy of its dist that Vite's dependency cache never refreshes.
    resolve: { alias: aliases },
    // Each run, and each pre-push gate shard, bundles into its own cache (tools/test-slots.mjs shardCacheDir(); two
    // real-element runs in one checkout once failed "Failed to fetch dynamically imported module", #9956):
    // with `optimizeDeps.force` below, the graphty-1 to -5 parts side by side each rebundle when
    // their browser project starts, and in one shared directory that swapped the chunks out from
    // under a part already running (a dynamic import answered 404 and the test timed out).
    // Vitest puts each project's bundle under <cacheDir>/vitest/<project hash>.
    cacheDir: shardCacheDir(),
    optimizeDeps: {
        // react-dom/client and eruda are imported only by src/main.tsx, which no test imports, so
        // the scan never finds them. A request the dev server answers with its index.html fallback
        // makes Vite pre-transform main.tsx, which finds both mid-run: Vite re-bundled, reloaded the
        // test page, and the shard hung (CI run 40235438577) or the next file failed (#3762). Tests
        // must never fetch a missing path from the test server; stub fetch instead.
        // The FBX and USD loaders babylonjs-models imports when such a model first loads, too, and the Graphviz
        // layout graphty-element loads when a DOT file first opens (the Graphviz sample from another program).
        include: [
            "@mantine/hooks",
            "react-dom/client",
            "eruda",
            "@babylonjs/loaders/FBX/fbxFileLoader.pure.js",
            "@babylonjs/loaders/USD/usdFileLoader.pure.js",
            "@babylonjs/core/Meshes/Builders/tubeBuilder.js",
            "@graphty/graphty-element > @hpcc-js/wasm-graphviz",
        ],
        // Re-scan and re-bundle the dependencies at the start of every run. Vite keeps a cached
        // bundle under node_modules/.vite and trusts it while the lockfile and this config are
        // unchanged -- it does not notice a SOURCE change that imports a dependency the cache
        // lacks (lodash/get.js after the per-function lodash imports). That dependency is then
        // found mid-run, Vite re-bundles and reloads the test page, and the files it was running
        // report "(0 test)" and fail or hang (issue #885). The scan over the test files finds
        // every dependency up front; it costs about 5 seconds a run.
        force: true,
    },
    test: {
        ...baseTest({ reporters: ["default", ...(VISUAL ? [VISUAL.reporter] : [])] }),
        globals: true,
        exclude: BASE_EXCLUDE,
        // A --shard of the storybook project alone is split by the story files' measured times, so
        // ci.yml's two Story tests (graphty-N) legs take about as long as each other (issue #5161).
        sequence: { sequencer: StoryShardSequencer },
        // The tests that mount the real graphty-element get a project of their own, run after
        // the others finish (sequence.groupOrder). Browser test files share the renderer's main
        // thread, and a real element loading and laying out a sample holds it for seconds at a
        // time: run beside the rest, a neighboring file's import of the element bundle
        // (src/types/__tests__/ai.test.ts) took tens of seconds.
        projects: [
            {
                extends: true,
                plugins: [testStandIns()],
                test: {
                    name: "browser",
                    include: ["src/**/*.test.{ts,tsx}"],
                    exclude: [...BASE_EXCLUDE, REAL_ELEMENT_TESTS],
                    // Three pages at a time, as on a 4-core CI runner. Vitest's browser mode opens
                    // min(12, cores - 1) pages by default, and a --maxWorkers flag does not reach a
                    // browser project: only the project's own maxWorkers does.
                    maxWorkers: 3,
                    // Vitest refuses two projects with different maxWorkers in one group order.
                    sequence: { groupOrder: 2 },
                    browser: chromium(),
                    // Map tiles from a local fixture, never a tile server (vitest.map-tiles.mjs).
                    setupFiles: [MAP_TILES_SETUP, "./src/test/setup.ts"],
                },
            },
            realElementProject("real-element", { exclude: [...BASE_EXCLUDE, LARGE_GRAPH_TESTS] }),
            realElementProject("large-graph", { include: [LARGE_GRAPH_TESTS] }),
            badInputWebkitProject("bad-input-webkit", true),
            badInputWebkitProject("bad-input-webkit-no-clipboard", false),
            {
                // Every story's play function, run as a test: a story that shows an interaction
                // drives it, and a play that throws or asserts wrongly fails here rather than
                // only inside the visual capture. Its own shard (tools/ci-test-matrix.mjs).
                extends: true,
                plugins: [storybookTest({ configDir: path.join(dirname, ".storybook") })],
                ...(VISUAL && PRODUCTION),
                // Pre-bundled up front, with the rest of the app's dependencies. Storybook's renderer
                // imports react-dom/client only when the first story mounts, so on a cold cache (CI)
                // Vite found it mid-run, re-bundled and reloaded the page, and the re-bundle deleted
                // the Babylon shader chunks running stories were importing: their shaders never
                // compiled and every story waiting on a drawn frame hit the test timeout (as #885).
                optimizeDeps: { include: ["@mantine/hooks", "react-dom/client"] },
                test: {
                    name: "storybook",
                    // The size the visual capture draws every story at (visual-review captures a
                    // 1200 x 900 viewport): the shell lays out differently in a narrow frame, and
                    // the plays are written against the layout the reader and the capture see.
                    browser: {
                        ...(VISUAL
                            ? {
                                  ...chromium(),
                                  provider: playwright(VISUAL.providerOptions),
                                  viewport: VISUAL.viewport,
                                  commands: { chooseNextFile, ...mapTileCommands, ...VISUAL.commands },
                              }
                            : { ...chromium(), viewport: { width: 1200, height: 900 } }),
                        // addon-vitest 9.1.21 turns write and exec off unless set; real-input cdp() needs them. Loopback only: the project's server.host is true.
                        api: { host: "127.0.0.1", allowWrite: true, allowExec: true },
                    },
                    setupFiles: [
                        MAP_TILES_SETUP,
                        ...(VISUAL ? [".storybook/vitest.setup.visual.ts"] : []),
                        ".storybook/vitest.setup.ts",
                    ],
                    // One story file at a time, as graphty-element's storybook project: in parallel
                    // every file mounts a real element at once, and on a machine already busy with
                    // other test runs the stories' own waits ran out.
                    fileParallelism: false,
                },
            },
            {
                // The app's own lint rules. Their tests build a TypeScript program, which needs Node.
                extends: true,
                test: {
                    name: "eslint-rules",
                    environment: "node",
                    include: ["eslint-rules/**/*.test.ts"],
                },
            },
            {
                // Tests of the app's tooling (its lint rules), which need Node APIs.
                extends: true,
                test: {
                    name: "node",
                    include: ["test/**/*.test.ts"],
                    environment: "node",
                },
            },
            {
                // Timing benchmarks of the built app (bench/load-time.bench.test.ts, issue #8018), in Node driving
                // Chromium through Playwright. A measurement, so a "bench" project: no coverage, no time guard,
                // never in the test shards. CI runs it in ci.yml's Performance Benchmarks job; by hand,
                // npx vitest run --project=bench after the app's build.
                extends: true,
                test: {
                    name: "bench",
                    include: ["bench/**/*.bench.test.ts"],
                    environment: "node",
                },
            },
        ],
        coverage: {
            provider: "v8",
            reporter: ["text", "json-summary", "json", "lcov", "html"],
            // Each part of the graphty shard writes its own (tools/ci-test-matrix.mjs).
            reportsDirectory: process.env.COVERAGE_DIR ?? "coverage",
            include: ["src/**/*.ts", "src/**/*.tsx"],
            exclude: [
                "node_modules/",
                "src/test/",
                "**/*.d.ts",
                "**/*.config.*",
                "**/.eslintrc.*",
                "dist/",
                "**/*.test.ts",
                "**/*.test.tsx",
                "**/*.stories.ts",
                "**/*.stories.tsx",
                "**/demo/**",
                // Entry points and barrel files (not unit-testable)
                "src/main.tsx",
                "**/index.ts",
                // Stubs for external libraries
                "**/stubs/**",
                // Pure type definition files (no runtime code)
                "src/types/error-boundary.ts",
                "src/types/selection.ts",
                "src/types/style-layer.ts",
                // The shell's type-only modules. constants.ts is NOT here: it is
                // covered by shell/__tests__/constants.test.ts.
                "src/components/shell/types.ts",
                // DEVIATION from PLAN item 6, which names only types.ts. This module
                // declares interfaces and nothing else -- `grep -nE
                // "^(export )?(function|const|let|class)"` over it returns no match --
                // so it emits no runtime code to cover, and its own JSDoc says its
                // declarations belong in types.ts once someone folds them in. Until
                // then it is exempted on the same ground as types.ts and no other.
                "src/components/shell/statusbar/statusBarModel.ts",
                // Pure constants (like colors.ts, layout.ts)
                "src/constants/spacing.ts",
            ],
        },
    },
});

// Each listed project again as "<name>-features-on", with every experiment switched on, once
// graphty-element declares one (tools/features-on.mjs); until then the list is exactly the one above.
config.test = {
    ...config.test,
    projects: withFeaturesOn(
        config.test?.projects ?? [],
        ["browser", "real-element", "storybook"],
        "./src/test/setup-features-on.ts",
    ),
};

// One hang guard for every test, hook and wait (tools/test-wait-guard.mjs).
// Babylon.js's GLSL compilers come from a local copy, never cdn.babylonjs.com (vitest.babylon-compilers.mjs).
export default withTestGuards(withBabylonCompilers(config));
