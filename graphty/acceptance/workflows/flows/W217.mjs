/**
 * W217 Building and Querying a Multi-Tier Supply Graph: a sourcing analyst loads a bill of
 * materials, folds its repeated row, joins shipping records and ownership as more edges, merges a
 * shipper spelled two ways, predicts missing links, lists single-sourced inputs, paints shared,
 * flagged and watch-list exposure, lays the tiers out and colors edges by type. Typed pattern search
 * is missing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W217.
 * Fixtures: fixtures/tier-bom.csv (35 rows, supplier to buyer, edge_type trade; one row repeated),
 * fixtures/tier-lading.csv (10 shipments; 'Acme Ltd' is also written 'ACME LTD.') and
 * fixtures/tier-ownership.csv (6 rows, owner to owned, edge_type ownership; the owners HoldCo and
 * GroupX are new nodes). Named for the tiers because bom.csv, lading.csv and ownership.csv may belong
 * to other tests. The plan joins "between existing nodes", but the owners and the second spelling
 * are not in the bill of materials, so the joins add their unknown ends. The Tree layout's root is
 * F1 (the plan names none, and a layout moves only what the Single source filter shows). The
 * expected lists were worked out from the three files.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { applyLayout, bindStyle, filterCard, fixturePath, loadTables } from "../prepare-data.mjs";
import { fixEveryIssue, joinSuggested, layerMembers, relativeLayer, resultPath, runFor } from "../prepare-analysis.mjs";

const SINGLE_SOURCE = ["F1", "R10", "R2", "R4", "R5", "R7", "R9", "W1"];
const SHARED = ["Acme Ltd", "GroupX", "HoldCo", "R10", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "T2C", "W1"];
const text = (name) => readFileSync(fixturePath(name), "utf8");

export default {
    id: "W217",
    name: "Building and Querying a Multi-Tier Supply Graph",
    data: "fixtures/tier-bom.csv (35 rows), fixtures/tier-lading.csv (10 rows), fixtures/tier-ownership.csv (6 rows)",

    async prepare(p) {
        await loadTables(p, {
            edges: "tier-bom.csv",
            roles: { edges: { source: "from", target: "to", kind: "edge_type" } },
            directed: true,
        });
        const fixed = await fixEveryIssue(p);
        assert.equal(fixed.length, 1, `the repeated row: ${fixed.join("; ")}`);
        await joinSuggested(p, "tier-lading.csv", text("tier-lading.csv"), { unknownEnds: "add" });
        await p.session((s) => s.data.mergeNodes(["ACME LTD.", "Acme Ltd"], { into: "Acme Ltd" }));
        await joinSuggested(p, "tier-ownership.csv", text("tier-ownership.csv"), { unknownEnds: "add" });
        await runFor(p, "link-prediction", "Link prediction");
        const inDegree = await runFor(p, "degree", "Degree", { direction: "in" });
        await filterCard(p, {
            name: "Single source",
            side: "nodes",
            steps: [{ op: "keep", rule: { kind: "range", attribute: await resultPath(p, inDegree), min: 1, max: 1 } }],
        });
        await relativeLayer(p, "Shared upstream", [
            { kind: "hops", of: { nodes: ["T1A"] }, direction: "in" },
            { kind: "hops", of: { nodes: ["T1B"] }, direction: "in" },
        ]);
        await relativeLayer(p, "Downstream of flagged", [{ kind: "hops", of: { nodes: ["F1"] }, direction: "out" }]);
        await relativeLayer(p, "Near watch list", [{ kind: "hops", of: { nodes: ["W1"] }, max: 2 }]);
        // a layout moves only what is shown, so the Tree's root is a shown node: the flagged
        // single-sourced supplier F1 (OEM, at the top, has many sources and is filtered out)
        await applyLayout(p, "hierarchical", { options: { start: "F1" } });
        await bindStyle(p, "edge.color", "edge_type");
    },

    // every runnable part of this workflow is prepared; its one own step is pending
    async walk() {},

    checks: {
        // the whole graph where the Single source filter would hide what a check is about
        "three sources, every edge trade or ownership, and no ACME LTD. left": async (g) => {
            const facts = await g.session((s) => ({
                sources: s.data.sources().map((x) => x.name),
                types: [...new Set(s.data.edges({ scope: "graph" }).map((e) => e.edge_type))].sort(),
                ids: s.data.nodes({ scope: "graph" }).map((n) => String(n.id)),
            }));
            assert.equal(facts.sources.length, 3, JSON.stringify(facts.sources));
            assert.deepEqual(facts.types, ["ownership", "trade"]);
            assert.ok(!facts.ids.includes("ACME LTD."), "the second spelling was merged");
        },
        "the shown nodes are exactly the single-sourced inputs": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .map((n) => String(n.id))
                        .sort(),
                ),
                SINGLE_SOURCE,
            ),
        "the Shared upstream layer holds exactly the suppliers T1A and T1B share": async (g) =>
            assert.deepEqual(await layerMembers(g, "Shared upstream", "graph"), SHARED),
        "trade and ownership edges are drawn in different colors": async (g) => {
            const colors = await g.session((s) => {
                const one = (type) => s.data.edges({ scope: "graph" }).find((e) => e.edge_type === type).id;
                return ["trade", "ownership"].map((t) =>
                    JSON.stringify(s.styles.explain({ edge: one(t) }).merged["edge.color"]),
                );
            });
            assert.notEqual(colors[0], colors[1]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Search for typed patterns (shipper -> consignee owned by a listed parent)",
            reason: "search-for-a-pattern is missing: only Every route exists",
        },
    ],
    knownBugs: [],
};
