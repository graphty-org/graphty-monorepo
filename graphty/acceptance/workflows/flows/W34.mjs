/**
 * W34 Kinship Networks from Genealogies: a three-generation genealogy read from a person table and a
 * kinship table, out-degree measured, a generation-ordered Layered (Graphviz) drawing where it
 * loads, sex drawn as shape and parent and union links in two colors, a kin path and every route
 * between two people. Every runnable step is a shared step, so the prepare builds it and the walk
 * shows the legend.
 *
 * Fixtures: fixtures/individuals.csv (id, sex, birth_year: I01-I14) and fixtures/genealogy.csv
 * (source, target, kind: 4 union rows and 18 parent rows). I14 has no link: 14 nodes, 22 edges, 2
 * components.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W34.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { legend } from "../steps.mjs";

// the data files beside the tests (a test may not import the runner, which imports it)
const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const text = (name) => readFileSync(`${FIXTURES}${name}`, "utf8");

/**
 * Runs in the page: the route a path run found, its nodes in order.
 * @param s the session
 * @returns the node ids on the route, first to last
 */
function route(s) {
    const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "shortest-path");
    const result = s.results.get(run.id);
    return s.data
        .nodes()
        .map((n) => [n.id, result.node(n.id)])
        .filter(([, v]) => v?.onPath)
        .sort((a, b) => a[1].order - b[1].order)
        .map(([id]) => id);
}

export default {
    id: "W34",
    name: "Kinship Networks from Genealogies",
    data: "fixtures/individuals.csv (14 people) and fixtures/genealogy.csv (22 directed kinship links)",

    async prepare(p) {
        await p.openFile("genealogy.csv");
        await p.session(
            async (s, { nodes, edges }) => {
                // load-tables-with-column-roles: the person table and the kinship table, with their roles
                const file = (body, name) => new File([body], name, { type: "text/csv" });
                const draft = await s.data.prepare(
                    {
                        config: { nodeFile: file(nodes, "individuals.csv"), edgeFile: file(edges, "genealogy.csv") },
                        name: "individuals.csv + genealogy.csv",
                    },
                    { guess: "values" },
                );
                await draft.load({
                    mapping: {
                        tables: {
                            nodes: { rowsAre: "nodes", key: "id" },
                            edges: { rowsAre: "edges", source: "source", target: "target", kind: "kind" },
                        },
                    },
                    directed: true,
                    mode: "replace",
                });
                const style = (name) => ({
                    name,
                    groups: "layers",
                    groupName: ({ rank, taken }) => {
                        let n = rank;
                        while (taken.includes(`Group ${n}`)) n += 1;
                        return `Group ${n}`;
                    },
                    groupPalettes: s.catalog
                        .palettes()
                        .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                        .map((palette) => palette.id),
                });
                // run-an-algorithm: Degree, outgoing
                await s.runs.start("degree", { direction: "out" }, { style: style("Degree") });
                // apply-a-layout: Layered (Graphviz), top to bottom
                await s.layout.set("graphviz-dot", { options: { rankdir: "TB" } });
                await s.layout.settle();
                // bind-a-node-style-to-a-column and bind-an-edge-style-to-a-column, into the Everything layers
                for (const [target, channel, kind, name] of [
                    ["node", "node.shape", "node", "sex"],
                    ["edge", "edge.color", "edge", "kind"],
                ]) {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const proposal = s.styles.proposeEncoding({ column: { kind, name }, channel });
                    if (!proposal.ok) throw new Error(`no ${channel} binding for ${name}: ${JSON.stringify(proposal)}`);
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                    await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
                }
                // find-a-path: I01 to I12, following edge direction, as the Path form passes it
                await s.runs.start(
                    "shortest-path",
                    { source: "I01", target: "I12", direction: "out" },
                    { style: { name: "Shortest path" } },
                );
                // find-every-route: I01 and I13 selected, then every route of at most 4 links
                await s.selection.apply({ nodes: ["I01", "I13"] }, "replace", { cause: "user" });
                await s.runs.start(
                    "all-paths",
                    { source: "I01", target: "I13", maxLength: 4 },
                    { style: { name: "Every route" } },
                );
            },
            { nodes: text("individuals.csv"), edges: text("genealogy.csv") },
        );
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
    },

    checks: {
        "the genealogy is 2 components, I14 the one unconnected person": async (g) => {
            const st = await g.session((s) => s.data.statistics({ scope: "all" }).components);
            assert.equal(st.count, 2);
            assert.equal(st.isolatedCount, 1);
        },
        "out-degree is 4 for I01 (one union and three children) and 0 for I10": async (g) =>
            assert.deepEqual(
                await g.session((s) => [
                    s.results.get("degree").node("I01").value,
                    s.results.get("degree").node("I10").value,
                ]),
                [4, 0],
            ),
        "in the Layered drawing every parent is ranked above its child": async (g) => {
            const { layout, ranks } = await g.session((s) => ({
                layout: s.layout.id,
                ranks: s.data
                    .edges()
                    .filter((e) => e.kind === "parent")
                    .map((e) => [e.source, e.target, s.positions.get(e.source).y, s.positions.get(e.target).y]),
            }));
            assert.equal(layout, "graphviz-dot");
            for (const [a, b, ya, yb] of ranks) assert.ok(ya > yb, `${a} (y ${ya}) is above ${b} (y ${yb})`);
        },
        "sex is drawn as two shapes": async (g) => {
            const [shapes, nodes] = [await g.nodeLook("node.shape"), await g.nodes()];
            assert.deepEqual(
                Object.keys(shapes).filter((id) => shapes[id] === null),
                [],
                "every node has a shape",
            );
            const bySex = {};
            for (const n of nodes) {
                bySex[n.sex] ??= new Set();
                bySex[n.sex].add(shapes[n.id]);
            }
            assert.equal(bySex.M.size, 1);
            assert.equal(bySex.F.size, 1);
            assert.notEqual([...bySex.M][0], [...bySex.F][0]);
        },
        "parent and union links off the highlighted routes are drawn in different colors": async (g) => {
            const [colors, edges] = [await g.edgeLook("edge.color"), await g.edges()];
            // the Shortest path and Every route layers paint their own edges above the Everything layer
            const routed = new Set(
                await g.session((s) =>
                    s.runs
                        .list()
                        .filter((r) => ["shortest-path", "all-paths"].includes(s.runs.get(r.id).record.algorithm))
                        .flatMap((r) => {
                            const result = s.results.get(r.id);
                            return s.data
                                .edges()
                                .filter((e) => result.edge(e.id)?.onPath || result.edge(e.id)?.in)
                                .map((e) => e.id);
                        }),
                ),
            );
            assert.deepEqual(
                Object.keys(colors).filter((id) => colors[id] === null),
                [],
                "every edge has a color",
            );
            const byKind = {};
            for (const e of edges.filter((x) => !routed.has(x.id))) {
                byKind[e.kind] ??= new Set();
                byKind[e.kind].add(colors[e.id]);
            }
            assert.equal(byKind.parent.size, 1);
            assert.equal(byKind.union.size, 1);
            assert.notEqual([...byKind.parent][0], [...byKind.union][0]);
        },
        "the Shortest path layer exists and the route runs I01, I06, I12": async (g) => {
            assert.ok((await g.layers()).includes("Shortest path"), JSON.stringify(await g.layers()));
            assert.deepEqual(await g.session(route), ["I01", "I06", "I12"]);
        },
        "Every route lists at least one route from I01 to I13, none longer than 4": async (g) => {
            const paths = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "all-paths");
                return s.results.get(run.id).graph.paths;
            });
            assert.ok(paths.length >= 1, "at least one route");
            for (const p of paths) {
                assert.ok(p.length <= 4, JSON.stringify(p));
                assert.equal(p.nodes[0], "I01");
                assert.equal(p.nodes.at(-1), "I13");
            }
        },
        "the legend lists the sex shapes and the link kinds": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const text = await region.innerText();
            for (const value of ["M", "F", "parent", "union"]) assert.match(text, new RegExp(String.raw`\b${value}\b`));
        },
    },

    pending: [
        {
            step: 6,
            action: "Assign generations using only parent-child edges (marriages on the same row)",
            reason: "missing: the layered layout treats union edges like any edge and has no option to rank by the parent-child kind only",
        },
        {
            step: 12,
            action: "Census marriage circuits (pattern search over kin paths)",
            reason: "pending shared step search-for-a-pattern (missing: only Every route exists)",
        },
        {
            step: 13,
            action: "Compare kinship structure across two societies",
            reason: "pending shared step compare-networks-side-by-side (missing)",
        },
    ],
    knownBugs: [],
};
