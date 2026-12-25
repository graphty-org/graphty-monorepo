/**
 * W49 Group Interactions Kept as Groups (Hypergraphs and Simplicial Complexes): the Davis Southern
 * Women memberships in node-to-group form (an event is a node), with one padded name merged into
 * the woman it names, projected through a join into edges between women who share an event, laid out, grouped
 * by Louvain, outlined by a hull per group and colored by group. Every runnable step is a shared
 * step, so the prepare builds it and the walk shows the legend; hyperedges as first-class groups
 * are pending.
 *
 * Against the plan: its fix-a-data-issue step ("Trim" on a padded name) has no issue to fix: graphty-element's
 * data issues leave id and edge-end columns alone (graphty-element/src/session/issues.ts,
 * isIdColumn), so "Evelyn Jefferson " (an unknown end) comes in as a node of its own. The prepare merges it into "Evelyn Jefferson" with
 * session.data.mergeNodes, the route the merge-matching-nodes shared step documents for two
 * spellings of one name.
 *
 * Fixture: fixtures/memberships-trim.csv is fixtures/memberships.csv (see W47) with the first row's
 * member written "Evelyn Jefferson " (one trailing space). The plan writes it "Evelyn "; the Davis
 * data names each woman in full, so the padded name is her full name. It loads with
 * fixtures/memberships-nodes.csv as the node table.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W49.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { legend } from "../steps.mjs";

// the data files beside the tests (a test may not import the runner, which imports it)
const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const text = (name) => readFileSync(`${FIXTURES}${name}`, "utf8");

// what the prepare recorded before the projection
let made = null;

export default {
    id: "W49",
    name: "Group Interactions Kept as Groups (Hypergraphs and Simplicial Complexes)",
    data: "fixtures/memberships-nodes.csv (32 nodes) and fixtures/memberships-trim.csv (89 memberships, one padded name)",

    async prepare(p) {
        await p.openFile("memberships-trim.csv");
        made = await p.session(
            async (s, { nodes, edges, plain }) => {
                const file = (body, name) => new File([body], name, { type: "text/csv" });
                // load-tables-with-column-roles: the node table with Kind, and the membership table
                const draft = await s.data.prepare(
                    {
                        config: {
                            nodeFile: file(nodes, "memberships-nodes.csv"),
                            edgeFile: file(edges, "memberships-trim.csv"),
                        },
                        name: "memberships-nodes.csv + memberships-trim.csv",
                    },
                    { guess: "values" },
                );
                await draft.load({
                    mapping: {
                        tables: {
                            nodes: { rowsAre: "nodes", key: "id", kind: "kind" },
                            edges: { rowsAre: "edges", source: "member", target: "event" },
                        },
                    },
                    directed: false,
                    mode: "replace",
                });
                const issues = s.data.issues().map((i) => ({ code: i.code, current: i.current, params: i.params }));
                // fix-a-data-issue: graphty-element raises no Trim issue for a padded edge end (its value
                // fixes skip id and end columns: graphty-element/src/session/issues.ts isIdColumn), so the
                // padded name is a node of its own; it is merged into the trimmed one, the
                // merge-matching-nodes way
                for (const n of s.data.nodes()) {
                    const clean = String(n.id).trim();
                    if (clean !== n.id && s.data.node(clean)) await s.data.mergeNodes([clean, n.id], { into: clean });
                }
                const kind = new Map(s.data.nodes().map((n) => [n.id, n.kind]));
                const eventDegrees = {};
                for (const e of s.data.edges()) {
                    const ev = kind.get(e.source) === "event" ? e.source : e.target;
                    eventDegrees[ev] = (eventDegrees[ev] ?? 0) + 1;
                }
                const before = {
                    issues,
                    nodes: s.data.nodes().length,
                    edges: s.data.edges().length,
                    open: s.data.issues().length,
                    eventDegrees,
                };
                // join-columns-onto-nodes: the memberships joined as edges between women sharing an event
                // session.data.import ignores a join choice (issue #11096), so the join is
                // made as the app's join screen makes it: a draft onto the graph, loaded with the join
                await (
                    await s.data.prepare(
                        { config: { file: file(plain, "memberships.csv") }, name: "memberships.csv" },
                        { onto: "graph" },
                    )
                ).load({
                    join: {
                        keys: [{ file: "member", graph: "id" }],
                        shape: "link",
                        link: { columns: ["event"], as: "edges" },
                    },
                });
                const projected = s.data
                    .edges()
                    .slice(before.edges)
                    .map((e) => e.id);
                // apply-a-layout: force, ForceAtlas2, the app's starting seed
                await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
                await s.layout.settle();
                // run-an-algorithm: Louvain, seeded, with the style the app's Run passes
                const louvain = s.runs.start(
                    "louvain",
                    {},
                    {
                        seed: 1,
                        style: {
                            name: "Louvain",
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
                        },
                    },
                );
                await louvain;
                const path = s.results.path(louvain.id, "group");
                // add-a-shader: a hull per Louvain group on the Everything node layer
                let own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                await s.styles.update(
                    own.id,
                    { set: { ...own.set, "node.shaders": [{ shader: "metaball-hull", groupBy: path }] } },
                    { keepEmpty: true },
                );
                // bind-a-node-style-to-a-column: node color by the Louvain group
                own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const proposal = s.styles.proposeEncoding({ run: louvain.id, field: "group", channel: "node.color" });
                if (!proposal.ok)
                    throw new Error(`no color binding for the Louvain groups: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
                await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
                return { before, projected, path, louvain: louvain.id };
            },
            {
                nodes: text("memberships-nodes.csv"),
                edges: text("memberships-trim.csv"),
                plain: text("memberships.csv"),
            },
        );
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
    },

    checks: {
        "the padded name came in as an unknown end, and after the merge there are 32 nodes and no open issue":
            async () => {
                assert.ok(
                    made.before.issues.some((i) => i.code === "unknown-end"),
                    `the padded name was an unknown end: ${JSON.stringify(made.before.issues)}`,
                );
                assert.equal(made.before.nodes, 32);
                assert.equal(made.before.open, 0);
            },
        "each event's degree is its group size": async (g) => {
            const sizes = await g.session((s) => {
                const out = {};
                for (const n of s.data.nodes()) if (n.kind === "event") out[n.id] = 0;
                return out;
            });
            const memberships = readFileSync(`${FIXTURES}memberships.csv`, "utf8").trim().split("\n").slice(1);
            for (const row of memberships) sizes[row.split(",").at(-1)] += 1;
            assert.deepEqual(made.before.eventDegrees, sizes);
        },
        "the projected edges each join two women": async (g) => {
            const ends = await g.session((s, ids) => {
                const kind = new Map(s.data.nodes().map((n) => [n.id, n.kind]));
                return s.data
                    .edges()
                    .filter((e) => ids.includes(e.id))
                    .map((e) => `${kind.get(e.source)}-${kind.get(e.target)}`);
            }, made.projected);
            assert.ok(ends.length > 0, "the join made edges");
            assert.deepEqual([...new Set(ends)], ["woman-woman"]);
        },
        "the Everything node layer draws a hull per Louvain group": async (g) =>
            assert.deepEqual(
                await g.session(
                    (s) =>
                        s.styles.list().find((l) => l.name === "Everything" && l.target === "node").set["node.shaders"],
                ),
                [{ shader: "metaball-hull", groupBy: made.path }],
            ),
        "nodes are drawn in one color per Louvain group": async (g) => {
            const [colors, groups] = [
                await g.nodeLook("node.color"),
                await g.session(
                    (s, id) =>
                        Object.fromEntries(s.data.nodes().map((n) => [n.id, s.results.get(id).node(n.id)?.group])),
                    made.louvain,
                ),
            ];
            assert.deepEqual(
                Object.keys(colors).filter((id) => colors[id] === null),
                [],
                "every node has a color",
            );
            const byGroup = {};
            for (const [id, group] of Object.entries(groups)) {
                byGroup[group] ??= new Set();
                byGroup[group].add(colors[id]);
            }
            for (const [group, set] of Object.entries(byGroup)) assert.equal(set.size, 1, `group ${group}`);
        },
        "the legend lists the groups": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            assert.match(await region.innerText(), /Group 1/);
        },
    },

    pending: [
        {
            step: 11,
            action: "Import HIF / XGI-DATA hyperedges as first-class groups",
            reason: "missing: no reader option for HIF or XGI-DATA hyperedges as first-class groups",
        },
    ],
    knownBugs: [],
};
