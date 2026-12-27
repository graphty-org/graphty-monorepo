/**
 * W1006 Product Space Country Overlay and Diversification Opportunities: 40 products at fixed
 * coordinates, linked by proximity; a backbone card keeps the strong links and the spanning tree,
 * sectors are colored, a country's RCA columns are joined on, and a layer paints the products the
 * country exported in 2019. The walk switches that layer's condition to the 2020 column on the same
 * coordinates.
 *
 * fixtures/w1006-max-spanning-tree.json lists the maximum spanning tree over proximity (the 39
 * edges Kruskal picks taking the strongest links first), written with the proximity table.
 *
 * Differences from the plan, from the source: the tables are loaded through graphty-element after
 * "Open a file" (load-tables-with-column-roles' own call), with x and y as position roles and the
 * layout kept on them; the 'Present 2019' layer's condition is written as the condition editor
 * writes one (a branch that adds the nodes whose rca2019 is at least 1).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1006.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { weightMeaning } from "../prepare.mjs";
import { bindStyle, csvRows, fixturePath, joinOntoNodes, loadTables, look } from "../prepare-data.mjs";
import { layerMembers, runFor } from "../prepare-analysis.mjs";
import { openWhich, place } from "../steps.mjs";

const TREE = JSON.parse(readFileSync(fixturePath("w1006-max-spanning-tree.json"), "utf8"));
const PRODUCTS = csvRows("w1006-products.csv");
const PROXIMITY = csvRows("w1006-proximity.csv");
const COUNTRY = csvRows("w1006-country.csv");
const pair = (a, b) => [String(a), String(b)].sort().join("-");

/** Every node's position just before the walk, read at the end of the prepare. */
const before = { positions: {} };

export default {
    id: "W1006",
    name: "Product Space Country Overlay and Diversification Opportunities",
    data: "fixtures/w1006-products.csv (40 products with x, y), w1006-proximity.csv (120 links) and w1006-country.csv",

    async prepare(p) {
        await loadTables(p, {
            nodes: "w1006-products.csv",
            edges: "w1006-proximity.csv",
            roles: {
                nodes: { key: "id", x: "x", y: "y" },
                edges: { source: "from", target: "to", weight: "proximity" },
            },
            directed: false,
        });
        await weightMeaning(p, "strength");
        const tree = await runFor(p, "kruskal", "Minimum spanning tree");
        await p.session(async (s, run) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Backbone",
                rule: {
                    kind: "union",
                    side: "edges",
                    within: "graph",
                    branches: [
                        {
                            start: "none",
                            steps: [
                                { op: "add", rule: { kind: "range", attribute: "data.proximity", min: 0.55 } },
                                {
                                    op: "add",
                                    rule: {
                                        kind: "text",
                                        reads: s.results.path(run, "in"),
                                        mode: "exact",
                                        text: "true",
                                    },
                                },
                            ],
                        },
                    ],
                },
            });
        }, tree);
        await bindStyle(p, "node.color", "sector");
        await joinOntoNodes(p, "w1006-country.csv", "product", ["rca2019", "rca2020"]);
        await p.session(async (s) => {
            await s.styles.add({
                name: "Present 2019",
                target: "node",
                selector: {
                    match: "rule",
                    where: {
                        kind: "union",
                        side: "nodes",
                        within: "graph",
                        branches: [
                            {
                                start: "none",
                                steps: [{ op: "add", rule: { kind: "range", attribute: "data.rca2019", min: 1 } }],
                            },
                        ],
                    },
                },
                set: { "node.color": "#000000" },
            });
            // find-a-node: product 7 by its name
            const hit = s.find("Product 7").records.find((r) => r.kind === "node" && r.name === "Product 7");
            await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
        });
        assert.equal(
            (await layerMembers(p, "Present 2019")).length,
            12,
            "the overlay starts on the 12 products of 2019",
        );
        before.positions = await p.session((s) =>
            Object.fromEntries(
                s.data.nodes().map((n) => [String(n.id), [s.positions.get(n.id).x, s.positions.get(n.id).y]]),
            ),
        );
    },

    async walk(u) {
        await u.step("3. Switch the overlay to another year on the same coordinates", async () => {
            await place(u, "Graph");
            await u.page
                .getByRole("tree", { name: "Style layers" })
                .getByRole("treeitem", { name: /^Present 2019,/ })
                .click();
            await openWhich(u);
            await u.page
                .getByRole("dialog", { name: "Present 2019 / Which nodes" })
                .getByRole("button", { name: "Value: rca2019", exact: true })
                .click();
            await u.page.getByRole("combobox", { name: "Find attributes, results" }).waitFor();
            await u.type("rca2020");
            await u.key("Enter");
            // a picked value replaces the step's test with none (StepPane's ValueField keeps only the
            // verb), so the 1-or-more bound is typed again for the new year
            await u.click(u.page.getByRole("textbox", { name: "rca2020 from, number" }));
            await u.type("1");
            await u.click(u.page.getByRole("button", { name: "Done", exact: true }));
        });
    },

    checks: {
        "the overlay now paints the 15 products with rca2020 of 1 or more": async (g) => {
            const want = COUNTRY.filter((r) => r.rca2020 >= 1)
                .map((r) => r.product)
                .sort();
            assert.deepEqual(await layerMembers(g, "Present 2019"), want);
        },
        "no node moved, and every product sits at its file's x and y": async (g) => {
            const now = await g.session((s) =>
                Object.fromEntries(
                    s.data.nodes().map((n) => [String(n.id), [s.positions.get(n.id).x, s.positions.get(n.id).y]]),
                ),
            );
            for (const [id, was] of Object.entries(before.positions))
                assert.ok(Math.abs(now[id][0] - was[0]) < 1e-6 && Math.abs(now[id][1] - was[1]) < 1e-6, `${id} moved`);
            // positions are stored as 32-bit floats, so the file's value is compared as one
            for (const r of PRODUCTS)
                assert.ok(
                    now[r.id][0] === Math.fround(Number(r.x)) && now[r.id][1] === Math.fround(Number(r.y)),
                    `${r.id} is at ${now[r.id]}, not ${r.x}, ${r.y}`,
                );
        },
        "the spanning tree is the maximum spanning tree over proximity": async (g) => {
            const chosen = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "kruskal");
                const result = s.results.get(run.id);
                return s.data
                    .edges()
                    .filter((e) => result.edge(e.id)?.in === true)
                    .map((e) => [e.source, e.target]);
            });
            assert.deepEqual(
                chosen.map(([a, b]) => pair(a, b)).sort(),
                [...TREE].map((t) => pair(...t.split("-"))).sort(),
            );
        },
        "the backbone shows the 30 strong links plus the tree's": async (g) => {
            const shown = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => [e.source, e.target]));
            const want = new Set([
                ...PROXIMITY.filter((r) => r.proximity >= 0.55).map((r) => pair(r.from, r.to)),
                ...TREE.map((t) => pair(...t.split("-"))),
            ]);
            assert.deepEqual(shown.map(([a, b]) => pair(a, b)).sort(), [...want].sort());
        },
        "each sector has one color of its own": async (g) => {
            const colors = await look(g, "node", "node.color");
            const painted = new Set(await layerMembers(g, "Present 2019"));
            const by = {};
            for (const r of PRODUCTS.filter((x) => !painted.has(x.id))) {
                by[r.sector] ??= new Set();
                by[r.sector].add(colors[r.id]);
            }
            for (const [sector, set] of Object.entries(by)) assert.equal(set.size, 1, sector);
            assert.equal(new Set(Object.values(by).map((set) => [...set][0])).size, Object.keys(by).length);
        },
        "every product carries rca2019 and rca2020": async (g) => {
            const missing = await g.session((s) =>
                s.data
                    .nodes()
                    .filter((n) => typeof n.rca2019 !== "number" || typeof n.rca2020 !== "number")
                    .map((n) => n.id),
            );
            assert.deepEqual(missing, []);
        },
    },

    pending: [
        {
            step: 1,
            action: "Binarize a country-by-product table by RCA and project to product proximity",
            reason: "relatedness-from-presence-matrix (pending: missing; shared step build-a-network-from-a-matrix): no RCA binarization or proximity projection",
        },
        {
            step: 2,
            action: "Rank absent products by density and link the table to the map",
            reason: "relatedness-from-presence-matrix (missing): no density computation",
        },
        {
            step: 4,
            action: "Show two years or two countries side by side on the same coordinates",
            reason: "shared-fixed-layout (missing): no side-by-side view with shared positions",
        },
    ],
    // kruskal reads only a distance weight: over proximity, a strength, it reads no weight and
    // returns an unweighted tree, and no option takes the maximum tree
    knownBugs: [
        {
            check: "the spanning tree is the maximum spanning tree over proximity",
            bug: 11717,
        },
        {
            check: "the backbone shows the 30 strong links plus the tree's",
            bug: 11717,
        },
    ],
};
