# Workflow acceptance tests

These tests check that a person can reach each of the graphty app's user workflows (the Designloom
workflows in `design/designloom/workflows/`) in the built app. They run in the dry run's browser: headless
Chromium drawn on this machine's NVIDIA card, the user's real clicks, keys and file choices, and checks that
read what the user would see through graphty-element's public API or the page's accessibility tree
(`../README.md` describes that machinery).

The test plans they follow are in `design/user-research/app-coverage/acceptance/`:
`common-functionality.md` and `common.json` list the shared steps, and `workflow-plans/batch-NN.json` holds
one plan per workflow. `AUTHORING.md` beside this file is the checklist for writing a test.

## Two kinds of test

Many workflows begin the same way: open a file or a sample, run an algorithm, apply a layout, bind a style to
a column. Each of those **shared steps** is proven once through the real UI, in its own test. A **workflow
test** then starts from the state the shared steps would have made, set up without clicking (its prepared
state), and walks only what that workflow does on its own.

| Kind        | File                      | Starts                                                  | Walks                          |
| ----------- | ------------------------- | ------------------------------------------------------- | ------------------------------ |
| shared step | `shared/<step id>.mjs`    | on the start page                                       | the whole step, through the UI |
| workflow    | `flows/<workflow id>.mjs` | after one UI action opens its data, plus prepared state | its own steps, through the UI  |

One test per file; the file name is the test's id (`shared/open-a-sample.mjs` is `open-a-sample`,
`flows/W30.mjs` is `W30`). Each case of a test runs in a fresh browser on a fresh profile.

## The test file

A test file is a plain `.mjs` module whose default export describes the test.

### A shared step

A shared step has one case per variant (per format, per algorithm, per sample). Each case starts on the start
page, walks through `u` only, and then runs its checks.

```js
import assert from "node:assert/strict";

import { canvasTool, openSample } from "../steps.mjs";

export default {
    id: "switch-2d-and-3d",
    name: "Switch between 2D and 3D",
    cases: [
        {
            name: "to 2D",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("Mode, then 2D", async () => {
                    await u.click(canvasTool(u, "Mode"));
                    await u.page.getByRole("dialog", { name: /^Mode/ }).getByText("2D", { exact: true }).click();
                });
            },
            checks: {
                "the graph is drawn in 2D": async (g) => assert.equal(await g.session((s) => s.layout.dimension), "2d"),
            },
            knownBugs: [],
        },
        // a variant that cannot run yet: no walk and no checks, only why
        { name: "in VR", pending: [{ step: 1, action: "Mode, then VR", reason: "no headset in a headless browser" }] },
    ],
};
```

### A workflow

```js
import assert from "node:assert/strict";

import { canvasTool } from "../steps.mjs";

export default {
    id: "W30",
    name: "Statistical Inference on Networks -- QAP, ERGM and SAOM",
    data: "Sample 'Florentine families' (15 nodes, 20 edges)",

    // the base open, then every other shared step without the UI
    async prepare(p) {
        await p.openSample("Florentine families");
        await p.session(async (s) => {
            await s.runs.start("degree", {}, { style: { name: "Degree" } });
        });
    },

    // only this workflow's own runnable steps, through the real UI
    async walk(u) {
        await u.step("6. Show the legend", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    // the steps' checks and the plan's deliverable check, read through g
    checks: {
        "the Legend region is shown": async (g) =>
            assert.ok(await g.page.getByRole("region", { name: "Legend" }).isVisible()),
        "the graph is 15 nodes and 20 edges": async (g) =>
            assert.deepEqual(await g.session((s) => [s.data.nodes().length, s.data.edges().length]), [15, 20]),
    },

    pending: [
        { step: 7, action: "Compute a mixing matrix", reason: "capability homophily-mixing is missing in the app" },
    ],
    knownBugs: [],
};
```

`flows/W30.mjs`, `flows/W149.mjs` and `flows/W1018.mjs` are complete examples: element-api preparation,
pending steps, and a project fixture with two known bugs.

| Property     | What it is                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------- |
| `id`         | the file name without `.mjs`                                                                |
| `name`       | the workflow's or shared step's name                                                        |
| `data`       | (workflows) the plan's data line                                                            |
| `prepare(p)` | (workflows) the base open, then the rest of the prepared state; see "Prepared state"        |
| `walk(u)`    | the steps a user takes, through `u` only                                                    |
| `checks`     | `{ "<what a user would see>": async (g) => ... }`; each throws (with `assert`) when wrong   |
| `pending`    | `[{ step, action, reason }]`: plan steps not run, each reported with its reason             |
| `knownBugs`  | `[{ step or check, bug }]`: a step or check that fails because of a known bug               |
| `cases`      | (shared steps) one object per variant with `name`, `walk`, `checks`, `pending`, `knownBugs` |

### Steps: `u.step(name, fn)`

A walk names its steps with `u.step("<n>. <the plan's action>", async () => { ... })`. The report lists each
step with its result, a failure names the step it happened in, and `knownBugs` refers to a step by this name.
A walk that does not use `u.step` still runs; its failure is reported as "walking".

## The user's hands: `u`

A walk does only what a user can do: the dry run's hands (`../README.md`, "The user's hands"), `u.click`,
`u.button`, `u.upload`, `u.type`, `u.key` and `u.page` for `getByRole`, plus `u.step`. `u.file(name)` finds a
data file in `fixtures/` first, then in `design/ui/studio/tool/files/`. `u.still()` watches the drawing until
it stops moving (the camera has arrived, the layout has settled), as a person does before pointing at a node:
call it before a pointer move or click that must land on a node the camera was just sent to. The runner reads every walk, every
function of the test file a walk calls, and all of `steps.mjs` with the dry run's guard before it runs
anything: a walk that calls `evaluate`, `goto`, `reload`, `route`, `addInitScript` or another way past the
page's controls makes the test an error.

`steps.mjs` holds the steps several tests walk: the dry run's (`openSample`, `openFile`, `graphValues`,
`newLayer`, `addCondition`, `match`, `fill`, `everything`, `byAttribute`, `analyze`, `line`, ...) and
`canvasTool(u, name)`, a button on the canvas toolbar by the start of its name. Add a step there when a second
test needs it.

## Prepared state: `p`

`prepare(p)` runs before the walk. It makes exactly one base open, the one UI action that opens the
workflow's data, and then sets up the rest of the prepared state without the UI. Each entry of a plan's
`prepared` list names a shared step; `common.json` gives that step's `prepared.mechanism` and the calls it
takes. The mechanisms map to `p` like this:

| `common.json` mechanism | In `prepare(p)`                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------ |
| `base-open`             | `await p.openSample("Les Miserables")` or `await p.openFile("volunteers.graphml")` (the UI, as a user) |
| `project-fixture`       | `await p.openProject("w1018-deliverable.graphty.json")`: one "Open a file" upload of a built fixture   |
| `element-api`           | `await p.session(async (s, arg) => { ... }, arg)` on the workspace element's session                   |
| `app-storage`           | `await p.storage({ "<key>": value })`, before the base open: seeds localStorage and reloads            |
| `api-read`              | nothing to prepare: read the same facts in a check with `g.session(...)`                               |
| `none`                  | nothing to prepare; app state the user sets with one key goes in the walk                              |

| `p.`                  | What it does                                                                                    |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| `openSample(name)`    | Samples, then the sample's card, then waits for the Everything layer to count the graph's nodes |
| `openFile(name)`      | "Open a file" and the file chosen in the chooser, then the same wait                            |
| `openProject(name)`   | the same for a saved project (`.graphty.json`)                                                  |
| `session(fn, arg)`    | runs `fn(session, arg)` in the page on `graphty-element[aria-label="Graph drawing"]`'s session  |
| `element(fn, arg)`    | runs `fn(element, arg)` on that element (its camera, `nodeScreenPosition`, ...)                 |
| `storage(entries)`    | writes each entry to localStorage (an object is stored as JSON) and reloads the page            |
| `page`, `u`, `opened` | the page, the user's hands, and whether the base open was made                                  |

`fn` is sent to the page as text: it may use only its own arguments and the page's globals. Pass Node-side
values (a file's text) as `arg`. After `prepare`, the runner clears the element's history
(`s.history.clear({ pending: "keep" })`), so Undo in the walk cannot take back the prepared state. Order the
calls as the plan does: a run prepared after a filter runs on the filtered graph.

The start page's hero graph is also a `<graphty-element>`, so prepared code and checks address the workspace
element by its label, as `p.session`, `p.element`, `g.session` and `g.element` do. Never use
`document.querySelector("graphty-element")` in your own code.

## Reading the outcome: `g`

A check is `async (g) => { ... }` and throws when what the user would see is wrong. It is retried after every
page frame until it passes, so it waits on its condition; only the repository's hang guard
(`tools/test-wait-guard.mjs`) ends a check that never passes. Checks run in order and the first that fails
ends the test. `g` has the dry run's readers (`g.counts()`, `g.nodeLook(channel)`, `g.edgeLook(channel)`,
`g.nodes()`, `g.edges()`, `g.layers()`, `g.page`) and:

| `g.`               | What it reads                                                      |
| ------------------ | ------------------------------------------------------------------ |
| `session(fn, arg)` | `fn(session, arg)` on the workspace element's session, in the page |
| `element(fn, arg)` | `fn(element, arg)` on the workspace element                        |

Every test also gets the check "the page threw no script errors".

## Pending steps and known bugs

- `pending: [{ step, action, reason }]`: a plan step the app cannot do yet. It is not run; the report lists it
  with its reason. A shared step's variant that cannot run is a case with only `name` and `pending`.
- `knownBugs: [{ check: "<check name>", bug: "<bug key>" }]` or `{ step: "<step name>", bug: 1234 }`: a check
  or step that fails because of a known app or element bug, named by its bug key (a record in a bugs `.jsonl`
  file) or an issue number. When it fails, the test's result is `known-bug`, which does not fail the run. When
  it passes, the test is an ERROR, "passes now: remove the marker". A known-bug check is retried for 300 page
  frames, not until the hang guard. A known-bug step stops the walk, and the checks after it do not run. A
  known-bug check name that does not exist, or a step name no step ran with, is an error.

The test keeps asserting the correct behavior; the marker only changes how its failure is counted.

## Fixtures

Data files the tests open go in `fixtures/`; a file already in `design/ui/studio/tool/files/` is used from
there (`u.file` and `p.open*` look in `fixtures/` first). A project fixture (`.graphty.json`) is built by a
script `fixtures/build-<name>.mjs` in the same browser the tests use:

```js
import { buildFixture } from "../run.mjs";

await buildFixture({
    output: "w1018-deliverable.graphty.json",
    async build(p) {
        await p.openProject("lesmis-poster.graphty.json");
        await p.session(async (s) => {
            await s.views.save([{ name: "Overview" }]);
        });
    },
});
```

`build(p)` gets the same `p` as `prepare`. The project is then saved with `session.project.save({ format: 1 })`
(pass `save: { format: 2, results: true }` for stored results) and written, formatted, to `fixtures/<output>`.
Rebuild one with one command, after a change to the project format or a default:

```bash
node graphty/acceptance/workflows/fixtures/build-w1018-deliverable.mjs
```

A test that opens a fixture checks its counts and names at the end of `prepare`, so a stale fixture fails
loudly before the walk.

## Running

The app must be built first (`pnpm exec nx run graphty:build`, into `graphty/dist`).

```bash
node graphty/acceptance/workflows/run.mjs --only W30            # one test (prefix match; a comma list)
node graphty/acceptance/workflows/run.mjs --only W30,open-a     # several
node graphty/acceptance/workflows/run.mjs --kind shared         # every shared-step test (or --kind flows)
node graphty/acceptance/workflows/run.mjs --list                # the tests and any problem in their files
node graphty/acceptance/workflows/run.mjs --workers 1           # one browser (1 to 4; default 4)
node graphty/acceptance/workflows/run.mjs --features cosmograph # the app opened with these experiments
node graphty/acceptance/workflows/run.mjs --dist <dir>          # another build
```

Like the dry run, a run takes one of the machine's browser slots, then the machine's one GPU slot, and each
further browser takes a slot of its own. A run waiting for a slot prints nothing; it is queued, not hung.

## The report

It prints one line per test as it finishes, then a table, then each failure's step or check and reason. It
exits 0 when nothing failed (pending steps and known bugs do not fail), 1 when a test failed or errored, 2 on
a usage error, and 4 when it could not run (no build, no GPU).

`tmp/workflow-acceptance/report.json` (`tmp/workflow-acceptance-<features>/` with `--features`) holds, per
test, its `result` (`pass`, `fail`, `known-bug` or `error`) and time, and per case:

- `steps`: each named step and its result, with the reason and bug for a failure or a known bug
- `checks`: each check and its result, likewise
- `pending`: each pending step with its reason
- `failure`: where it failed (`preparing`, `step "<name>"`, `check "<name>"`) and why
- `screenshot` and `aria`: for a failed or errored case, the screen it ended on and its accessibility tree,
  beside the report (`<id>.png`, `<id>.aria.txt`; a shared step's case adds `--<case>`)
