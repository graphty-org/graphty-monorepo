/**
 * Rerun an out-of-date result: once a filter or a replaced file changes the graph a result was
 * computed on, the inspector says the result is out of date and its Rerun computes it again on the
 * graph as it is now
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Rerun an out-of-date result").
 */
import assert from "node:assert/strict";

import { analyze, filterDone, filterRange, filterStep, newFilter, openFile, place } from "../steps.mjs";

const FILE = "volunteers.graphml";

// volunteers.graphml with two of Maria Lopez's (v01) ties removed and one tie added for Tobias Becker
// (v04): their degrees change, so a Rerun that kept the old values would show 6 and 5.
const REWIRED = "volunteers-rewired.graphml";
const DEGREE_BEFORE = { v01: 6, v04: 5 };
const DEGREE_AFTER = { v01: 4, v04: 6 };

/**
 * Data, Calculated, the Degree row, then the inspector's Values tab.
 * @param u the user's hands
 */
async function openDegree(u) {
    await place(u, "Data");
    await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
    await u.page
        .getByRole("region", { name: "Data place" })
        .getByRole("button", { name: /^Degree( |$)/ })
        .first()
        .click();
    await u.page
        .getByRole("complementary", { name: "Inspector" })
        .getByRole("tab", { name: "Values", exact: true })
        .click();
}

/**
 * The inspector's state bar says the result is out of date (its words name what changed), then Rerun.
 * @param u the user's hands
 * @param words what the bar says, as a pattern
 */
async function rerun(u, words) {
    const panel = u.page.getByRole("complementary", { name: "Inspector" });
    await panel.getByText(words).first().waitFor();
    await panel.getByRole("button", { name: "Rerun", exact: true }).click();
}

/**
 * In the page: the Degree run, whether it is out of date, its value on each node shown, and each
 * shown node's degree counted over the edges shown.
 * @param s the session
 * @returns the facts
 */
function degreeFacts(s) {
    const run = s.runs.get("degree");
    const shown = new Set([...s.visibility.nodes].map(String));
    const edges = new Set([...s.visibility.edges].map(String));
    const counted = new Map([...shown].map((id) => [id, 0]));
    for (const e of s.data.edges())
        if (edges.has(String(e.id))) {
            for (const end of [String(e.source), String(e.target)])
                if (counted.has(end)) counted.set(end, counted.get(end) + 1);
        }
    return {
        status: run?.status,
        stale: run?.stale ?? null,
        rows: [...shown].map((id) => ({ id, value: run?.result?.node(id)?.value ?? null, counted: counted.get(id) })),
    };
}

/** The checks after Rerun: up to date, and every value is the node's degree in the graph shown now. */
const freshChecks = {
    "the Degree result is no longer out of date": async (g) => {
        const f = await g.session(degreeFacts);
        assert.equal(f.status, "succeeded");
        assert.equal(f.stale, null);
    },
    "the inspector no longer offers Rerun": async (g) =>
        assert.equal(
            await g.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("button", { name: "Rerun", exact: true })
                .count(),
            0,
        ),
    "each node's value is its degree in the graph shown now": async (g) => {
        const { rows } = await g.session(degreeFacts);
        assert.ok(rows.length > 0);
        assert.deepEqual(
            rows.map((r) => [r.id, r.value]),
            rows.map((r) => [r.id, r.counted]),
        );
    },
};

export default {
    id: "rerun-a-stale-result",
    name: "Rerun an out-of-date result",
    cases: [
        {
            name: "after a filter change",
            async walk(u) {
                await u.step(`open ${FILE}`, () => openFile(u, FILE));
                await u.step("Analyze, then Run Degree", () => analyze(u, "Degree"));
                await u.step("Data, Add filter, hours from 20, then Done", async () => {
                    await newFilter(u, "nodes", "No");
                    await filterStep(u, "hours");
                    await filterRange(u, "hours", { from: 20 });
                    await filterDone(u);
                });
                await u.step("Calculated, Degree, then Values", () => openDegree(u));
                await u.step("the result is out of date: Rerun", () => rerun(u, /^Ran on \d+ nodes?; /));
            },
            checks: {
                "the filter shows fewer nodes than the file holds": async (g) => {
                    const [shown, all] = await g.session((s) => [
                        s.data.statistics({ scope: "visible" }).nodeCount,
                        s.data.statistics({ scope: "all" }).nodeCount,
                    ]);
                    assert.ok(shown > 0 && shown < all, `${shown} of ${all}`);
                },
                ...freshChecks,
            },
        },
        {
            name: "after Replace with file",
            async walk(u) {
                await u.step(`open ${FILE}`, () => openFile(u, FILE));
                await u.step("Analyze, then Run Degree", () => analyze(u, "Degree"));
                await u.step(`Data, the source's menu, Replace with file..., ${REWIRED}`, async () => {
                    await place(u, "Data");
                    await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
                    await u.page
                        .getByRole("button", { name: /^volunteers.* menu$/ })
                        .first()
                        .click();
                    await u.upload(
                        u.page.getByRole("menuitem", { name: "Replace with file...", exact: true }),
                        REWIRED,
                    );
                });
                await u.step("Calculated, Degree, then Values", () => openDegree(u));
                await u.step("the result is out of date: Rerun", () => rerun(u, /^Data changed since this run$/));
            },
            checks: {
                ...freshChecks,
                "the changed nodes show their new degree, not the one computed before": async (g) => {
                    const { rows } = await g.session(degreeFacts);
                    const value = Object.fromEntries(rows.map((r) => [r.id, r.value]));
                    for (const [id, after] of Object.entries(DEGREE_AFTER)) {
                        assert.notEqual(after, DEGREE_BEFORE[id]);
                        assert.equal(value[id], after, `${id}: ${value[id]}`);
                    }
                },
            },
        },
    ],
};
