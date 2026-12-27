/**
 * W78 Transitive Vulnerability Triage Across a Portfolio: three applications' SBOMs flattened to one
 * edge list (no SBOM format reads), each edge from a package to what it depends on. An analyst finds
 * which applications reach the vulnerable log4j-core@2.14.1 and explains each path from app-a.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W78.
 */
import assert from "node:assert/strict";

import { bindStyle, loadTables } from "../prepare-data.mjs";
import { everyRouteOut, filterDone, find, findAndPick, newFilter, place, relativeStep } from "../steps.mjs";

const LOG4J = "log4j-core@2.14.1";

export default {
    id: "W78",
    name: "Transitive Vulnerability Triage Across a Portfolio",
    data: "fixtures/sbom-packages.csv (applications and packages, cvss) and fixtures/sbom-deps.csv (source depends on target)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "sbom-packages.csv",
            edges: "sbom-deps.csv",
            roles: { nodes: { key: "id" }, edges: { source: { column: "source" }, target: { column: "target" } } },
            directed: true,
        });
        await bindStyle(p, "node.color", "cvss");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [18, 19]);
    },

    async walk(u) {
        await u.step("2. Find which applications reach the vulnerable component", async () => {
            await find(u, LOG4J);
            await newFilter(u, "nodes");
            await relativeStep(u, "Upstream of", "Selected");
            await filterDone(u);
        });
        await u.step("3. Explain each path from app-a to the component", async () => {
            await place(u, "Graph");
            await findAndPick(u, "app-a");
            await findAndPick(u, LOG4J, "Nodes", true);
            await everyRouteOut(u);
        });
    },

    checks: {
        "the applications shown are app-a and app-c; app-b is hidden": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .filter((n) => n.kind === "application")
                        .map((n) => n.id)
                        .sort(),
                ),
                ["app-a", "app-c"],
            ),
        "every route from app-a finds 2 routes, of 5 and 7 hops": async (g) => {
            const r = await g.session((s) => {
                const run = s.runs.list().find((x) => x.algorithm === "all-paths");
                const { found, shortest, longest, paths } = s.results.get(run.id).graph;
                return { found, shortest, longest, last: paths.map((p) => p.nodes.slice(-2)) };
            });
            assert.deepEqual([r.found, r.shortest, r.longest], [2, 5, 7]);
            // the direct dependency on log4j-core in each route is the planted fix point
            assert.deepEqual(r.last.map(([fix]) => fix).sort(), ["log4j-api@2.14.1", "log4j-jul@2.14.1"]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Open a CycloneDX or SPDX SBOM directly",
            reason: "dependency-format-import (no SBOM reader)",
        },
        {
            step: 4,
            action: "Search the portfolio by coordinates and version range",
            reason: "pattern-search (missing)",
        },
        {
            step: 5,
            action: "Mark missing edges as unknown rather than absent",
            reason: "unknown-edge-marking (partial)",
        },
        {
            step: 6,
            action: "Ring-per-level sunburst view",
            reason: "layout-radial (rings around a node exist; no sunburst)",
        },
    ],
    knownBugs: [],
};
