/**
 * W1159 Reduce and Compare Large or Metagenome Assembly Graphs: a 3,000-segment assembly graph
 * (4,000 links, depth 1 to 200) is reduced to the dead ends within 3 hops of two named contigs and a
 * depth of 20 to 80, with overlapping labels hidden. Every runnable step is a shared step, so the
 * test is the prepared state, the label switch and the deliverable check; GFA reading, a
 * side-by-side comparison of two assemblies and headless batch rendering are pending.
 *
 * Differences from the plan, from the source:
 *  - the tables are loaded through graphty-element after "Open a file" (load-tables-with-column-roles'
 *    own call), and the statistics before the filters are read in the prepare;
 *  - "Hide overlapping labels" is app state (graphty/src/workspace/state/store.ts, allLabelsShown)
 *    that a reload puts back only with a reopened project, so no storage can seed it before the
 *    tables load; the walk switches it on in Graph settings, as set-graph-display-options does;
 *  - the neighborhood and degree cards read the whole graph, not what the other cards show
 *    (common.json, add-a-filter-card), so the expected nodes are worked out the same way.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1159.
 */
import assert from "node:assert/strict";

import { csvRows, loadTables } from "../prepare-data.mjs";
import { selectNodes } from "../prepare-analysis.mjs";

const SEEDS = ["contig_12", "contig_40"];

/** The nodes the three cards keep, worked out from the fixture. */
const EXPECTED = (() => {
    const depth = Object.fromEntries(csvRows("w1159-segments.csv").map((r) => [r.id, r.depth]));
    const near = new Map();
    for (const { a, b } of csvRows("w1159-links.csv")) {
        near.set(a, [...(near.get(a) ?? []), b]);
        near.set(b, [...(near.get(b) ?? []), a]);
    }
    let reach = new Set(SEEDS);
    for (let hop = 0; hop < 3; hop++) reach = new Set([...reach, ...[...reach].flatMap((id) => near.get(id) ?? [])]);
    return [...reach].filter((id) => depth[id] >= 20 && depth[id] <= 80 && (near.get(id) ?? []).length === 1).sort();
})();

/** The statistics before the filters. */
const seen = { stats: null };

export default {
    id: "W1159",
    name: "Reduce and Compare Large or Metagenome Assembly Graphs",
    data: "fixtures/w1159-segments.csv (3,000 segments) and w1159-links.csv (4,000 links)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "w1159-segments.csv",
            edges: "w1159-links.csv",
            roles: { nodes: { key: "id" }, edges: { source: "a", target: "b" } },
            directed: false,
        });
        seen.stats = await p.session((s) => {
            const st = s.data.statistics({ scope: "all" });
            return [st.nodeCount, st.edgeCount];
        });
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Depth 20-80",
                rule: { kind: "range", attribute: "data.depth", min: 20, max: 80 },
            }),
        );
        await selectNodes(p, SEEDS);
        await p.session(
            (s, seeds) =>
                s.visibility.addCondition({
                    effect: "keep",
                    name: "Within 3 hops",
                    rule: { kind: "neighborhood", seeds, depth: 3 },
                }),
            SEEDS,
        );
        await p.session((s) =>
            s.visibility.addCondition({ effect: "keep", name: "Dead ends", rule: { kind: "degree", min: 1, max: 1 } }),
        );
    },

    async walk(u) {
        await u.step("set-graph-display-options: Graph settings, Hide overlapping labels on", async () => {
            await u.click("Graph settings");
            const hide = u.page.getByRole("switch", { name: "Hide overlapping labels" });
            if (!(await hide.isChecked())) await hide.click();
        });
    },

    checks: {
        "before the filters, 3,000 nodes and 4,000 edges": async () => assert.deepEqual(seen.stats, [3000, 4000]),
        "the shown nodes are the dead ends within 3 hops of the two contigs, at depth 20 to 80": async (g) => {
            const shown = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .sort(),
            );
            assert.ok(EXPECTED.length > 0, "the fixture leaves some dead ends");
            assert.deepEqual(shown, EXPECTED);
        },
        "the element hides overlapping labels": async (g) =>
            assert.equal(await g.element((e) => e.layoutBehavior?.labels?.declutter), true),
    },

    pending: [
        {
            step: 1,
            action: "Open the GFA assembly graph (segments, oriented links, paths)",
            reason: "gfa-sequence-graph-import (pending: missing; shared step open-an-unsupported-format): no GFA or FASTG reader; segments and links written as two CSVs load instead",
        },
        {
            step: 2,
            action: "Draw the same region from two graphs side by side",
            reason: "comparison-view (pending: missing; shared step compare-networks-side-by-side): no side-by-side comparison; the element's compare join is not in the app",
        },
        {
            step: 3,
            action: "Render images in batch",
            reason: "headless-image-rendering (missing): no headless rendering",
        },
    ],
    knownBugs: [],
};
