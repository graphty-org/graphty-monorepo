/**
 * W245 Robustness Check Across Cutoffs, Databases and Resolutions: a protein network read at a
 * confidence cutoff of 0.7, then 0.9, to see whether the top hub holds. The fixture
 * (fixtures/confidence-edges.csv) makes Q01 the top hub at 0.7 (degree 10) and Q02 at 0.9
 * (degree 6). The walk raises the cutoff on the existing card and reruns Degree.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W245.
 */
import assert from "node:assert/strict";

import { cardCount, filterCard, runAlgorithm } from "../prepare-data.mjs";
import { editRangeCard, place, rerunResult } from "../steps.mjs";

export default {
    id: "W245",
    name: "Robustness Check Across Cutoffs, Databases and Resolutions",
    data: "fixtures/confidence-edges.csv (30 proteins, 80 edges; 50 at confidence >= 0.7, 20 at >= 0.9)",

    async prepare(p) {
        await p.openFile("confidence-edges.csv");
        await filterCard(p, {
            name: "Cutoff",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "range", attribute: "data.confidence", min: 0.7 } }],
        });
        await runAlgorithm(p, "degree", "Degree");
        await runAlgorithm(p, "leiden", "Leiden", { resolution: 1 });
        await runAlgorithm(p, "leiden", "Leiden", { resolution: 2 });
        const top = await p.session((s) => {
            const r = s.results.get(s.runs.list().findLast((each) => each.algorithm === "degree").id);
            return s.data
                .nodes({ scope: "visible" })
                .map((n) => [n.id, r.node(n.id)?.value])
                .sort((a, b) => b[1] - a[1])[0];
        });
        assert.deepEqual(top, ["Q01", 10], "at 0.7 the top hub is Q01 with 10 links");
    },

    async walk(u) {
        await u.step("2. Raise the cutoff from 0.7 to 0.9 on the existing 'Cutoff' card", async () => {
            await place(u, "Data");
            await editRangeCard(u, "Cutoff", "confidence", { from: 0.9 });
        });
        await u.step("3. Rerun degree at the stricter cutoff and read the new top hub", async () => {
            await rerunResult(u, "Degree");
            // the rerun leaves Degree open in the inspector on its Style tab; Top 10 is on Values
            const inspector = u.page.getByRole("complementary", { name: "Inspector" });
            await inspector.getByRole("tab", { name: "Values", exact: true }).click();
            await inspector.getByRole("group", { name: /^Top/ }).first().waitFor();
        });
    },

    checks: {
        "the Cutoff card reads 20 of 80 edges": async (g) => {
            assert.deepEqual(await cardCount(g, "edges"), { shown: 20, total: 80 });
            assert.equal(await g.session((s) => s.data.statistics({ scope: "visible" }).edgeCount), 20);
        },
        "after the rerun Degree is current and its top hub is Q02 with 6": async (g) => {
            const { stale, top, status } = await g.session((s) => {
                const run = s.runs.list().findLast((each) => each.algorithm === "degree");
                const r = s.results.get(run.id);
                return {
                    stale: run?.stale ?? null,
                    status: run?.status,
                    top: s.data
                        .nodes({ scope: "visible" })
                        .map((n) => [n.id, r.node(n.id)?.value])
                        .sort((a, b) => b[1] - a[1])[0],
                };
            });
            assert.equal(status, "succeeded");
            assert.equal(stale, null, "the stale note is cleared");
            assert.deepEqual(top, ["Q02", 6]);
        },
        "the Degree Top 10 in the inspector names Q02 first": async (g) => {
            const text = await g.page.getByRole("group", { name: /^Top/ }).first().innerText();
            // the first ranked row: a node id, then its degree
            const first = /\b(Q\d+)\s+(\d+)\b/.exec(text);
            assert.deepEqual(first && [first[1], first[2]], ["Q02", "6"], text);
        },
        "two Leiden runs record resolution 1 and 2": async (g) => {
            const resolutions = await g.session((s) =>
                s.runs
                    .list()
                    .filter((r) => r.algorithm === "leiden")
                    .map((r) => r.record?.params?.resolution ?? r.params?.resolution)
                    .sort(),
            );
            assert.deepEqual(resolutions, [1, 2]);
        },
        "the result columns are readable on every node": async (g) => {
            const missing = await g.session((s) => {
                const r = s.results.get(s.runs.list().findLast((each) => each.algorithm === "degree").id);
                return s.data
                    .nodes({ scope: "visible" })
                    .filter((n) => typeof r.node(n.id)?.value !== "number")
                    .map((n) => n.id);
            });
            assert.deepEqual(missing, []);
        },
    },

    pending: [
        {
            step: 9,
            action: "See all versions as small multiples",
            reason: "missing: capability network-collection-small-multiples: no small-multiples view",
        },
        {
            step: 10,
            action: "Run a robustness sweep (subsampling, threshold sweep) with rank correlation",
            reason: "check-result-stability (pending: element-only): graphty-element has runs.stability and runs.sweep; no app control reaches them.",
        },
    ],
    knownBugs: [],
};
