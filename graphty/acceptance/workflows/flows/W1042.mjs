/**
 * W1042 Compare Many Networks as Small Multiples (Sites, Subjects, Groups or Periods): site A's
 * all-pairs network over 12 regions' nodes is read, then site B (which adds node N13) is added as a
 * separate source; width is bound to weight on a fixed 0 to 1 range and color to region, and each
 * site's nodes are selected by source. Every runnable step is a shared step, so the test is the
 * prepared state and the deliverable check; one matrix per network and the small-multiples view are
 * pending.
 *
 * Differences from the plan, from the source: the tables are loaded through graphty-element after
 * "Open a file" (load-tables-with-column-roles' own call); site A's statistics are read in the
 * prepare, before site B is added; the generated null graph opens "into a second project page",
 * which a workflow test cannot open (below); select-by-source is the check's own call, once per
 * site, because the two selections replace each other.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1042.
 */
import assert from "node:assert/strict";

import { addSource, bindStyle, loadTables, look } from "../prepare-data.mjs";

/** Site A's statistics, read before site B is added. */
const siteA = { stats: null };

/**
 * For checks: the nodes select-by-source selects for one source, by its name (the app's call,
 * graphty/src/workspace/data-place/filterCards.ts selectRule).
 * @param g the readers
 * @param name the source's name
 * @returns the selected node ids, sorted
 */
const bySource = (g, name) =>
    g.session(async (s, n) => {
        const key = s.data.sources().find((x) => x.name === n).key;
        await s.selection.apply(
            {
                scope: {
                    define: {
                        kind: "rule",
                        where: { kind: "source", sources: [key], side: "nodes" },
                        reading: "clipped",
                    },
                },
            },
            "replace",
            { cause: "user" },
        );
        return s.selection.nodes.map(String).sort();
    }, name);

export default {
    id: "W1042",
    name: "Compare Many Networks as Small Multiples (Sites, Subjects, Groups or Periods)",
    data: "fixtures/w1042-site-a.csv (66 pairs), w1042-nodes.csv (12 nodes) and w1042-site-b.csv (78 pairs, adds N13)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "w1042-nodes.csv",
            edges: "w1042-site-a.csv",
            roles: { nodes: { key: "id" }, edges: { source: "source", target: "target", weight: "weight" } },
            directed: false,
        });
        siteA.stats = await p.session((s) => {
            const st = s.data.statistics({ scope: "all" });
            return { nodes: st.nodeCount, edges: st.edgeCount, density: st.density };
        });
        await addSource(p, "w1042-site-b.csv");
        await bindStyle(p, "edge.width", "weight", { domain: [0, 1] });
        await bindStyle(p, "node.color", "region");
    },

    async walk() {},

    checks: {
        "site A's statistics, read before site B, are 12 nodes, 66 edges and density 1": async () => {
            assert.equal(siteA.stats.nodes, 12);
            assert.equal(siteA.stats.edges, 66);
            assert.ok(Math.abs(siteA.stats.density - 1) < 1e-9, String(siteA.stats.density));
        },
        "the Sources list has the two sites": async (g) => {
            const names = await g.session((s) => s.data.sources().map((x) => x.name));
            assert.deepEqual(names, ["w1042-site-a.csv", "w1042-site-b.csv"]);
        },
        "selecting by source: site B includes N13 and site A does not": async (g) => {
            const a = await bySource(g, "w1042-site-a.csv");
            const b = await bySource(g, "w1042-site-b.csv");
            assert.equal(a.length, 12);
            assert.ok(!a.includes("N13"));
            assert.equal(b.length, 13);
            assert.ok(b.includes("N13"));
        },
        "edge width is bound to weight on the fixed range 0 to 1": async (g) => {
            const domain = await g.session((s) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
                return own.encode?.["edge.width"]?.domain;
            });
            assert.deepEqual(domain, [0, 1]);
            const widths = await look(g, "edge", "edge.width");
            assert.ok(new Set(Object.values(widths)).size > 1, "widths vary with weight");
        },
        "each region has one color of its own": async (g) => {
            const colors = await look(g, "node", "node.color");
            const regions = await g.session((s) => s.data.nodes().map((n) => [String(n.id), n.region]));
            const by = {};
            for (const [id, region] of regions) {
                if (!region) continue;
                by[region] ??= new Set();
                by[region].add(colors[id]);
            }
            assert.equal(Object.keys(by).length, 3);
            for (const [region, set] of Object.entries(by)) assert.equal(set.size, 1, region);
        },
    },

    pending: [
        {
            step: "prepared",
            action: "Prepared shared step open-a-generated-graph: an Erdos-Renyi null graph of site A's size and density, seed 1, in a second project page",
            reason: "it opens a second project page, and a workflow test makes one base open in one page (a walk may not open a page or go to an address, the runner's guard); generating into this page would replace the sites the checks read",
        },
        {
            step: 1,
            action: "Load one matrix per subject or site, padded to one shared node list",
            reason: "matrix-import (pending: missing; shared step build-a-network-from-a-matrix): no matrix reader and no collection of networks; long all-pairs CSVs load one at a time",
        },
        {
            step: 2,
            action: "Show every network as a panel with one layout and one scale",
            reason: "network-collection-small-multiples (pending: missing; shared step compare-networks-side-by-side): no small-multiples view",
        },
    ],
    knownBugs: [],
};
