#!/usr/bin/env node
/**
 * ci-test-matrix.mjs -- the test shards of ci.yml, filtered to the projects a run must test.
 *
 * ci.yml's build job calls this once and hands the result to the test job as its matrix, so a
 * pull request runs only the shards of the packages it affects (the packages it changed plus
 * every package that depends on them) instead of all of them. Why: each pull request run used to
 * be about 30 jobs, and the organization's plan runs about 60 at once, so two open pull requests
 * queued each other. A push to master and a manual dispatch pass the full project list as the
 * affected list, so they still run every shard.
 *
 * Usage: node tools/ci-test-matrix.mjs <all-projects-json> <affected-projects-json> [--only <shards-json>] [--plan <file>] [--pull-request]
 *   both are the JSON arrays `nx show projects --json` prints (with or without --affected).
 *   --only keeps just the named shards (a JSON array of shard names, never empty; a group's member
 *   runs in its group's job); it refuses a name that is not a shard. ci.yml passes its `shards`
 *   input here, so a CI bisect point runs only the shards that failed.
 *   --plan <file> is the light check's plan (`node tools/test-select.mjs --plan`): each of its bins becomes a
 *   matrix entry of its own, named `<family>-<n>`, with a `files` field and the command that runs only those
 *   files without coverage, replacing the shard it came from; a shard the plan selects nothing for is left
 *   out; a shard it runs whole stays as it is.
 *   --pull-request leaves out the shards marked "full-run-only" (and their bins): they run in the 6-hour full run
 *   (graphty-element-lifecycle, the fidelity slices), unless --only names them. A shard marked
 *   "pull-request": "selected" (the features-on twins, FEATURES_ON_SHARDS) runs on a
 *   pull request only as the bins of the files the change selected, never whole and never as a whole family packed
 *   into bins. A full-run-only shard marked "pull-request": "stories" (render-parity) runs on a pull request only as
 *   the bins of the stories the change added or changed; bins that share a `job` run as one job, a group of them.
 * Prints three GITHUB_OUTPUT lines:
 *   affected=<JSON array of package directory names>   (other jobs test membership in it)
 *   test-matrix=<JSON {"include": [...shards and shard groups]}>
 *   test-count=<number of shards>   (0 means skip the test job: an empty matrix is an error)
 * and, when the plan holds more than MATRIX_CAP jobs, test-matrix-1 and test-matrix-2: the same list cut in
 * two, one per Test job of ci.yml (test and test-2), since GitHub refuses a matrix above 256 jobs (#5537).
 * test-matrix is then a slim index of the legs (no commands or file lists): later jobs only test it for a
 * shard's name, and a second full copy pushed a 261-bin plan past GitHub's 1 MB cap on a job's outputs (#5605).
 * A plan past OUTPUTS_BUDGET runs its shards whole instead of its bins, whose commands list every file
 * (outputLines()).
 *
 * It fails when a shard names a package nx does not know: a renamed project would otherwise match
 * no affected name and its shards would silently never run on a pull request again.
 *
 * SHARDS is also exported: tools/run-tests.sh imports it to run a shard locally with the exact
 * command CI runs, so the two cannot drift. Importing the file runs nothing.
 *
 * A shard's "local" field is what a run on this machine does with it (tools/test-changed.mjs and
 * tools/test-select-mutate.mjs skip "never"); CI ignores it and runs every shard of an affected package:
 *   "always" (the default)  run it whenever its package is affected
 *   "when-paths-change"     run it only when the push changes a file the shard tests: a test file
 *                           its vitest command selects (with its own --shard slice), a setup or
 *                           config file of those vitest projects, or a path in "local-paths"
 *                           (repo-relative; a trailing "/" means everything under it, test files
 *                           of the other shards excepted).
 *   "never"                 never run it locally
 */

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { STORYBOOKS } from "./ci-reuse-plan.mjs";
import { FEATURES_DECLARED, ON_ENV, ON_SUFFIX } from "./features-on.mjs";

// nx names most projects by their directory; remote-logger is the one it names by package
// ("@graphty/remote-logger"). Shards use the directory name, so strip the scope.
const dirName = (project) => project.replace(/^@graphty\//, "");

/**
 * How many parts the graphty-element browser shards split their files into (vitest --shard, by file count). The
 * family's cost is mostly per file -- each file runs alone in the browser and pays 5 to 7.5 s of setup and import
 * on top of its tests (FAMILY_BIN_COST in tools/test-select.mjs) -- so a part's time follows its file count. Its
 * files went from 267 to 542 between 2026-10-10 and 2026-11-04, and five parts reached a median of 1013 s against
 * the 900 s shard budget (#5822); eight brought that to about 630 s. By 2026-11-14 the eight parts ran 907 s median
 * and 1,123 s p90 in full runs, and the experiments-on twins' five parts 1,021 s and 1,303 s. Ten parts would bring the
 * p90 to 898 s only if time shrank in exact proportion, but each part also pays a fixed cost (browser launch, vitest
 * start, package import, coverage write), so twelve: about 750 s by proportion, with margin for that cost (#7849).
 * By 2026-12-02 the twelve parts' Run tests step took 1,133 s median, 1,427 s p90 and up to 1,576 s against the
 * 1,560 s deadline (TEST_STEP_LIMIT_MS), and four of 143 jobs were stopped there with no failing test (#11218;
 * 11 pull request runs, 46909757025 to 46974832364). Runner speed alone spreads a part's time 0.75 to 1.44 times its
 * median over those runs (1.9 times fastest to slowest), on about 14,200 s for the twelve parts together.
 * In master's full runs to 2026-12-13 (each part's per-test duration history, the last 5 runs of all twelve parts,
 * 68 jobs) a job's summed test time ran 0.77 to 1.14 times its part's median (p95 1.10), and the step still took
 * 1,103 s median and 1,368 s p90 over 7 days, with browser-8, -9 and -12 stopped at the deadline (2026-12-06 to -10).
 * So the slow end planned for is the pull request runs' 1.44 times the median, the wider of the two measurements:
 * sixteen parts hold about 830 to 890 s each, so such a runner ends near 1,200 to 1,280 s, inside the deadline.
 */
const ELEMENT_BROWSER_PARTS = 16;

/**
 * How many parts graphty-element's gpu-loss project splits into (vitest --shard, by file count). As one shard its
 * Run tests step took 1,247 s median, 1,356 s p90 and up to 1,574 s, past the 1,560 s deadline, in the same 11 pull
 * request runs (#11218); two hold about 620 s each, and a part with shared-device-drawn (329 to 580 s alone) still
 * ends well inside the deadline on a runner 1.44 times slower. In master's full runs to 2026-12-13 it still took
 * 1,159 s median and 1,364 s p90 (7 days), and its last 8 runs' summed test time spread 0.79 to 1.09 times their median.
 */
const ELEMENT_GPU_LOSS_PARTS = 2;

/**
 * How many parts graphty-element's default and mesh tests split into. In one part they ran 908 s median and 1,241 s
 * p90 in full runs to 2026-11-14 (#7849); two bring the p90 to about 620 s.
 */
const ELEMENT_DEFAULT_PARTS = 2;

/**
 * How many parts graphty's tests (graphty-N) and their experiments-on twins (graphty-features-on-N) split into. A
 * part's time is mostly its real-element files, run one at a time, which graphty/test/story-shards.ts places by
 * measured time. In full runs 42921328419 to 42996342490 (2026-11-10 and 11) the five parts held about 6,300 s of
 * vitest together, so even an even split was about 1,260 s a part, and the slowest part reached its job's 30-minute
 * deadline three times (#6620). Six parts, split by measured time, planned about 1,060 s each (the twins about 940 s),
 * and ran 1,089 s median and 1,333 s p90 in full runs to 2026-11-14. Nine would reach about 890 s only by exact
 * proportion, with no room for each part's fixed cost; ten bring the p90 to about 800 s by proportion (#7849).
 * By 2026-12-01 the real-element files measured 11,614 s together, so ten parts planned about 1,160 s each against
 * the 1,560 s deadline, and the runners themselves differ by up to 1.8 times (the same CPU-only lint-rule test took
 * 10 s on one graphty-10 runner and 19 s on another): a part on a slow runner ran 1,221 s of files and reached its
 * deadline (#10834). Twelve plan about 970 s, so a runner 1.6 times slower still finishes. By 2026-12-02 they
 * measured 13,114 s (full runs 46709739021 and 46876805121: FormDrafts.reload alone grew from 380 to 769 s), twelve
 * parts planned about 1,095 s, and the part holding FormDrafts.reload reached its deadline (#11192). Fourteen plan
 * about 940 s again.
 */
export const GRAPHTY_PARTS = 14;
const graphtyParts = Array.from({ length: GRAPHTY_PARTS }, (_, i) => i + 1);

// The CLI reporters every graphty-element shard names (a --reporter on the command line replaces the config's).
const ELEMENT_REPORTERS =
    "--reporter=default ${CI:+--reporter=junit} ${VITEST_BUDGET_CHECK:+--reporter=../tools/vitest-time-budget.mjs} ${GRAPHTY_RESULTS_INVOCATION:+--reporter=../tools/results/reporter.mjs} ${GRAPHTY_RUNNING_TESTS:+--reporter=../tools/running-tests.mjs}";

/** How many CI parts the `large-graph` project splits into: one per LargeGraph.*.real-element.test.tsx file. */
export const LARGE_GRAPH_PARTS = 7;

// graphty's projects the graphty parts run: all but the stories and large-graph, which have shards of their own.
const GRAPHTY_PROJECTS = "--project=browser --project=real-element --project=eslint-rules --project=node";

const OFF_SHARDS = [
    // graph-format - single shard (Node.js, no browser)
    {
        shard: "graph-format",
        package: "graph-format",
        "test-command": "pnpm exec nx run graph-format:coverage --exclude-task-dependencies",
        "needs-browser": false,
    },
    // graph-io - single shard (Node.js, no browser); resolves @graphty/graph-format through graph-format/dist.
    // needs-schema-python installs lxml and jsonschema (tools/schema-python.sh) and sets GRAPH_IO_REQUIRE_SCHEMAS,
    // so the conformance suite's schema layer runs, and fails rather than skips without that Python (#7188).
    {
        shard: "graph-io",
        package: "graph-io",
        "test-command": "pnpm exec nx run graph-io:coverage --exclude-task-dependencies",
        "needs-browser": false,
        "needs-schema-python": true,
    },
    // graph-io network sources in Chromium: CORS refusals and the blocked-request diagnosis against a
    // local server on another origin (vitest.browser.config.ts); no coverage, the node shard measures the package
    {
        shard: "graph-io-browser",
        package: "graph-io",
        "test-command": "cd graph-io && pnpm exec vitest run --config vitest.browser.config.ts",
        "needs-browser": true,
    },
    // graph-io-fidelity's stories (graph-io/fidelity-stories): every play function run as a test, so the
    // selector has an import graph that picks the stories a change reaches. No coverage: the graph-io shard
    // measures graph-io. The stories draw the oracles' rasterized PNGs, Git LFS objects: "lfs" names the paths
    // ci.yml's test job pulls (a pointer file fails to decode, #4989). Two parts with a job each: since every test
    // waits for its story to finish importing, comparing and taking its screenshot (#4997), the stories run one file
    // at a time for 13.8 minutes of vitest on a CI runner (ci.yml run 41364852981, 2026-11-02), where they took
    // 1.6 minutes before; inside small-browser that pushed the group past its 30 minute limit (#5631).
    ...[1, 2].map((n) => ({
        shard: `graph-io-storybook-${n}`,
        package: "graph-io",
        "test-command": `cd graph-io && pnpm exec vitest run --config vitest.storybook.config.ts --project=storybook --shard=${n}/2`,
        "needs-browser": true,
        lfs: "graph-io/test/fidelity/oracles/*.png",
        // the stories import graphty-element's source and test helpers, but graph-io/project.json negates that
        // dependency (graphty-element depends on graph-io, and the edge would be a cycle), so nx never calls
        // graph-io affected by a graphty-element change: these shards name the package themselves (#7196)
        "affected-by": ["graphty-element"],
    })),
    // webgpu-graph-algorithms - two shards (design/webgpu/webgpu-acceleration-plan.md 12.5): the node
    // project on Dawn over Mesa lavapipe with coverage (thresholds active) plus the no-subgroups twins
    // pass (four node shards, below), and the Chromium SwiftShader browser smoke. The node shard calls vitest directly: the
    // nx -> npm -> vitest pipe chain starved the worker RPC for graph-format and graph-io (6fc56c1b).
    // needs-lavapipe gates the apt install and the ICD lookup that export the lane's environment.
    // The twin pass covers test/algorithms as well: pr-scale and pr-finalize declare
    // needs: ["subgroups"] (they call wg_reduce_vec4) and their tests live there, so without that
    // path the twin would never exercise the PageRank reduction on a device without the feature.
    // the node suite runs through scripts/run-node-shard.js: it forwards every argument and exits with
    // vitest's own code, except that an exit of 0 still fails (a [shard-verdict] line names why) when the run
    // printed no vitest summary or did not write its --outputFile whole (tools/shard-verdict.mjs, issue #2111),
    // and a run still silent after its last 90-second snapshot is killed and fails; a snapshot alone fails
    // nothing (issue #2181). On a non-zero exit its FIRST line is the [missing-files] block -- how many test
    // files started, how many reported, and the names of the difference, which is what a dead worker
    // swallowed; after it, and after 90 seconds of silence, the process table with each process's kernel
    // wait channel and a Node diagnostic report per surviving process (G4-F14).
    // The files that break a device on purpose are the `node-device-errors` project and run in an
    // invocation of their own, one file at a time: a worker they kill then takes eleven files with it
    // instead of the hundred and fourteen beside them. Their coverage goes to .coverage-parts/device-errors
    // and is uploaded as a second artifact, which tools/merge-coverage.sh merges with the first the way it
    // already merges the graphty-element shards.
    // The twin pass runs TWICE for the same reason. `--project=node` no longer reaches the four
    // device-error files under test/layouts (fa2-lifecycle, fr-lifecycle, grid-lifecycle,
    // force-simulation), so a second twin invocation names them through the device-error project:
    // 44 + 4 = the 48 layout files the twin pass covered before the split, unchanged. It carries no
    // --passWithNoTests on purpose -- an empty match there means those files moved and the twin pass
    // shrank again, which should be a red step and not a silent pass.
    // The four invocations are four shards, so CI runs them on four runners at once instead of one after
    // another (they were 25 minutes in series, the longest job of every full run). Each one writes the
    // same coverage it wrote in series: the coverage thresholds apply to the `node` invocation alone
    // (vitest.config.ts, thresholdsActive), exactly as before, and the device-error invocation's report
    // still uploads as coverage-webgpu-graph-algorithms-node-device-errors for coverage.yml to merge.
    // `--project=node-gpu-alone` beside `--project=node` is the rest of the main suite: the files that hold the GPU
    // for seconds per submission, run after the node project and one at a time (vitest.config.ts, issue #1884).
    ...[
        [
            "webgpu-graph-algorithms-node",
            "node scripts/run-node-shard.js --project=node --project=node-gpu-alone --coverage",
        ],
        [
            "webgpu-graph-algorithms-node-device-errors",
            "COVERAGE_DIR=.coverage-parts/device-errors node scripts/run-node-shard.js --project=node-device-errors --coverage",
        ],
        [
            "webgpu-graph-algorithms-node-no-subgroups",
            "GRAPHTY_GPU_NO_SUBGROUPS=1 node scripts/run-node-shard.js --project=node --project=node-gpu-alone test/primitives test/layouts test/algorithms --passWithNoTests",
        ],
        [
            "webgpu-graph-algorithms-node-no-subgroups-device-errors",
            "GRAPHTY_GPU_NO_SUBGROUPS=1 node scripts/run-node-shard.js --project=node-device-errors test/layouts",
        ],
    ].map(([shard, command]) => ({
        shard,
        package: "webgpu-graph-algorithms",
        "test-command": `cd webgpu-graph-algorithms && ${command}`,
        "needs-browser": false,
        "needs-lavapipe": true,
    })),
    // the browser smoke: scripts/run-browser-project.js wraps vitest in `timeout -k 10 600` and passes a
    // timeout iff every test passed (browser.close() can hang after GPU work); SwiftShader flags come
    // from the package's vitest.config.ts, not from CI
    {
        shard: "webgpu-graph-algorithms-browser",
        package: "webgpu-graph-algorithms",
        "test-command":
            "cd webgpu-graph-algorithms && GRAPHTY_BROWSER_GPU=swiftshader GRAPHTY_GPU_REQUIRE=any node scripts/run-browser-project.js",
        "needs-browser": true,
    },
    // graph-samples - single shard (Node.js, no browser); resolves @graphty/graph-format through graph-format/dist
    {
        shard: "graph-samples",
        package: "graph-samples",
        "test-command": "pnpm exec nx run graph-samples:coverage --exclude-task-dependencies",
        "needs-browser": false,
    },
    // babylonjs-map - single shard (Node.js, no browser)
    {
        shard: "babylonjs-map",
        package: "babylonjs-map",
        "test-command": "pnpm exec nx run babylonjs-map:coverage --exclude-task-dependencies",
        "needs-browser": false,
    },
    // babylonjs-models - single shard (Node.js, no browser); its packaging test reads babylonjs-models/dist
    {
        shard: "babylonjs-models",
        package: "babylonjs-models",
        "test-command": "pnpm exec nx run babylonjs-models:coverage --exclude-task-dependencies",
        "needs-browser": false,
    },
    // cytoscape-extensions - single shard (Node.js, headless Cytoscape); resolves the graphty packages through their dist.
    // --exclude-task-dependencies: its coverage target depends on build and ^build, and nx replays a cached build by
    // deleting that package's dist and copying it back, so the shard briefly removed graph-format/dist (and the rest)
    // while shards running beside it on the same checkout were reading them (issue #2859: graphty's Vite dependency scan
    // failed on it, reloaded the browser page and lost a test file). The build step before the tests made them already.
    {
        shard: "cytoscape-extensions",
        package: "cytoscape-extensions",
        "test-command": "pnpm exec nx run cytoscape-extensions:coverage --exclude-task-dependencies",
        "needs-browser": false,
    },
    // cytoscape-extensions against the oldest Cytoscape its peer range admits (3.31.0, the first that ships its own
    // typings) and the newest 3.x on npm at the time of the run, so a new Cytoscape release that breaks the extension
    // turns this red. Runtime tests and the consumer type check both follow the version under test.
    {
        shard: "cytoscape-extensions-cytoscape-versions",
        package: "cytoscape-extensions",
        "test-command": "cytoscape-extensions/scripts/test-cytoscape-versions.sh 3.31.0 3",
        "needs-browser": false,
    },
    // cytoscape-extensions' stories: every play function run as a test, so the selector has an import graph that
    // picks the stories a change reaches. No coverage: the cytoscape-extensions shard measures the package.
    {
        shard: "cytoscape-extensions-storybook",
        package: "cytoscape-extensions",
        "test-command":
            "cd cytoscape-extensions && pnpm exec vitest run --config vitest.storybook.config.ts --project=storybook",
        "needs-browser": true,
    },
    // babylonjs-map's stories: every play function run as a test, the only browser tests of the package (its own
    // unit tests run in Node). No coverage: the babylonjs-map shard measures the package.
    {
        shard: "babylonjs-map-storybook",
        package: "babylonjs-map",
        "test-command":
            "cd babylonjs-map && pnpm exec vitest run --config vitest.storybook.config.ts --project=storybook",
        "needs-browser": true,
    },
    // babylonjs-models' stories: every play function run as a test, the only browser tests of the package (its own
    // unit tests run in Node). No coverage: graphty-element's browser tests measure the Babylon.js half.
    {
        shard: "babylonjs-models-storybook",
        package: "babylonjs-models",
        "test-command":
            "cd babylonjs-models && pnpm exec vitest run --config vitest.storybook.config.ts --project=storybook",
        "needs-browser": true,
    },
    // algorithms - two shards (default and browser separated to avoid worker timeout)
    // Each shard outputs to coverage/ directory; CI artifacts are named coverage-algorithms-{default,browser}
    {
        shard: "algorithms-default",
        package: "algorithms",
        "test-command": "cd algorithms && pnpm exec vitest run --project=default --coverage",
        "needs-browser": false,
    },
    {
        shard: "algorithms-browser",
        package: "algorithms",
        "test-command": "cd algorithms && pnpm exec vitest run --project=browser --coverage",
        "needs-browser": true,
    },
    // algorithms' stories: every play function run as a test (106 s of vitest for 30 stories), so the
    // selector has an import graph that picks the stories a change reaches. No coverage: the
    // algorithms shards measure algorithms.
    {
        shard: "algorithms-storybook",
        package: "algorithms",
        "test-command": "cd algorithms && pnpm exec vitest run --config vitest.storybook.config.ts --project=storybook",
        "needs-browser": true,
    },
    // layout - single shard
    {
        shard: "layout",
        package: "layout",
        "test-command": "pnpm exec nx run layout:coverage --exclude-task-dependencies",
        "needs-browser": false,
    },
    // layout's stories: every play function run as a test (16 s of vitest for 17 stories), so the
    // selector has an import graph that picks the stories a change reaches. No coverage: the layout
    // shard measures layout.
    {
        shard: "layout-storybook",
        package: "layout",
        "test-command": "cd layout && pnpm exec vitest run --config vitest.storybook.config.ts --project=storybook",
        "needs-browser": true,
    },
    // graphty - every project but the stories (uses Playwright for browser-based vitest), in GRAPHTY_PARTS
    // parts, each its own CI job: about 1,240 tests took 46 minutes in one, past the gate's 30-minute
    // shard limit, and in three parts on a CI runner one part took 15 to 16 minutes (graphty-1: 892 s
    // and 928 s of vitest, ci.yml runs 39883665524 and 39887583054, 2026-10-23), then five, now six. Most of a
    // part's time is its real-element files, run one at a time (about 20 minutes each by 2026-11-09), so
    // graphty/test/story-shards.ts splits those by time rather than by vitest's path hash, which once gave
    // graphty-4 25 minutes of them and ran it into its deadline (#6373). Each part writes its coverage
    // to its own .coverage-parts/<shard> (COVERAGE_DIR), so the parts' reports stay apart when they run side by side; "coverage-file" says
    // where for the upload. The On twins (tools/features-on.mjs) exist only under GRAPHTY_FEATURES_ON=1, which
    // these commands never set. The projects are named one by one because vitest runs a project that any one
    // --project matches, so a second "!name" would select the project the first one left out.
    ...graphtyParts.map((n) => ({
        shard: `graphty-${n}`,
        package: "graphty",
        "test-command": `cd graphty && COVERAGE_DIR=.coverage-parts/graphty-${n} pnpm exec vitest run ${GRAPHTY_PROJECTS} --shard=${n}/${GRAPHTY_PARTS} --coverage`,
        "coverage-file": `graphty/.coverage-parts/graphty-${n}/lcov.info`,
        "needs-browser": true,
    })),
    // LargeGraph.*.real-element.test.tsx, the `large-graph` project, one file per part: as one file of 549 s
    // locally it ran past the file guard's 1,560 s (tools/test-wait-guard.mjs) on a 4-core runner, about 3.2 times
    // slower (run 42135560695). Vitest's --shard gives each of as many parts as there are files exactly one, and
    // each file is planned at under half the guard, so a job fits its 30-minute limit with a re-run of its file.
    // Its pickers on 50,000 nodes pin their own experiments, so the On twins would repeat it: no twin runs it. No
    // coverage: it would slow the files further, and the graphty parts measure the source.
    ...Array.from({ length: LARGE_GRAPH_PARTS }, (_, i) => ({
        shard: `graphty-large-graph-${i + 1}`,
        package: "graphty",
        "test-command": `cd graphty && pnpm exec vitest run --project=large-graph --shard=${i + 1}/${LARGE_GRAPH_PARTS}`,
        "needs-browser": true,
        local: "when-paths-change",
    })),
    // The bad-input sweep in WebKit, Safari's engine (issue #11112: the owner's paste freeze was likely on an iPad),
    // with the clipboard readable and with it refused (graphty/vitest.config.ts, badInputWebkitProject). No coverage:
    // v8 coverage cannot instrument WebKit, and the graphty parts measure the same source in Chromium.
    {
        shard: "graphty-bad-input-webkit",
        package: "graphty",
        "test-command":
            "cd graphty && pnpm exec vitest run --project=bad-input-webkit --project=bad-input-webkit-no-clipboard",
        "needs-browser": true,
        browsers: "chromium webkit",
        local: "when-paths-change",
    },
    // graphty's stories: every play function run as a test, as graphty-element's storybook shards
    // do. No coverage: the stories exercise the same source the graphty shard measures.
    {
        shard: "graphty-storybook",
        package: "graphty",
        "test-command": "cd graphty && pnpm exec vitest run --project=storybook",
        "needs-browser": true,
    },
    // remote-logger - single shard (has browser tests)
    {
        shard: "remote-logger",
        package: "remote-logger",
        "test-command": "pnpm exec nx run remote-logger:coverage --exclude-task-dependencies",
        "needs-browser": true,
    },
    // visual-review - single shard (Node.js, plus Chromium for the review page and capture tests;
    // coverage counts trusted/lib, trusted/gate.mjs and capture/)
    {
        shard: "visual-review",
        package: "visual-review",
        "test-command": "pnpm exec nx run visual-review:coverage --exclude-task-dependencies",
        "needs-browser": true,
    },
    // compact-mantine - single shard (uses Playwright for browser-based vitest)
    {
        shard: "compact-mantine",
        package: "compact-mantine",
        "test-command": "pnpm exec nx run compact-mantine:coverage --exclude-task-dependencies",
        "needs-browser": true,
    },
    // graphty-element default tests (Node.js, no browser)
    // The timing benchmarks (the bench and browser-bench projects) gate nothing: a stopwatch on a
    // busy machine measures the machine. They run in ci.yml's advisory "performance" job; what
    // they time is pinned here by counts (repaint.test.ts, round-trip.test.ts, bulk-teardown.test.ts).
    ...Array.from({ length: ELEMENT_DEFAULT_PARTS }, (_, i) => i + 1).map((n) => ({
        shard: `graphty-element-default-${n}`,
        package: "graphty-element",
        "test-command": `cd graphty-element && pnpm exec vitest run --project=default --project=mesh --shard=${n}/${ELEMENT_DEFAULT_PARTS} --reporter=blob ${ELEMENT_REPORTERS} --coverage`,
        // test/packaging/program-wasm.test.ts runs the pages it builds with Vite and webpack in Chromium.
        "needs-browser": true,
    })),
    // graphty-element browser tests (ELEMENT_BROWSER_PARTS shards)
    // Note: Using both blob and default reporters to capture test results and show failures in logs
    // "minimum-work" runs the tests of "the picture is final" again with every frame doing the least
    // work it can (graphty-element/src/managers/minimumWork.ts, issue #4218).
    ...Array.from({ length: ELEMENT_BROWSER_PARTS }, (_, i) => i + 1).map((n) => ({
        shard: `graphty-element-browser-${n}`,
        package: "graphty-element",
        "test-command": `cd graphty-element && pnpm exec vitest run --project=browser --project=interactions --project=xr --project=minimum-work --shard=${n}/${ELEMENT_BROWSER_PARTS} --reporter=blob ${ELEMENT_REPORTERS} --coverage`,
        "needs-browser": true,
        // 935 s for the browser and storybook shards together (2026-10-06); a push that changes
        // only the element's source is left to CI here.
        local: "when-paths-change",
        // The helpers the browser and interaction tests import, which vitest does not list.
        "local-paths": ["graphty-element/test/helpers/", "graphty-element/test/interactions/"],
    })),
    // The element drawn on WebGPU, on SwiftShader because no shard has a card: the five shards above launch
    // Chromium with no WebGPU, so a shader only WebGPU refuses blanked every canvas with edges unseen (#5847).
    // The frame rate is unlimited, as on the benchmark's card, so the frame-pacing tests can build a queue of frames.
    {
        shard: "graphty-element-webgpu",
        package: "graphty-element",
        "test-command": `cd graphty-element && GRAPHTY_BROWSER_GPU=swiftshader-unthrottled pnpm exec vitest run --project=browser test/browser/webgpu-renderer.test.ts test/browser/webgpu-frame-pacing.test.ts ${ELEMENT_REPORTERS}`,
        "needs-browser": true,
        local: "when-paths-change",
        "local-paths": [
            "graphty-element/test/browser/webgpu-renderer.test.ts",
            "graphty-element/test/browser/webgpu-frame-pacing.test.ts",
        ],
    },
    // The WebGPU device destroyed and the GPU process crashed under the element, on the full Chromium build.
    ...Array.from({ length: ELEMENT_GPU_LOSS_PARTS }, (_, i) => i + 1).map((n) => ({
        shard: `graphty-element-gpu-loss-${n}`,
        package: "graphty-element",
        "test-command": `cd graphty-element && pnpm exec vitest run --project=gpu-loss --shard=${n}/${ELEMENT_GPU_LOSS_PARTS} ${ELEMENT_REPORTERS}`,
        "needs-browser": true,
        local: "when-paths-change",
        "local-paths": ["graphty-element/test/gpu-loss/", "graphty-element/src/managers/RecoveringWebGPUEngine.ts"],
    })),
    // graphty-element's autosave lifecycle (design/work-protection/plan.md, step 6): the "lifecycle" project
    // launches Chromium, Firefox and WebKit itself through Playwright's library API, and Chrome for Testing
    // over the raw DevTools protocol, and reloads, closes, discards, freezes, crashes and kills pages and
    // browsers; "autosave-engines" runs the in-page autosave tests in Firefox and WebKit, and "models-webkit"
    // the model chunk's no-request test in WebKit (Chromium runs it in the browser shards). No coverage: the
    // pages run the built ./bundle. A few minutes, beside the other shards. GRAPHTY_LIFECYCLE_FULL=1
    // (the release train) adds the 50,000- and 100,000-node runs. "browsers" asks ci.yml for Firefox and
    // WebKit and their system packages.
    {
        shard: "graphty-element-lifecycle",
        package: "graphty-element",
        "test-command": `cd graphty-element && pnpm exec vitest run --project=lifecycle --project=autosave-engines --project=models-webkit ${ELEMENT_REPORTERS}`,
        "needs-browser": true,
        browsers: "chromium firefox webkit",
        // Minutes of three engines for a change a pull request rarely makes: the 6-hour full run tests it
        // (design/ci/channels-pipeline/merging.md 4.1), never a pull request.
        "full-run-only": true,
        // Never in a local run: it launches three engines for minutes, and WebKit needs system
        // packages a workstation may lack. Run it by hand with tools/run-tests.sh graphty-element-lifecycle.
        local: "never",
    },
    // The style fidelity gate over every oracle (graphty-element/test/fidelity/oracle-report.test.ts, 563 samples
    // against the programs' own drawings): a sample fails only when an element fails a property that
    // oracle-known-failures.json does not list. Pull requests run its 28-sample subset (oracle-scorecard.test.ts, in
    // the browser shards); the whole set drifted red unseen for a week with nothing running it (issue #4270), so the
    // 6-hour full run runs it, in slices of every 4th sample (GRAPHTY_ORACLE_SLICE). Timed on ubuntu-24.04 runners
    // without a GPU (a dispatch of ci.yml with these four shards, run 40890370190, 2026-10-29): 285 to 355 s of
    // samples a slice, 6 to 8 minutes a job with its setup, against the job's 30; 807 s for all 563 on the
    // workstation. The gate's elements are the same with and without a GPU, and on the runner and the workstation
    // (#4270); only the raster regions differ, and they are reported, never gated. No coverage: the fidelity
    // project measures none.
    ...[1, 2, 3, 4].map((n) => ({
        shard: `graphty-element-fidelity-${n}`,
        package: "graphty-element",
        "test-command": `cd graphty-element && GRAPHTY_ORACLE_SLICE=${n}/4 pnpm exec vitest run --project=fidelity test/fidelity/oracle-report.test.ts ${ELEMENT_REPORTERS}`,
        "needs-browser": true,
        "full-run-only": true,
        // every oracle's rasterized PNG, Git LFS objects (about 48 MB)
        lfs: "graph-io/test/fidelity/oracles/*.png",
        // Minutes of browser per slice; npx vitest run --project=fidelity test/fidelity/oracle-report.test.ts by hand.
        local: "never",
    })),
    // Every graph-io-fidelity sample drawn on "objects" and on "batched" and compared pixel by pixel
    // (graphty-element/test/render-parity/graph-io-fidelity-paths.test.ts, issue #11071): a sample that differs and
    // graph-io-fidelity-paths.json does not list fails. Full run only, in slices of every 4th sample
    // (VITE_PARITY_FIDELITY_SLICE), as the fidelity gate above; the render-parity shards leave it out.
    ...[1, 2, 3, 4].map((n) => ({
        shard: `graphty-element-render-parity-fidelity-${n}`,
        package: "graphty-element",
        "test-command": `cd graphty-element && GRAPHTY_BROWSER_GPU=swiftshader VITE_PARITY_FIDELITY=1 VITE_PARITY_FIDELITY_SLICE=${n}/4 pnpm exec vitest run --project=render-parity test/render-parity/graph-io-fidelity-paths.test.ts ${ELEMENT_REPORTERS}`,
        "needs-browser": true,
        "full-run-only": true,
        local: "never",
    })),
    // The whole forced-batched project: the browser and interaction suites again with "batched" as the default
    // render path (graphty-element/vitest.config.ts; test/forced-batched/skipped.json lists the files it leaves out).
    // The browser shards run them on the objects path only. With only its fidelity scorecard in the full run, a
    // batched-path defect that turned 37 of 41 samples white (#8221) and a master change that broke 10 of its tests
    // (#8483) went unseen until a local run (#8513). render-proof.yml ran the whole project in 98 minutes on
    // ubuntu-24.04 without a GPU (run 42466940961, 2026-11-08, 542 files; 629 by 2026-11-16), about 6,300 s of tests
    // now: split like the browser shards, about 525 s a part against the 900 s shard budget. No coverage (the browser
    // shards measure it). Its oracle-scorecard.test.ts decodes oracle pictures, Git LFS objects.
    // On a pull request it runs whenever the browser shards do: the bins of the files the change selected, or, when
    // the change runs graphty-element whole (a test/data file, package.json, a vitest config, a dependency's build),
    // these twelve shards whole ("pack-whole": false: packed into bins of a few minutes each, its 629 files planned
    // 64 jobs, each paying a job's setup). It used to run only as selected files, and only for a change to a browser
    // test or the render path: a whole-package change then ran no batched test at all, which is how #9069 (a
    // GraphStore.ts change) and the Babylon 9 upgrade (#8958) merged with no batched coverage (#9165).
    ...Array.from({ length: ELEMENT_BROWSER_PARTS }, (_, i) => i + 1).map((n) => ({
        shard: `graphty-element-forced-batched-${n}`,
        package: "graphty-element",
        "test-command": `cd graphty-element && pnpm exec vitest run --project=forced-batched --project=minimum-work-batched --shard=${n}/${ELEMENT_BROWSER_PARTS} ${ELEMENT_REPORTERS}`,
        "needs-browser": true,
        "pack-whole": false,
        // every oracle's rasterized PNG (about 48 MB, the fidelity slices' cached pull), since a glob of the
        // scorecard's 28 would mean reading its sample list when this file is imported
        lfs: "graph-io/test/fidelity/oracles/*.png",
        // An hour and a half of browser in all; tools/run-tests.sh graphty-element-forced-batched-<n> by hand.
        local: "never",
    })),
    // The batched render path on WebGPU and in WebKit, which no other shard draws it on: the forced-batched shards
    // launch Chromium with no WebGPU, and the browser shards draw objects (#9165). Full run only, like the fidelity
    // slices. "batched-webgpu" runs the forced-batched project's files that run only where the run asked for a GPU
    // (they read GRAPHTY_BROWSER_GPU or navigator.gpu; listed when the job runs, so a new one joins by itself).
    // "render-parity-<engine>" draws every captured story under "objects" twice and "batched" once and fails on a
    // pixel that differs (test/render-parity/stories.test.ts, design/rendering/row-renderer.md 7): on WebGL and on
    // WebGPU in Chromium (SwiftShader), and in WebKit's WebGL2, the engine an iPad draws with.
    // "pull-request": "stories": a pull request that adds or changes a graphty-element story draws only those stories,
    // all three engines in one job (tools/test-select.mjs parityBins(), #9274; a story added by a fix turned the full
    // run red, #9259). "story-ms": a story's three loads on that engine, with the run's start shared out: the full
    // run's Run tests step over its 391 stories (run 44799180458, 2026-11-20: 847, 1,443 and 409 s).
    // "batched-webgpu" is split in two (vitest --shard, by file count): as one job it ran 22 to 25 minutes of its
    // 26-minute deadline (full runs 45337267625 and 45503798998), and with three more files and a runner a quarter
    // slower it reached the deadline (#10085). On that slow runner each part holds about 12.5 minutes of files.
    ...[1, 2].map((n) => ({
        shard: `graphty-element-batched-webgpu-${n}`,
        package: "graphty-element",
        "test-command": String.raw`cd graphty-element && GRAPHTY_BROWSER_GPU=swiftshader-unthrottled pnpm exec vitest run --project=forced-batched --shard=${n}/2 $(grep -rlE 'GRAPHTY_BROWSER_GPU|navigator\.gpu' test/browser test/interactions --include='*.test.ts' | grep -v '\.bench\.') ${ELEMENT_REPORTERS}`,
        "needs-browser": true,
        "full-run-only": true,
        local: "never",
    })),
    // Hover, click and edges in motion in WebKit on both render paths (the "interactions-webkit" project: pick-parity's
    // at-rest cases and edges-follow's ngraph and glide cases, with Playwright's mouse). Pictures alone are compared
    // in WebKit by render-parity-webkit; this is where a WebKit-only pick or edge-follow failure shows. Full run only.
    {
        shard: "graphty-element-interactions-webkit",
        package: "graphty-element",
        "test-command": `cd graphty-element && pnpm run test:interactions-webkit ${ELEMENT_REPORTERS}`,
        "needs-browser": true,
        browsers: "chromium webkit",
        "full-run-only": true,
        local: "never",
    },
    // "render-parity-webgpu" is split in three (VITE_PARITY_PART, every third story file in stories.test.ts; the
    // project's other files run in the first part): as one job it reached its 26-minute deadline with stories still
    // to draw, stopped in whichever story was running then (Sets FilterToASet, then SelectionHighlight Scale, 5 and
    // 3 s in; full run 46266064746, #10695), after node-batch.test.ts and more stories joined the project. Only the
    // first part draws a pull request's changed stories ("pull-request": "stories"): a named list is drawn whole.
    // "render-parity-webgl" is split in two the same way: as one job it ran 24 of its 26 minutes (full run
    // 46876805121, stories.test.ts 1,138 s), and on a runner a fifth slower it reached the deadline mid-story
    // (NodeEffects Shockwave, full run 46709739021, #11192).
    ...[
        ...[1, 2].map((n) => ({
            engine: `webgl-${n}`,
            env: `GRAPHTY_BROWSER_GPU=swiftshader VITE_PARITY_RENDERER=webgl VITE_PARITY_PART=${n}/2`,
            spec: n === 1 ? "" : " test/render-parity/stories.test.ts",
            storyMs: n === 1 ? 2_200 : undefined,
        })),
        ...[1, 2, 3].map((n) => ({
            engine: `webgpu-${n}`,
            env: `GRAPHTY_BROWSER_GPU=swiftshader VITE_PARITY_RENDERER=webgpu VITE_PARITY_PART=${n}/3`,
            spec: n === 1 ? "" : " test/render-parity/stories.test.ts",
            storyMs: n === 1 ? 3_700 : undefined,
        })),
        { engine: "webkit", env: "GRAPHTY_PARITY_BROWSER=webkit", browsers: "chromium webkit", storyMs: 1_100 },
    ].map(({ engine, env, browsers, spec = "", storyMs }) => ({
        shard: `graphty-element-render-parity-${engine}`,
        package: "graphty-element",
        "test-command": `cd graphty-element && ${env} pnpm exec vitest run --project=render-parity${spec} ${ELEMENT_REPORTERS}`,
        "needs-browser": true,
        ...(browsers ? { browsers } : {}),
        "full-run-only": true,
        ...(storyMs === undefined ? {} : { "pull-request": "stories", "story-ms": storyMs }),
        local: "never",
    })),
    // graphty-element storybook tests (5 shards). Under v8 coverage a storybook browser session slows
    // down as it runs more stories (after about 100 to 120, each takes ten times as long and they
    // hit the 30 s timeout), so each shard is kept well under 100 stories.
    // Note: Using both blob and default reporters to capture test results and show failures in logs
    // These shards need no Storybook server and no storybook-static artifact: the
    // storybook vitest project composes each story through Vite in the browser via
    // @storybook/addon-vitest, and that plugin only starts a Storybook when it is given
    // a storybookScript, which graphty-element/vitest.config.ts does not set. A step that
    // served the static build on port 9026 was removed; nothing in the repository has
    // referred to that port since.
    ...[1, 2, 3, 4, 5].map((n) => ({
        shard: `graphty-element-storybook-${n}`,
        package: "graphty-element",
        "test-command": `cd graphty-element && pnpm exec vitest run --project=storybook --shard=${n}/5 --reporter=blob ${ELEMENT_REPORTERS} --coverage`,
        "needs-browser": true,
        local: "when-paths-change",
        // Storybook's own config (the vitest project's configDir) and the story helpers.
        "local-paths": ["graphty-element/.storybook/", "graphty-element/stories/"],
    })),
];

const on = (...projects) => projects.map((p) => `--project=${p}-${ON_SUFFIX}`).join(" ");

/**
 * The "On" configuration (design/ci/channels-pipeline/features.md, section 7.3): the graphty-element and
 * graphty shards again with every declared experiment switched on, through the "<project>-features-on"
 * vitest projects (tools/features-on.mjs), which exist only under GRAPHTY_FEATURES_ON=1. The same commands as their Off twins without coverage (judged on
 * the Off run) or a blob report (the Off run's reports are the ones merged). "pull-request": "selected": on a
 * pull request only the bins of the files its change selected run (plan()), so a change that breaks a twin fails
 * its own pull request (issue #7847: about 10 such changes reached the full run in two weeks); a whole twin
 * family (an everything change, a config change) runs only in a full run. They exist only while graphty-element declares an
 * experiment: with none, On would equal Off, and SHARDS holds no On shard at all. `flags: "on"` makes
 * tools/results/run-group.mjs file their results under the store's flags=on variant.
 */
export const FEATURES_ON_SHARDS = [
    {
        shard: `graphty-element-default-${ON_SUFFIX}`,
        package: "graphty-element",
        "test-command": `cd graphty-element && ${ON_ENV}=1 pnpm exec vitest run ${on("default", "mesh")} ${ELEMENT_REPORTERS}`,
        // As its Off twin: test/packaging/program-wasm.test.ts runs the pages it builds in Chromium.
        "needs-browser": true,
    },
    ...Array.from({ length: ELEMENT_BROWSER_PARTS }, (_, i) => i + 1).map((n) => ({
        shard: `graphty-element-browser-${ON_SUFFIX}-${n}`,
        package: "graphty-element",
        "test-command": `cd graphty-element && ${ON_ENV}=1 pnpm exec vitest run ${on("browser", "interactions", "xr")} --shard=${n}/${ELEMENT_BROWSER_PARTS} ${ELEMENT_REPORTERS}`,
        "needs-browser": true,
    })),
    ...[1, 2, 3, 4, 5].map((n) => ({
        shard: `graphty-element-storybook-${ON_SUFFIX}-${n}`,
        package: "graphty-element",
        "test-command": `cd graphty-element && ${ON_ENV}=1 pnpm exec vitest run ${on("storybook")} --shard=${n}/5 ${ELEMENT_REPORTERS}`,
        "needs-browser": true,
    })),
    ...graphtyParts.map((n) => ({
        shard: `graphty-${ON_SUFFIX}-${n}`,
        package: "graphty",
        "test-command": `cd graphty && ${ON_ENV}=1 pnpm exec vitest run ${on("browser", "real-element")} --shard=${n}/${GRAPHTY_PARTS}`,
        "needs-browser": true,
    })),
    {
        shard: `graphty-storybook-${ON_SUFFIX}`,
        package: "graphty",
        "test-command": `cd graphty && ${ON_ENV}=1 pnpm exec vitest run ${on("storybook")}`,
        "needs-browser": true,
    },
].map((s) => ({ ...s, "pull-request": "selected", local: "never", flags: "on" }));

export const SHARDS = FEATURES_DECLARED ? [...OFF_SHARDS, ...FEATURES_ON_SHARDS] : OFF_SHARDS;

/**
 * The shards ci.yml's story-tests job runs with their screenshots, each with its visual-review project (its
 * matrix's `shard` and `project` values; a test checks the two agree). Each one's screenshot run is a results
 * family of its own, `<family>-shots` (tools/results/run-group.mjs groupFamily()), whose quarantines only the
 * results store holds, and its inputs key holds the project's `visual-baselines/<project>` tree.
 */
export const STORY_PROJECTS = {
    "graphty-storybook": "graphty",
    "graphty-element-storybook-1": "graphty-element",
    "algorithms-browser": "algorithms",
    "cytoscape-extensions": "cytoscape-extensions",
    layout: "layout",
    "compact-mantine": "compact-mantine",
    "graph-io-browser": "graph-io-fidelity",
};

/** The shards ci.yml's story-tests job runs with their screenshots (STORY_PROJECTS' keys). */
export const STORY_SHARDS = Object.keys(STORY_PROJECTS);

/**
 * How ci.yml's story-tests job runs each STORY_SHARDS entry: its matrix's `command` without a leg's `--shard=N/M`,
 * and `lfs`, what its Git LFS pull fetches beyond the project's baselines and the pinned fonts (a test checks they
 * agree). A base check of a `-shots` variant runs one story file this way (tools/results/cli.mjs baseCheck()),
 * building the shard's package and `build`, the nx projects its stories import beyond it (the story-tests job has
 * every package's build).
 */
export const STORY_RUNS = {
    "graphty-storybook": { command: "cd graphty && pnpm exec vitest run --project=storybook" },
    "graphty-element-storybook-1": { command: "cd graphty-element && pnpm exec vitest run --project=storybook" },
    "algorithms-browser": { command: "cd algorithms && pnpm exec vitest run --config vitest.storybook.config.ts" },
    "cytoscape-extensions": {
        command: "cd cytoscape-extensions && pnpm exec vitest run --config vitest.storybook.config.ts",
    },
    layout: { command: "cd layout && pnpm exec vitest run --config vitest.storybook.config.ts" },
    "compact-mantine": { command: "cd compact-mantine && pnpm exec vitest run --config vitest.storybook.config.ts" },
    "graph-io-browser": {
        command: "cd graph-io && pnpm exec vitest run --config vitest.storybook.config.ts",
        lfs: ",graph-io/test/fidelity/oracles/*.png",
        // the fidelity stories draw with graphty-element's source, which imports the other packages' builds
        build: ["graphty-element"],
    },
};

/**
 * Shards too short to be worth a runner of their own (one to four minutes each, most of it
 * setup) run one after another in a single job. A group job runs only its affected members, and
 * every member runs even when an earlier one failed, so one job reports every failure. Without
 * the groups a full run would ask for 42 test runners at once; with them it asks for 27.
 *
 * Each group is kept under about 15 minutes so no test job holds up a pull request's CI or a
 * re-run of one failed job. A full run runs every member, so a group must also fit its test step's
 * deadline (TEST_STEP_LIMIT_MS) on a slow runner: GROUP_MEMBER_SECONDS holds each member's slowest
 * measured time, and tools/ci-workflows.test.mjs fails a member with no measurement or a group that
 * does not fit. Every member is measured before it joins a group (#7848).
 * Their own jobs: graph-io (8.1 minutes of vitest; small-node took 13 to 21 minutes with it),
 * graph-io-storybook-1 and -2 (13.8 minutes of vitest together; small-browser hit its 30 minute limit with it, #5631),
 * graphty-1 to graphty-6 (about 105 minutes in all, see SHARDS), graphty-large-graph-1 to -6 (one file each, at most about 6 minutes)
 * graphty-storybook (2.1 minutes; small-browser took over 64 minutes with the graphty shards in it)
 * and graphty-element-gpu-loss-1 and -2 (11.2 minutes of vitest in full run 42255498419; small-browser took 28 minutes
 * with it and reached its deadline before the layout and cytoscape-extensions storybooks ran, #6035)
 * and graphty-element-webgpu (143 to 312 s of vitest on SwiftShader; it joined small-browser unmeasured and
 * the group's step took 24 min 58 s of its 26 minute deadline in full run 43547830976, #7848)
 * and compact-mantine (400 to 491 s, two fifths of small-browser: with it the group's members took 1,257 s of its
 * 1,560 s deadline in full run 47723964456, and 1,253 s in 51735999618, #12075).
 */
export const GROUPS = {
    "small-node": [
        "graph-format",
        "graph-samples",
        "babylonjs-map",
        "babylonjs-models",
        "cytoscape-extensions",
        "cytoscape-extensions-cytoscape-versions",
        "layout",
        "algorithms-default",
    ],
    "small-browser": [
        "algorithms-browser",
        "graph-io-browser",
        "remote-logger",
        "visual-review",
        "webgpu-graph-algorithms-browser",
        "algorithms-storybook",
        "layout-storybook",
        "cytoscape-extensions-storybook",
    ],
};

/**
 * Each group member's slowest time (seconds, its command's tries summed) in the 72 full runs of 2026-11-27 to
 * 2026-12-25, from the pipeline health dashboard's group view (ci.full_group_member_time); graph-format,
 * graph-samples, babylonjs-map and babylonjs-models keep their 2026-11-14 entries. Three runs were too few: runners
 * differ by a fifth (compact-mantine took 400 s of vitest in full run 44873487083 and 478 s in 51735999618), and
 * every member ran past its entry (#12075). Remeasure from that view when a member is added or the dashboard flags
 * one as stale.
 */
export const GROUP_MEMBER_SECONDS = {
    "graph-format": 78,
    "graph-samples": 39,
    "babylonjs-map": 3,
    // Measured locally on 2026-11-14 (about 2 s of vitest with coverage); remeasure from the group job's log.
    "babylonjs-models": 4,
    "cytoscape-extensions": 22,
    "cytoscape-extensions-cytoscape-versions": 35,
    layout: 62,
    "algorithms-default": 49,
    "algorithms-browser": 7,
    "graph-io-browser": 27,
    "remote-logger": 25,
    "visual-review": 292,
    "webgpu-graph-algorithms-browser": 98,
    "algorithms-storybook": 139,
    "layout-storybook": 38,
    "cytoscape-extensions-storybook": 82,
};

// Group members whose lcov.info coverage.yml merges, and tools/merge-coverage.sh feeds to Coveralls. The webgpu browser smoke never uploaded coverage (the node shards measure the
// package); graphty-storybook, algorithms-storybook, layout-storybook and cytoscape-extensions-storybook write none (their packages' own shards measure them); nor does
// graph-io-browser (the graph-io shard measures graph-io).
// Nor do the On shards: coverage is judged on the Off run.
const NO_COVERAGE = new Set([
    "webgpu-graph-algorithms-browser",
    "graphty-element-webgpu",
    ...Array.from({ length: ELEMENT_GPU_LOSS_PARTS }, (_, i) => `graphty-element-gpu-loss-${i + 1}`),
    "graphty-storybook",
    ...Array.from({ length: LARGE_GRAPH_PARTS }, (_, i) => `graphty-large-graph-${i + 1}`),
    "graphty-bad-input-webkit",
    "algorithms-storybook",
    "graph-io-storybook-1",
    "graph-io-storybook-2",
    "layout-storybook",
    "cytoscape-extensions-storybook",
    "graph-io-browser",
    ...FEATURES_ON_SHARDS.map((s) => s.shard),
]);
/**
 * Whether a shard writes an lcov report: its command runs coverage and NO_COVERAGE does not exclude it.
 * @param shard a SHARDS entry
 * @returns true when the shard's coverage is uploaded and merged
 */
const writesCoverage = (shard) =>
    !NO_COVERAGE.has(shard.shard) && /(--coverage|:coverage)\b/.test(shard["test-command"]);

// The shards a full run uploads coverage for, by name: tools/merge-coverage.sh --ci fails naming any whose
// coverage-<shard> report is missing, so a shard cut before it wrote its report never lowers the merged total
// silently (#11949).
export const COVERAGE_SHARDS = SHARDS.filter((s) => writesCoverage(s)).map((s) => s.shard);

// Packages whose coverage ci.yml uploads in steps of their own.
const OWN_UPLOAD = new Set(["graphty-element", "webgpu-graph-algorithms"]);

/**
 * Where a shard's lcov report is: its own "coverage-file", else its package's coverage directory.
 * @param shard a SHARDS entry
 * @returns the path from the repository root
 */
const coverageFile = (shard) => shard["coverage-file"] ?? shard.package + "/coverage/lcov.info";

/**
 * The matrix entry of one group, holding only the members a run must test.
 * @param name the group's name
 * @param members the SHARDS entries to run, in order
 * @returns a matrix entry; "members" names its shards; "lfs" the Git LFS paths they read; "coverage" lists "<shard>=<lcov path>" pairs, space separated
 */
export function groupEntry(name, members) {
    const steps = members.map((m) => `echo "==> ${m.shard}"; (${ciCommand(m)}) || failed="$failed ${m.shard}"`);
    const browsers = [...new Set(members.flatMap((m) => m.browsers?.split(" ") ?? []))].join(" ");
    return {
        shard: name,
        package: members.map((m) => m.package).join(" "),
        // Each member by name, so a job that runs beside one shard (ci.yml's story-tests legs) finds
        // it in the matrix as '"<shard>"' whether it runs alone or in its group.
        members: members.map((m) => m.shard),
        "test-command": `failed=""; ${steps.join("; ")}; if [ -n "$failed" ]; then echo "::error::failed:$failed"; exit 1; fi`,
        "needs-browser": members.some((m) => m["needs-browser"]),
        // every browser a member asks for (ci.yml installs them), as one shard's "browsers"
        ...(browsers ? { browsers } : {}),
        // the Git LFS paths its members read, comma separated as `git lfs pull --include` takes them
        lfs: members
            .map((m) => m.lfs)
            .filter(Boolean)
            .join(","),
        coverage: members
            .filter((m) => writesCoverage(m))
            .map((m) => `${m.shard}=${coverageFile(m)}`)
            .join(" "),
    };
}

/**
 * A shard's command as CI's test job runs it: through tools/results/run-group.mjs, which runs it through the
 * quarantine wrapper (tools/test-quarantine.mjs runShard()), so a flaky or quarantined
 * test does not fail the shard (the checkout's tools/test-quarantine.json; the failed test files are run once more), and
 * then writes one record per try to the results store when RESULTS_URL is set. On unless
 * GRAPHTY_TEST_QUARANTINE=0, which CI does not set: then the wrapper only runs the command.
 * @param shard a SHARDS entry
 * @returns a shell command
 */
export function ciCommand(shard) {
    const escapedQuote = String.raw`'\''`;
    const quoted = `'${shard["test-command"].replaceAll("'", escapedQuote)}'`;
    return `node tools/results/run-group.mjs ${shard.shard} ${quoted}`;
}

/**
 * The test job's matrix: every shard of an affected package, short ones folded into their group.
 * @param affected package directory names
 * @param [only] shard names: when given, every other shard is left out
 * @param [light] tools/test-select.mjs --plan output: its bins replace their shards, its `none` shards are left out
 * @param [pullRequest] leave out the "full-run-only" shards and their bins, and every "pull-request": "selected"
 *   shard but its selected bins (--only naming one plans it either way)
 * @param [shards] the shards to plan from (for tests)
 * @returns the matrix's include list
 */
export function plan(affected, only, light, pullRequest = false, shards = SHARDS) {
    const grouped = new Set(Object.values(GROUPS).flat());
    // a light plan's binned and empty shards run as bins, or not at all
    const replaced = new Set([...(light?.none ?? []), ...(light?.bins ?? []).flatMap((b) => b.covers ?? [b.shard])]);
    const runs = (s) => !s?.["full-run-only"] || !pullRequest || only !== undefined;
    // a "pull-request": "selected" shard runs on a pull request only as bins of the files the change selected
    const whole = (s) => runs(s) && (s?.["pull-request"] !== "selected" || !pullRequest || only !== undefined);
    // a shard runs when its package is affected, or one its "affected-by" names (a dependency nx cannot see)
    const touched = (s) => [s.package, ...(s["affected-by"] ?? [])].some((p) => affected.includes(p));
    const wanted = (s) =>
        touched(s) && (only === undefined || only.includes(s.shard)) && !replaced.has(s.shard) && whole(s);
    // A shard of its own uploads its coverage the way a group does, unless ci.yml has a step of its own
    // for it (graphty-element, webgpu-graph-algorithms) or it writes none.
    const include = shards
        .filter((s) => !grouped.has(s.shard) && wanted(s))
        .map((s) => {
            const e = { ...s, "test-command": ciCommand(s) };
            return OWN_UPLOAD.has(s.package) || !writesCoverage(s)
                ? e
                : { ...e, coverage: `${s.shard}=${coverageFile(s)}` };
        });
    for (const [name, names] of Object.entries(GROUPS)) {
        const members = names.map((n) => shards.find((s) => s.shard === n)).filter((s) => s && wanted(s));
        if (members.length > 0) {
            include.push(groupEntry(name, members));
        }
    }
    // The On shards go last, so with ci.yml's max-parallel the Off shards always start first.
    // a packed whole family (`whole`: its package) is left out with its package, as its shards would be; a bin of a
    // full-run-only shard with a "pull-request" mode runs on a pull request (render-parity's changed stories)
    const bins = (light?.bins ?? []).filter((b) => {
        const shard = shards.find((s) => s.shard === b.shard);
        const binRuns = runs(shard) || shard?.["pull-request"] !== undefined;
        return binRuns && (!b.whole || (touched(shard ?? { package: b.whole }) && whole(shard)));
    });
    // bins that share a `job` run in one job, one after another, each filed under its own name
    const jobs = Map.groupBy(
        bins.filter((b) => b.job),
        (b) => b.job,
    );
    const all = [
        ...include,
        ...bins.filter((b) => !b.job).map((b) => binEntry(b, shards)),
        ...[...jobs].map(([job, js]) =>
            groupEntry(
                job,
                js.map((b) => binMember(b, shards)),
            ),
        ),
    ];
    return [...all.filter((e) => e.flags !== "on"), ...all.filter((e) => e.flags === "on")];
}

/**
 * The matrix entry of one light-check bin: its shard's fields, with its own name and the command that runs only
 * its files (tools/test-select.mjs lightPlan()), without coverage. Its files are only in that command:
 * no step reads a leg's file list, and a second copy is a quarter of the job's outputs (OUTPUTS_BUDGET).
 * @param bin a lightPlan() bin
 * @param [shards] the shards to look its shard up in (plan()'s)
 * @returns a matrix entry with a `members` field
 */
export function binEntry(bin, shards = SHARDS) {
    const e = binMember(bin, shards);
    return { ...e, "test-command": ciCommand(e) };
}

/**
 * A bin as a shard of its own: binEntry() before its command goes through tools/results/run-group.mjs, as a
 * group's member (groupEntry()) is.
 * @param bin a lightPlan() bin
 * @param shards the shards to look its shard up in
 * @returns a SHARDS-like entry named after the bin
 */
function binMember(bin, shards) {
    const shard = shards.find((s) => s.shard === bin.shard);
    if (!shard || !bin.command) {
        throw new Error(`light plan bin ${bin.name} names no shard or has no command`);
    }
    // `members`: the shards it stands in for, as a group entry names its own (see groupEntry()).
    const e = {
        ...shard,
        shard: bin.name,
        members: bin.covers ?? [bin.shard],
        "test-command": bin.command,
    };
    delete e["coverage-file"];
    return e;
}

/**
 * The `Stories (<project>-<bin>)` jobs' matrix (merging.md section 4.1): one entry per story bin of the light
 * plan, with the Storybook artifact the build job uploads for its project.
 * @param [light] tools/test-select.mjs --plan output
 * @returns the matrix's include list, empty without a plan or with no story selected
 */
export function storiesPlan(light) {
    const artifactOf = Object.fromEntries(Object.entries(STORYBOOKS).map(([name, dir]) => [dir, name]));
    return (light?.storyBins ?? []).map((bin) => {
        const artifact = artifactOf[bin.storybook];
        if (!artifact) {
            throw new Error(`story bin ${bin.name} names a Storybook no build job uploads: ${bin.storybook}`);
        }
        return {
            name: bin.name,
            project: bin.project,
            artifact,
            storybook: bin.storybook,
            files: bin.files,
            ids: bin.ids,
        };
    });
}

/** GitHub's limit on the jobs one matrix may make: a larger matrix fails its job without running a leg. */
export const MATRIX_CAP = 256;

/**
 * The matrix lines a plan above MATRIX_CAP adds: its include list cut into the two Test jobs of ci.yml.
 * @param include the plan's include list, in order
 * @returns the extra GITHUB_OUTPUT lines, none when one job holds the plan
 * @throws when two jobs cannot hold it
 */
export function splitLines(include) {
    if (include.length <= MATRIX_CAP) return [];
    // ponytail: two Test jobs hold 512; a third job in ci.yml when a plan ever passes that
    if (include.length > 2 * MATRIX_CAP) {
        throw new Error(`the plan made ${include.length} Test jobs; ci.yml's two Test jobs hold ${2 * MATRIX_CAP}`);
    }
    return [include.slice(0, MATRIX_CAP), include.slice(MATRIX_CAP)].map(
        (part, i) => `test-matrix-${i + 1}=${JSON.stringify({ include: part })}`,
    );
}

/** The fields a leg of the slim test-matrix leaves out: only the Test jobs run a leg, from test-matrix-1/2. */
const SLIM_DROPS = new Set(["test-command", "ids", "local-paths"]);

/**
 * The test-matrix line: the whole plan, or, when splitLines cut it in two, a slim index of its legs that still
 * names every shard, member and package (ci.yml tests test-matrix with contains() for those).
 * @param include the plan's include list, in order
 * @returns the GITHUB_OUTPUT line
 */
export function matrixLine(include) {
    const listed =
        include.length <= MATRIX_CAP
            ? include
            : include.map((leg) => Object.fromEntries(Object.entries(leg).filter(([k]) => !SLIM_DROPS.has(k))));
    return `test-matrix=${JSON.stringify({ include: listed })}`;
}

/**
 * What GitHub's "Job outputs exceed 1,048,576 bytes" allows, in characters: it counts two bytes a character. Plans
 * of 515,537 characters passed (run 42083308906) and one of 527,912 failed (run 42116998023), either side of this.
 */
export const OUTPUTS_LIMIT = 1_048_576 / 2;
/** The characters a plan's outputs may hold; the rest of the limit is for the job's other outputs and for margin. */
export const OUTPUTS_BUDGET = (OUTPUTS_LIMIT * 7) / 8;

/**
 * Every test and stories GITHUB_OUTPUT line of a plan. A light plan too large for the job's outputs, or for the two
 * Test jobs, runs whole shards in place of its bins: their commands name no files, so their size does not depend
 * on the change, and each runs every file its bins would have. The shards that selected nothing stay out, and the
 * story bins stay as planned.
 * @param affected package directory names
 * @param [only] shard names: when given, every other shard is left out
 * @param [light] tools/test-select.mjs --plan output
 * @param [pullRequest] leave out the "full-run-only" shards and their bins
 * @param [shards] the shards to plan from (for tests)
 * @returns the lines, in order
 * @throws when even whole shards do not fit, so the reason is not left to GitHub's annotation
 */
export function outputLines(affected, only, light, pullRequest = false, shards = SHARDS) {
    const stories = storiesPlan(light);
    const storyLines = [`stories-matrix=${JSON.stringify({ include: stories })}`, `stories-count=${stories.length}`];
    const lines = (include) => [
        matrixLine(include),
        `test-count=${include.length}`,
        ...splitLines(include),
        ...storyLines,
    ];
    const size = (out) => out.join("").length;
    const include = plan(affected, only, light, pullRequest, shards);
    const planned = include.length <= 2 * MATRIX_CAP ? lines(include) : null;
    if (planned && size(planned) <= OUTPUTS_BUDGET) return planned;
    // a selected bin runs whether or not nx calls its package affected (plan()), so its whole shard must too
    const selected = new Set((light?.bins ?? []).filter((b) => !b.whole).flatMap((b) => b.covers ?? [b.shard]));
    const packages = shards.filter((s) => selected.has(s.shard)).map((s) => s.package);
    const whole = lines(plan([...affected, ...packages], only, { none: light?.none }, pullRequest, shards));
    const sizes = whole.map((l) => `${l.slice(0, l.indexOf("="))} ${l.length}`).join(", ");
    if (size(whole) > OUTPUTS_BUDGET) {
        throw new Error(`the job's outputs hold more than ${OUTPUTS_BUDGET} characters even as whole shards: ${sizes}`);
    }
    console.error(
        `::warning::the plan's ${include.length} test bins do not fit a job's outputs; shards run whole: ${sizes}`,
    );
    return whole;
}

/**
 * Whether the checked-out commit has a vitest project this shard names. A full run's candidate is often older than
 * the workflow, whose tools/ are overlaid on it (tools/own-tools-overlay.test.mjs), so SHARDS can name a project the
 * commit does not have yet; vitest then fails with "No projects matched the filter" (#5996). Such an older commit
 * still runs those tests, in the project that held them before. A shard with no --project, or whose config file is
 * not there to read, fits: only a project that is certainly missing leaves a shard out.
 * @param shard a SHARDS entry
 * @param [root] the checkout
 * @returns false when the shard's config holds none of the projects it names
 */
export function fitsCheckout(shard, root = fileURLToPath(new URL("..", import.meta.url))) {
    const command = shard["test-command"];
    const projects = [...command.matchAll(/--project=(\S+)/g)].map((m) => m[1].replace(`-${ON_SUFFIX}`, ""));
    const config = join(root, shard.package, /--config[= ](\S+)/.exec(command)?.[1] ?? "vitest.config.ts");
    if (projects.length === 0 || !existsSync(config)) return true;
    const text = readFileSync(config, "utf8");
    return projects.some((p) => text.includes(`"${p}"`));
}

/**
 * The --only argument as a list of shard names.
 * @param arg the argument's JSON text, or undefined when it was not given
 * @returns the names, or undefined for no filter
 * @throws when it is not a non-empty JSON array of shard names
 */
export function parseOnly(arg) {
    if (arg === undefined) return undefined;
    const asked = JSON.parse(arg);
    if (!Array.isArray(asked) || asked.length === 0) {
        throw new Error("--only needs a non-empty JSON array of shard names");
    }
    // "features-on" names every On shard: ci.yml's dispatch with shards='["features-on"]' runs the On
    // configuration for one branch on demand.
    const on = SHARDS.filter((s) => s.flags === "on").map((s) => s.shard);
    if (asked.includes(ON_SUFFIX) && on.length === 0) {
        throw new Error("--only features-on: graphty-element declares no experiment, so there is no On shard");
    }
    const only = asked.flatMap((n) => (n === ON_SUFFIX ? on : [n]));
    const unknown = only.filter((n) => !SHARDS.some((s) => s.shard === n));
    if (unknown.length > 0) {
        throw new Error(`--only names shards that do not exist: ${unknown.join(", ")}`);
    }
    return only;
}

function main() {
    const { values, positionals } = parseArgs({
        options: { only: { type: "string" }, plan: { type: "string" }, "pull-request": { type: "boolean" } },
        allowPositionals: true,
    });
    const [allArg, affectedArg] = positionals;
    if (allArg === undefined || affectedArg === undefined) {
        console.error(
            "usage: node tools/ci-test-matrix.mjs <all-projects-json> <affected-projects-json> [--only <shards-json>] [--plan <file>] [--pull-request]",
        );
        process.exit(2);
    }
    let only;
    try {
        only = parseOnly(values.only);
    } catch (e) {
        console.error(e.message);
        process.exit(2);
    }
    const all = new Set(JSON.parse(allArg).map(dirName));
    const affected = JSON.parse(affectedArg).map(dirName);

    const unknown = [...new Set(SHARDS.map((s) => s.package))].filter((p) => !all.has(p));
    const ungroupable = Object.values(GROUPS)
        .flat()
        .filter((n) => !SHARDS.some((s) => s.shard === n));
    if (unknown.length > 0) {
        console.error(`test shards name packages nx does not know: ${unknown.join(", ")}`);
    }
    if (ungroupable.length > 0) {
        console.error(`groups name shards that do not exist: ${ungroupable.join(", ")}`);
    }
    if (unknown.length > 0 || ungroupable.length > 0) {
        process.exit(1);
    }

    const light = values.plan === undefined ? undefined : JSON.parse(readFileSync(values.plan, "utf8"));
    const shards = SHARDS.filter((s) => fitsCheckout(s));
    const dropped = SHARDS.filter((s) => !shards.includes(s)).map((s) => s.shard);
    if (dropped.length > 0) {
        console.error(`::notice::this commit has no vitest project for these shards, left out: ${dropped.join(" ")}`);
    }
    console.log(`affected=${JSON.stringify(affected)}`);
    try {
        const pullRequest = values["pull-request"] === true;
        for (const line of outputLines(affected, only, light, pullRequest, shards)) console.log(line);
    } catch (e) {
        console.error(`::error::${e.message}`);
        process.exit(1);
    }
}

// Run only as the entry point, not when imported.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main();
}
