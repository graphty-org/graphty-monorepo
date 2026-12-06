/**
 * W309 Community Evolution and Two-Period Comparison: one period's messages with Louvain, and the
 * next period's file staged beside it with its merge drafted, not committed. The walk profiles the
 * Louvain groups in Data > Calculated, shows the legend, and, with the source-steps experiment on,
 * flips the join workspace's Before / After switch (B) to compare the periods. Matching communities
 * across periods, small multiples and coloring edges by change are missing in the app.
 *
 * The comparison needs the source-steps experiment, which a run turns on with
 * `--features source-steps`; in a run without it that step is reported pending. The join workspace
 * is a dialog over the canvas, so the walk shows the legend before it opens it.
 *
 * Data: design/ui/studio/tool/files/messages.csv (23 edges, 13 nodes p01..p13), then
 * fixtures/messages-v2.csv (without p08>p01, with p12>p05 and p07>p10; 24 rows).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W309.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { legendNames, runFor, showLegend } from "../prepare-analysis.mjs";
import { fixturePath } from "../prepare-data.mjs";
import { place } from "../steps.mjs";

// The experiments this run opened the app with (run.mjs passes --features to every browser it starts).
const FEATURES = process.argv.includes("--features") ? process.argv[process.argv.indexOf("--features") + 1] : "";
const SOURCE_STEPS = FEATURES.split(",").includes("source-steps");

/**
 * Data place > Calculated, the Louvain result opened in the inspector with its group rows.
 * @param u the user's hands
 */
async function profileGroups(u) {
    await place(u, "Data");
    await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
    await u.page
        .getByRole("list", { name: "Results" })
        .getByRole("button", { name: /^Louvain/ })
        .first()
        .click();
    const panel = u.page.getByRole("complementary", { name: "Inspector" });
    await u.click(panel.getByRole("tab", { name: "Values", exact: true }));
    await panel
        .getByRole("button", { name: /^Group 1\b/ })
        .first()
        .waitFor();
}

/**
 * The walk's steps 3 and 9: the Louvain groups profiled, then the legend shown.
 * @param u the user's hands
 */
async function profileAndLegend(u) {
    await u.step("3. Profile each community", () => profileGroups(u));
    await u.step("9. Show the legend", () => showLegend(u));
}

const plain = {
    id: "W309",
    name: "Community Evolution and Two-Period Comparison",
    data: "design/ui/studio/tool/files/messages.csv (13 nodes, 23 edges), then fixtures/messages-v2.csv staged with its merge drafted",

    async prepare(p) {
        await p.openFile("messages.csv");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [13, 23]);
        await runFor(p, "louvain", "Louvain");
        if (!SOURCE_STEPS) return;
        await p.session(
            async (s, text) => {
                // add-a-second-source, staged; merge-matching-nodes, drafted and not committed
                const file = new File([text], "messages-v2.csv", { type: "text/csv" });
                const key = await s.data.stage({ config: { file }, name: file.name }, { guess: "values" });
                s.data.draft().add(key, { overlap: "merge" });
            },
            readFileSync(fixturePath("messages-v2.csv"), "utf8"),
        );
    },

    walk: profileAndLegend,

    checks: {
        "the inspector's group rows equal graphty-element's Louvain groups": async (g) => {
            const sizes = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const path = s.results.path(run.id);
                const by = {};
                for (const n of s.data.nodes()) {
                    const v = s.styles.valueAt({ node: n.id }, path);
                    by[v] = (by[v] ?? 0) + 1;
                }
                return Object.values(by).sort((a, b) => b - a);
            });
            const panel = g.page.getByRole("complementary", { name: "Inspector" });
            const rows = await panel.getByRole("button", { name: /^Group \d+\b/ }).allInnerTexts();
            assert.equal(rows.length, sizes.length, JSON.stringify(rows));
            for (const [i, size] of sizes.entries())
                assert.match(
                    rows.find((r) => r.startsWith(`Group ${i + 1}`)) ?? "",
                    new RegExp(String.raw`\b${size}\b`),
                );
        },
        "the legend has one entry per Louvain group": async (g) => {
            const { entries, groups } = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const path = s.results.path(run.id);
                // the run paints each group as a layer of its own (groups: "layers"), so each group is
                // a node.color block of the legend, with its one swatch
                return {
                    entries: s.styles
                        .legend()
                        .filter((b) => b.channel === "node.color" && b.runId === run.id)
                        .flatMap((b) => b.swatches ?? []).length,
                    groups: new Set(s.data.nodes().map((n) => s.styles.valueAt({ node: n.id }, path))).size,
                };
            });
            assert.equal(entries, groups);
            // the prepare names the groups' layers "Group 1".."Group N" by size
            await legendNames(
                g,
                Array.from({ length: groups }, (_, i) => `Group ${i + 1}`),
            );
        },
        "the Louvain run is finished": async (g) =>
            assert.equal(
                await g.session((s) => s.runs.list().find((r) => r.algorithm === "louvain")?.status),
                "succeeded",
            ),
    },

    pending: [
        {
            step: 6,
            action: "Match communities across periods and draw the flow (alluvial)",
            reason: "community-evolution-tracking (missing): no community matching or alluvial view",
        },
        {
            step: 7,
            action: "Small multiples of each period",
            reason: "network-collection-small-multiples (missing): no small-multiple view",
        },
        {
            step: 8,
            action: "Color or size edges by new / removed / persistent state",
            reason: "no edge column records whether an edge is new, removed or persistent: the period diff is graphty-element-only (pending shared step diff-two-graph-versions), so there is nothing to bind",
        },
        ...(SOURCE_STEPS
            ? []
            : [
                  {
                      step: 5,
                      action: "Compare before and after the second source",
                      reason: "needs the source-steps experiment: run with --features source-steps",
                  },
              ]),
    ],
    knownBugs: [],
};

// With the source-steps experiment on, the walk then opens the join workspace on the drafted merge
// and flips it to Before.
const compared = {
    ...plain,
    async walk(u) {
        await profileAndLegend(u);
        await u.step("5. Compare before and after the second source", async () => {
            await u.key("Shift+J");
            const side = u.page.getByRole("radiogroup", { name: "Before / After" });
            await side.waitFor();
            await u.key("b");
            await side.getByRole("radio", { name: "Before", checked: true }).waitFor();
        });
    },
    checks: {
        ...plain.checks,
        "both files are sources": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .sources()
                        .map((x) => x.name)
                        .sort(),
                ),
                ["messages-v2.csv", "messages.csv"],
            ),
        "Before shows 13 nodes and 23 edges; After keeps the 13 nodes and adds p12>p05 and p07>p10": async (g) => {
            const draft = await g.session((s) => {
                const preview = s.data.currentDraft()?.preview();
                return {
                    side: s.data.currentDraft()?.side,
                    before: preview?.before,
                    after: preview?.after,
                    nodes: preview?.nodes,
                };
            });
            assert.equal(draft.side, "before");
            assert.deepEqual([draft.before.nodes, draft.before.edges], [13, 23], JSON.stringify(draft));
            assert.deepEqual([draft.after.nodes, draft.after.edges], [13, 25], JSON.stringify(draft));
            assert.equal(draft.nodes.added, 0, JSON.stringify(draft));
        },
    },
};

export default SOURCE_STEPS ? compared : plain;
