/**
 * Watch and cancel a running analysis: a slow method (Betweenness on a generated graph of 20,000
 * nodes) shows Running with its progress and Cancel in the inspector; Cancel stops it and leaves no
 * result; Run all's Cancel all stops a whole heading; a run left alone (on 3,000 nodes) finishes and
 * is listed
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Watch and cancel a running analysis").
 */
import assert from "node:assert/strict";

import { analyze, opened, place } from "../steps.mjs";

// Betweenness takes under a second on 3,000 nodes and tens of seconds on 20,000 (it grows with
// nodes times edges): long enough to see it running and cancel it. Generated offline, unlike the
// Large samples.
const SMALL = "3000";
const BIG = "20000";

/**
 * The start page's Barabasi-Albert card, its Nodes typed, then Generate.
 * @param u the user's hands
 * @param nodes how many nodes
 */
async function generate(u, nodes) {
    await u.click(u.button("Generate a graph: Barabasi-Albert"));
    const dialog = u.page.getByRole("dialog", { name: "Barabasi-Albert", exact: true });
    await dialog.getByRole("textbox", { name: "Nodes", exact: true }).click();
    await u.key("ControlOrMeta+A");
    await u.type(nodes);
    await dialog.getByRole("button", { name: "Generate", exact: true }).click();
    await opened(u);
}

/**
 * Data, Calculated, then the result's row: the inspector opens on it.
 * @param u the user's hands
 * @param name the result's name
 */
async function openRow(u, name) {
    await place(u, "Data");
    await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
    await u.page
        .getByRole("region", { name: "Data place" })
        .getByRole("button", { name: new RegExp(`^${name}( |$)`) })
        .first()
        .click();
    await inspector(u).getByRole("tab", { name: "Values", exact: true }).click();
}

const inspector = (u) => u.page.getByRole("complementary", { name: "Inspector" });

/**
 * In the page: every run of one algorithm, its status, and the result columns it left.
 * @param s the session
 * @param key the algorithm
 * @returns the facts
 */
function runFacts(s, key) {
    const runs = s.runs.list().filter((r) => r.algorithm === key);
    const ids = new Set(runs.map((r) => r.id));
    return {
        statuses: runs.map((r) => r.status),
        columns: [...s.data.resultColumns("node"), ...s.data.resultColumns("edge")]
            .filter((c) => ids.has(c.run))
            .map((c) => c.path),
    };
}

/**
 * The checks after a cancel: the run is canceled and left no result column.
 * @param key the algorithm
 * @returns the checks
 */
const canceledChecks = (key) => ({
    [`the ${key} run is canceled`]: async (g) =>
        assert.deepEqual((await g.session(runFacts, key)).statuses, ["canceled"]),
    "it left no result column": async (g) => assert.deepEqual((await g.session(runFacts, key)).columns, []),
});

/**
 * Generate the big graph, run Betweenness, open its row: the inspector says Running.
 * @param u the user's hands
 */
async function startSlowRun(u) {
    await u.step(`generate a Barabasi-Albert graph of ${BIG} nodes`, () => generate(u, BIG));
    await u.step("Analyze, then Run Betweenness", () => analyze(u, "Betweenness"));
    await u.step("Data, Calculated, Betweenness: the inspector says Running", async () => {
        await openRow(u, "Betweenness");
        await inspector(u).getByText("Running", { exact: true }).waitFor();
    });
}

export default {
    id: "cancel-a-running-analysis",
    name: "Watch and cancel a running analysis",
    cases: [
        {
            name: "one run",
            async walk(u) {
                await startSlowRun(u);
                await u.step("Cancel", () => inspector(u).getByRole("button", { name: "Cancel", exact: true }).click());
            },
            checks: canceledChecks("betweenness"),
            knownBugs: [{ check: "it left no result column", bug: 11256 }],
        },
        {
            name: "Run all > Cancel all",
            async walk(u) {
                await u.step(`generate a Barabasi-Albert graph of ${BIG} nodes`, () => generate(u, BIG));
                await u.step("Analyze, then Run all under Rank nodes and edges", async () => {
                    await u.click("Analyze");
                    await u.page.getByRole("option", { name: "Run all, Rank nodes and edges", exact: true }).click();
                });
                await u.step("Analyze, then Cancel all under Rank nodes and edges", async () => {
                    await u.click("Analyze");
                    await u.page.getByRole("option", { name: "Cancel all, Rank nodes and edges", exact: true }).click();
                });
            },
            checks: {
                // A batch is not an algorithm run, so runs.list() never holds it (RunsApi `batches`):
                // its members are read there, and the batch itself through Analyze, which still
                // shows after Cancel all and offers Run all again only once the batch has stopped.
                "the batch is canceled and nothing of it is still running": async (g) => {
                    const runs = await g.session((s) =>
                        s.runs.list().map((r) => ({ key: r.algorithm, status: r.status })),
                    );
                    assert.deepEqual(
                        runs.filter((r) => r.status === "running" || r.status === "queued"),
                        [],
                        `nothing runs on: ${JSON.stringify(runs)}`,
                    );
                    const analyses = g.page.getByRole("listbox", { name: "Analyses" });
                    assert.equal(
                        await analyses
                            .getByRole("option", { name: "Cancel all, Rank nodes and edges", exact: true })
                            .count(),
                        0,
                        "Analyze no longer offers Cancel all",
                    );
                    assert.equal(
                        await analyses
                            .getByRole("option", { name: "Run all, Rank nodes and edges", exact: true })
                            .count(),
                        1,
                        "Analyze offers Run all again",
                    );
                },
                ...canceledChecks("betweenness"),
            },
            knownBugs: [{ check: "it left no result column", bug: 11256 }],
        },
        {
            name: "watch to completion without cancel",
            async walk(u) {
                await u.step(`generate a Barabasi-Albert graph of ${SMALL} nodes`, () => generate(u, SMALL));
                await u.step("Analyze, then Run Betweenness", () => analyze(u, "Betweenness"));
                await u.step("Data, Calculated, then Betweenness", () => openRow(u, "Betweenness"));
            },
            checks: {
                "the Betweenness run finished with a value on every node": async (g) => {
                    const { status, missing } = await g.session((s) => {
                        const run = s.runs.list().find((r) => r.algorithm === "betweenness");
                        return {
                            status: run?.status,
                            missing: s.data.nodes().filter((n) => !Number.isFinite(run?.result?.node(n.id)?.value))
                                .length,
                        };
                    });
                    assert.equal(status, "succeeded");
                    assert.equal(missing, 0);
                },
                "the inspector shows its distribution, no longer Running": async (g) => {
                    const panel = g.page.getByRole("complementary", { name: "Inspector" });
                    assert.ok(await panel.getByRole("group", { name: "Distribution" }).isVisible(), "Distribution");
                    assert.equal(await panel.getByText("Running", { exact: true }).count(), 0);
                },
            },
        },
        {
            name: "progress rises while it runs",
            async walk(u) {
                await startSlowRun(u);
            },
            checks: {
                "graphty-element reports the running run's progress at least twice": async (g) => {
                    // counted from now until two reports arrive or the run ends, whichever is first
                    const seen = await g.session(
                        (s) =>
                            new Promise((resolve) => {
                                const run = s.runs.list().find((r) => r.algorithm === "betweenness");
                                if (run?.status !== "running") {
                                    resolve({ reports: 0, status: run?.status });
                                    return;
                                }
                                let reports = 0;
                                const off = s.on("run:changed", (e) => {
                                    if (e.phase === "progress") reports += 1;
                                    if (reports >= 2 || run.status !== "running") {
                                        off?.();
                                        resolve({ reports, status: run.status });
                                    }
                                });
                            }),
                    );
                    assert.ok(seen.reports >= 2, JSON.stringify(seen));
                },
                "the inspector shows the run's progress": async (g) =>
                    assert.ok(
                        (await g.page
                            .getByRole("complementary", { name: "Inspector" })
                            .getByRole("progressbar")
                            .count()) > 0,
                        "a progress bar beside Running",
                    ),
            },
            knownBugs: [{ check: "the inspector shows the run's progress", bug: 11103 }],
        },
    ],
};
