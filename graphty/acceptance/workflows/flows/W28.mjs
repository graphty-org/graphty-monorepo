/**
 * W28 Two-Mode Affiliation Data -- Projection, Weighting and Bipartite Analysis: a people-to-event
 * attendance table drawn as two columns, shaped by kind, then projected onto the people (two people
 * linked by the events they share, weighted by how many) and analyzed there, with the legend.
 *
 * The plan reads the state twice, before and after the projection. Prepare reads the two-mode graph
 * just before it projects (kept in twoMode), and the checks assert on that reading and on the
 * projected graph.
 *
 * Corrections to the plan, from the source: the projection does not need the source-steps
 * experiment. It is graphty-element's link join (graphty-element/docs/guide/joins.md, "Linking nodes
 * that share a value"): the table read again onto the graph, each row mapped to its person, a pair
 * of people linked by each event they share, the edge's "shared" value counting them. The event nodes
 * stay in the data, so the one-mode person graph is the people kept by a filter card, and the
 * projection's runs read that working graph.
 *
 * Data: fixtures/w28-memberships.csv (person,event; person01 to person10, event1 to event5, 25 rows).
 * (fixtures/memberships.csv is a different table, the Davis Southern Women data another test opens.)
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W28.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { canvasTool } from "../steps.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A data file's text, found as u.file finds it: fixtures/ first, then the design studio's files.
 * (The test cannot import the runner's own fileOf: the runner imports this file.)
 * @param name the file's name
 * @returns its text
 */
const textOf = (name) => {
    const own = join(here, "../fixtures", name);
    return readFileSync(existsSync(own) ? own : join(here, "../../../../design/ui/studio/tool/files", name), "utf8");
};

const FILE = "w28-memberships.csv";
const TABLE = textOf(FILE);

/**
 * How many events each pair of people share, worked out from the table: "personA|personB" (sorted)
 * to the count. The projection should link exactly these pairs, each edge's "shared" this count.
 */
const SHARED = (() => {
    const byEvent = new Map();
    for (const line of TABLE.trim().split("\n").slice(1)) {
        const [person, event] = line.split(",");
        byEvent.set(event, [...(byEvent.get(event) ?? []), person]);
    }
    const pairs = {};
    for (const people of byEvent.values())
        for (const a of people) for (const b of people) if (a < b) pairs[`${a}|${b}`] = (pairs[`${a}|${b}`] ?? 0) + 1;
    return pairs;
})();

/** The two-mode graph as prepare read it, just before the projection. */
let twoMode;

export default {
    id: "W28",
    name: "Two-Mode Affiliation Data -- Projection, Weighting and Bipartite Analysis",
    data: "fixtures/w28-memberships.csv (person,event; 10 people, 5 events, 25 rows)",

    async prepare(p) {
        await p.openFile(FILE);
        await p.session(async (s, text) => {
            // load-tables-with-column-roles: every source node a person, every target node an event
            const file = new File([text], "w28-memberships.csv", { type: "text/csv" });
            const draft = await s.data.prepare({ config: { file }, name: file.name }, { guess: "values" });
            await draft.load({
                mapping: { source: "person", target: "event", sourceKind: "person", targetKind: "event" },
                mode: "replace",
            });
            await s.layout.set("bipartite", { options: { groupBy: "kind" } });
            await s.layout.settle();
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "node", name: "kind" },
                channel: "node.shape",
            });
            if (!proposal.ok) throw new Error(`no shape binding: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.shape"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.shape": proposal.binding } });
        }, TABLE);
        // the plan's first read: the two-mode graph, before the projection changes it
        twoMode = await p.session((s) => {
            const at = (kind) =>
                s.data
                    .nodes()
                    .filter((n) => n.kind === kind)
                    .map((n) => s.positions.get(n.id));
            return {
                nodes: s.data.nodes().length,
                edges: s.data.edges().length,
                kinds: [...new Set(s.data.nodes().map((n) => n.kind))].sort(),
                shapes: Object.fromEntries(
                    s.data
                        .nodes()
                        .map((n) => [n.kind, JSON.stringify(s.styles.explain({ node: n.id }).merged["node.shape"])]),
                ),
                layout: [s.layout.id, s.layout.options.groupBy],
                people: at("person"),
                events: at("event"),
            };
        });
        // project-shared-value-edges, then Degree, Clustering coefficient and Louvain on the people
        await p.session(async (s, text) => {
            const file = new File([text], "w28-memberships.csv", { type: "text/csv" });
            const draft = await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" });
            await draft.load({
                join: { keys: [{ file: "person", graph: "id" }], shape: "link", link: { columns: ["event"] } },
            });
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "expression", where: "data.kind == 'person'" },
                name: "People",
            });
            const style = (name) => ({
                name,
                groups: "layers",
                groupPalettes: s.catalog
                    .palettes()
                    .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                    .map((palette) => palette.id),
            });
            await s.runs.start("degree", {}, { style: style("Degree") });
            await s.runs.start("clustering-coefficient", {}, { style: style("Clustering coefficient") });
            await s.runs.start("louvain", {}, { seed: 1, style: style("Louvain") });
        }, TABLE);
    },

    async walk(u) {
        await u.step("9. Show the legend", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    checks: {
        "the Legend region lists the node shape by kind, for the people the projection shows": async (g) => {
            // the legend is shown after the projection, when the People card hides the event nodes,
            // and a legend lists the values of what is drawn: person, and no longer event
            const text = await g.page
                .getByRole("region", { name: "Legend" })
                .getByRole("group", { name: "Shape: kind" })
                .innerText();
            assert.match(text, /\bperson\b/, text);
            assert.doesNotMatch(text, /\bevent\b/, text);
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b.field ?? null)}`),
            );
            assert.ok(
                blocks.some((b) => b.startsWith("node.shape") && b.includes("kind")),
                blocks.join("; "),
            );
        },
        "before the projection: 15 nodes and 25 edges, every node a person or an event, shaped by kind": () => {
            assert.deepEqual([twoMode.nodes, twoMode.edges, twoMode.kinds], [15, 25, ["event", "person"]]);
            assert.notEqual(
                twoMode.shapes.person,
                twoMode.shapes.event,
                "people and events are drawn in different shapes",
            );
        },
        "before the projection, the layout is two columns by kind: people share one coordinate, events another": () => {
            const spread = (points, axis) =>
                Math.max(...points.map((p) => p[axis])) - Math.min(...points.map((p) => p[axis]));
            const axis = spread(twoMode.people, "x") < 1e-6 ? "x" : "y";
            const facts = {
                people: spread(twoMode.people, axis),
                events: spread(twoMode.events, axis),
                apart: Math.abs(twoMode.people[0][axis] - twoMode.events[0][axis]),
            };
            assert.deepEqual(twoMode.layout, ["bipartite", "kind"]);
            assert.ok(facts.people < 1e-6 && facts.events < 1e-6, JSON.stringify(facts));
            assert.ok(facts.apart > 0, JSON.stringify(facts));
        },
        "after projecting onto the people: a one-mode person graph whose edge weights count shared events": async (
            g,
        ) => {
            const facts = await g.session((s) => ({
                kinds: [...new Set(s.data.nodes({ scope: "visible" }).map((n) => n.kind))],
                nodes: s.data.nodes({ scope: "visible" }).length,
                links: Object.fromEntries(
                    s.data.edges({ scope: "visible" }).map((e) => [[e.source, e.target].sort().join("|"), e.shared]),
                ),
                edges: s.data.edges({ scope: "visible" }).length,
            }));
            assert.deepEqual([facts.kinds, facts.nodes], [["person"], 10]);
            // one edge per pair of people who share an event, weighted by how many they share
            assert.equal(facts.edges, Object.keys(SHARED).length);
            assert.deepEqual(facts.links, SHARED);
        },
        "Degree, Clustering coefficient and Louvain finished on every person": async (g) => {
            const missing = await g.session((s) => {
                const out = [];
                for (const key of ["degree", "clustering-coefficient", "louvain"]) {
                    const run = s.runs.list().find((r) => r.algorithm === key);
                    if (run?.status !== "succeeded") out.push(`${key} ${run?.status}`);
                    else
                        for (const n of s.data.nodes({ scope: "visible" }))
                            if (!s.results.get(run.id).node(n.id)) out.push(`${key} ${n.id}`);
                }
                return out;
            });
            assert.deepEqual(missing, []);
        },
    },

    pending: [],
    knownBugs: [],
};
