# Writing a workflow acceptance test

The checklist. `README.md` beside this file has the details and the examples.

## Before you write

1. Read the plan: `design/user-research/app-coverage/acceptance/workflow-plans/batch-NN.json` (a workflow) or
   the step in `common.json` (a shared step): `data`, `prepared`, `steps`, `deliverableCheck`.
2. For each `prepared` entry, look up its shared step in `common.json`: `prepared.mechanism`, `calls` and
   `caveats` say how to prepare it. Read the caveats.
3. Open the app once and read the accessibility tree of the screens you will walk (control names change; never
   guess one). `../README.md`'s routes and `steps.mjs` already name many.

## Write it

4. One file: `flows/<workflow id>.mjs` or `shared/<shared step id>.mjs`; `id` equals the file name.
5. `prepare(p)` (workflows only): exactly one base open (`p.openSample`, `p.openFile`, `p.openProject`), then
   the plan's other prepared entries in the plan's order, through `p.session(fn, arg)` / `p.element(fn, arg)`
   (element-api), `p.storage(entries)` before the base open (app-storage), nothing (api-read, none).
6. `walk(u)`: only the plan's runnable steps, each `await u.step("<n>. <action>", async () => { ... })`, using
   `u` only: no `evaluate`, `goto`, `reload`, `route` or `addInitScript` (the runner refuses the test). Reuse
   `steps.mjs`; add a step there when a second test needs it.
7. `checks`: each runnable step's check and the plan's deliverable check, read through `g.session`,
   `g.element`, the readers or `g.page`'s roles. Check the outcome itself ("exactly these 8 nodes are blue"),
   never just that something happened.
8. `pending`: every plan step with status pending, `{ step, action, reason }`, the reason from the plan.
9. `knownBugs`: empty unless a real bug makes a step or check fail (below).

## Rules

10. Never a fixed wait, sleep, timeout, interval or deadline. Wait on a condition: a locator's `waitFor`, a
    check's retry. A walk cannot read the element mid-walk; check the end state.
11. Address the workspace element only through `p` and `g` (the start page's hero is a `<graphty-element>`
    too).
12. In-page functions (`p.session`, `g.session`, ...) are sent as text: use only their arguments; pass Node
    values as `arg`.
13. The "Everything" node layer is found by name and target (`l.name === "Everything" && l.target === "node"`):
    the element's own "Node defaults" layer also matches everything and refuses changes. A binding replaces
    the layer's literal on that channel (drop it from `set` in the same update).
14. Data files go in `fixtures/` (or reuse `design/ui/studio/tool/files/`). A project fixture is built by
    `fixtures/build-<name>.mjs` with `buildFixture` and run once with node; commit both. Check the fixture's
    counts and names at the end of `prepare`.
15. Plain ASCII, American spelling, comments a stranger can read; no internal shorthand.

## When it fails

16. Decide: is the TEST wrong (a control name, an expectation the source disproves)? Fix the test. Is the APP
    or ELEMENT wrong? Confirm it in the source, keep the check asserting the correct behavior, add
    `{ check or step, bug: "<kebab-case key>" }` to `knownBugs`, and append one JSON line to your bugs file:
    `{ key, package, title, repro, expected, actual, evidence, tests, severity }` (evidence: source
    file:line and the test's output line). Never weaken a check to make it pass.

## Finish

17. Run only your tests: `node graphty/acceptance/workflows/run.mjs --only <ids> --workers 1`. Pass, pending
    and known-bug are fine; fail and error are not.
18. Lint: `(cd graphty && npx eslint acceptance/workflows/<your files> && npx prettier --check acceptance/workflows/<your files>)`.
