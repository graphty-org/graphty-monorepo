/**
 * W299 Very Large Files -- Size Check, Reduction and Database Loading: a 50,000-node file is reduced to
 * five departments and a heavy analysis (betweenness) runs on what is left; a file over graphty's
 * 100,000-node ceiling is refused with its size named, so nothing is lost silently. The ceiling is
 * graphty-element's default renderCeiling (graphty-element/src/session/limits.ts); the test runs
 * without the cosmograph experiment, which raises it.
 *
 * The run's result is read before the walk leaves the project: once the walk goes back to the start
 * page (step 2) there is no workspace element left to read, so the walk waits, on the Analyze run's
 * values in the inspector, for the run to finish, and the checks read the start page. Whether the run
 * measured exactly the filtered nodes is read there, in the page: "N of N have a value", N being
 * what the filter keeps. The plan's "progress indication while running" is the inspector's run bar
 * reading "Running" (graphty/src/workspace/inspector/RunValues.tsx RunStateBar); it shows only while
 * the run is busy, so a watcher the prepare starts on the page's DOM notes whether it was ever shown,
 * and a check reads that note.
 * Data: design/ui/studio/tool/files/staff-50k.graphml (big-50k.py) and
 * fixtures/over-ceiling.graphml (fixtures/make-over-ceiling.py: 100,001 nodes); this test runs either
 * script when its file is missing (git ignores both).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W299.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

import { analyze } from "../steps.mjs";
import { fileOf } from "../fixtures/prepared-state.mjs";

const FIVE = ["Security", "Catering", "Transport", "Archives", "Travel"];

// what the prepared filter keeps, read in prepare (Node side)
let kept = 0;

/**
 * Main menu > Back to start, answering Discard when the project has unsaved changes.
 * @param u the user's hands
 */
async function leaveProject(u) {
    await u.click("Main menu");
    await u.page.getByRole("menuitem", { name: "Back to start", exact: true }).click();
    const discard = u.page
        .getByRole("dialog", { name: "Discard unsaved changes?" })
        .getByRole("button", { name: "Discard" });
    const start = u.page.getByRole("button", { name: /^Open a file/ });
    await discard.or(start).first().waitFor();
    if (await discard.isVisible()) await discard.click();
}

export default {
    id: "W299",
    name: "Very Large Files - Size Check, Reduction and Database Loading",
    data: "staff-50k.graphml (50,000 nodes) and fixtures/over-ceiling.graphml (100,001 nodes)",

    async prepare(p) {
        if (!existsSync(fileOf("staff-50k.graphml")))
            execFileSync("/usr/bin/python3", [fileOf("big-50k.py")], { stdio: "inherit" });
        if (!existsSync(fileOf("over-ceiling.graphml")))
            execFileSync("/usr/bin/python3", [fileOf("make-over-ceiling.py")], { stdio: "inherit" });
        await p.openFile("staff-50k.graphml");
        // the open shows the Everything row once some nodes are in, while the file still streams (nodes
        // first, then edges); wait, as a reader does, for the status bar to count the whole file
        await p.page
            .getByRole("contentinfo", { name: "Status" })
            .getByRole("status")
            .filter({ hasText: /^50,?000 nodes, 100,?000 edges$/ })
            .waitFor();
        // add-a-filter-card: keep five departments
        kept = await p.session(async (s, five) => {
            const dept = "data.dept";
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "categories", attribute: dept, values: five },
                name: "Five departments",
            });
            return s.data.statistics({ scope: "visible" }).nodeCount;
        }, FIVE);
        assert.ok(kept > 0 && kept < 50000, `the filter keeps part of the graph (${kept})`);
        // the watcher: notes whether any element on the page ever read exactly "Running"
        await p.page.evaluate(() => {
            const record = { sawRunning: false };
            globalThis.w299Record = record;
            const running = () =>
                document.evaluate(
                    "//body//*[normalize-space(text())='Running']",
                    document,
                    null,
                    XPathResult.BOOLEAN_TYPE,
                    null,
                ).booleanValue;
            const watcher = new MutationObserver(() => {
                if (running()) {
                    record.sawRunning = true;
                    watcher.disconnect();
                }
            });
            watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
        });
    },

    async walk(u) {
        await u.step("1. Run a heavy analysis on the reduced graph with progress", async () => {
            await analyze(u, "Betweenness");
            // the run's values in the inspector: every one of the filtered nodes, and no other, has a value
            await u.page
                .getByText(
                    new RegExp(
                        String.raw`\b${kept.toLocaleString("en-US")} of ${kept.toLocaleString("en-US")} have a value\b`,
                    ),
                )
                .first()
                .waitFor();
        });
        await u.step("2. Open a file over the node ceiling and see it refused", async () => {
            await leaveProject(u);
            await u.upload(u.page.getByRole("button", { name: /^Open a file/ }), "over-ceiling.graphml");
        });
    },

    checks: {
        "the run showed its progress (the inspector read Running) while it ran": async (g) =>
            assert.equal(await g.page.evaluate(() => globalThis.w299Record.sawRunning), true),
        "the start page names the refusal and the sizes": async (g) =>
            assert.ok(
                await g.page
                    .getByText(/it would make 100,001 nodes; graphty draws at most 100,000/)
                    .first()
                    .isVisible(),
            ),
        "no workspace graph is open": async (g) =>
            assert.equal(await g.page.locator('graphty-element[aria-label="Graph drawing"]').count(), 0),
    },

    pending: [],
    knownBugs: [],
};
