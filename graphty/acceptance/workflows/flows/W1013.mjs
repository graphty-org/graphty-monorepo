/**
 * W1013 Investigating One Customer, Household or Corporate Family: a corporate family (a parent P,
 * 4 subsidiaries, 6 members) loaded from a graph database, two subsidiaries expanded with a limit of
 * 10, ownership kept, drawn as a tree under P and read as of an effective date. The walk reads, in
 * the Data place, whether an expansion was cut by its cap. The remaining-neighbor count, an as-of
 * comparison, editing a relationship and hierarchy scenarios are pending.
 *
 * No database runs: fixtures/mock-neo4j.mjs answers the Neo4j Query API in the prepare
 * (page.route); S2 has 30 more neighbors on the server than the family query returns, so its
 * expansion with limit 10 is capped. The base open is the karate club sample, only to create the
 * workspace's graph; the network load replaces it.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1013.
 */
import assert from "node:assert/strict";

import { serveNeo4j } from "../fixtures/mock-neo4j.mjs";
import { applyLayout } from "../prepare-data.mjs";
import { place } from "../steps.mjs";

const ENDPOINT = "https://registry.example:7473";
const QUERY = 'MATCH (p:Company {id: "P"})-[*1..2]-(x) RETURN p, x';
const EFFECTIVE = "2020-01-01";
const SOURCE = "Neo4j registry.example";

const node = (id, label) => ({ id, labels: [label], properties: { name: id } });
const rel = (id, type, from, to, start, end) => ({
    id,
    type,
    from,
    to,
    properties: { start, ...(end ? { end } : {}) },
});
const EXTRA = Array.from({ length: 30 }, (_, i) => `N${String(i + 1).padStart(2, "0")}`);
const SERVER = {
    nodes: [
        node("P", "Company"),
        ...["S1", "S2", "S3", "S4"].map((id) => node(id, "Company")),
        ...["M1", "M2", "M3", "M4", "M5", "M6"].map((id) => node(id, "Person")),
        ...["X1", "X2", "X3"].map((id) => node(id, "Person")),
        ...EXTRA.map((id) => node(id, "Person")),
    ],
    relationships: [
        rel("o1", "OWNS", "P", "S1", "2010-01-01"),
        rel("o2", "OWNS", "P", "S2", "2012-06-01"),
        rel("o3", "OWNS", "P", "S3", "2018-03-01"),
        rel("o4", "OWNS", "P", "S4", "2022-09-01"),
        rel("e1", "EMPLOYS", "S1", "M1", "2015-01-01"),
        rel("e2", "EMPLOYS", "S1", "M2", "2016-01-01", "2021-01-01"),
        rel("e3", "EMPLOYS", "S2", "M3", "2017-01-01"),
        rel("e4", "EMPLOYS", "S3", "M4", "2019-01-01"),
        rel("e5", "EMPLOYS", "S4", "M5", "2023-01-01"),
        rel("e6", "EMPLOYS", "S4", "M6", "2023-02-01"),
        rel("t1", "RELATED_TO", "M1", "M2", "2014-01-01"),
        ...["X1", "X2", "X3"].map((x, i) => rel(`x${i + 1}`, "EMPLOYS", "S1", x, "2021-01-01")),
        ...EXTRA.map((x, i) => rel(`n${i + 1}`, "EMPLOYS", "S2", x, "2020-06-01")),
    ],
};
/** The family query's answer: P's subsidiaries, their members and the members' tie. */
const FAMILY = [
    ["P", "o1", "S1"],
    ["P", "o2", "S2"],
    ["P", "o3", "S3"],
    ["P", "o4", "S4"],
    ["P", "o1", "S1", "e1", "M1"],
    ["P", "o1", "S1", "e2", "M2"],
    ["P", "o2", "S2", "e3", "M3"],
    ["P", "o3", "S3", "e4", "M4"],
    ["P", "o4", "S4", "e5", "M5"],
    ["P", "o4", "S4", "e6", "M6"],
    ["M1", "t1", "M2"],
];

export default {
    id: "W1013",
    name: "Investigating One Customer, Household or Corporate Family",
    data: "Stand-in Neo4j server: corporate family of P (1 parent, 4 subsidiaries, 6 members; S2 has 30 more neighbors)",

    async prepare(p) {
        await serveNeo4j(p.page, { endpoint: ENDPOINT, graph: SERVER, queries: { [QUERY]: () => FAMILY } });
        await p.openSample("Zachary's karate club");
        await p.session(
            async (s, a) => {
                await s.data.import(
                    { source: "neo4j", config: { query: a.query, database: "neo4j" }, name: a.name },
                    { mode: "replace", endpoint: a.endpoint, limits: { maxNodes: 50, onLimit: "stop" } },
                );
                const hit = s.find("P").records.find((r) => r.kind === "node" && String(r.id) === "P");
                await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
                await s.data.expand(["S1"], { depth: 1, direction: "both", limit: 10 });
                await s.data.expand(["S2"], { depth: 1, direction: "both", limit: 10 });
                await s.visibility.addCondition({
                    effect: "keep",
                    name: "Ownership",
                    rule: { kind: "categories", attribute: "data.type", values: ["OWNS"] },
                });
            },
            { query: QUERY, endpoint: ENDPOINT, name: SOURCE },
        );
        await applyLayout(p, "hierarchical", { options: { start: "P" } });
        await p.session(async (s, date) => {
            await s.time.setField({ edges: { start: "data.start" } }, { asDates: true });
            await s.time.window({ from: "2000-01-01", to: date });
        }, EFFECTIVE);
    },

    async walk(u) {
        await u.step("1. See whether an expansion was cut by the cap", async () => {
            await place(u, "Data");
            await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
            await u.page.getByRole("listitem", { name: SOURCE, exact: true }).waitFor();
        });
    },

    checks: {
        "the source's line reads 'capped'": async (g) => {
            const text = await g.page.getByRole("list", { name: "Data sources" }).innerText();
            assert.match(text, /capped/);
        },
        "P, the subsidiaries, S1's neighbors and S2's first 10 neighbors are nodes": async (g) => {
            const ids = new Set(await g.session((s) => s.data.nodes({ scope: "graph" }).map((n) => String(n.id))));
            for (const id of ["P", "S1", "S2", "S3", "S4", "M1", "M2", "M3", "X1", "X2", "X3"])
                assert.ok(ids.has(id), id);
            // the server lists S2's neighbors by id (M3, N01 to N30, P), so a limit of 10 takes M3
            // and N01 to N09: 9 new members, and none of N10 to N30
            assert.deepEqual(
                EXTRA.filter((id) => ids.has(id)),
                EXTRA.slice(0, 9),
            );
        },
        "with 'Ownership' on, only OWNS edges show": async (g) => {
            const types = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => e.type));
            assert.equal(types.length, 4);
            assert.ok(
                types.every((t) => t === "OWNS"),
                JSON.stringify(types),
            );
        },
        "the tree puts the subsidiaries on one level next to P (the Tree draws each level as a column)": async (g) => {
            const y = await g.session((s) =>
                Object.fromEntries(["P", "S1", "S2", "S3", "S4"].map((id) => [id, s.positions.get(id).x])),
            );
            for (const id of ["S2", "S3", "S4"]) assert.ok(Math.abs(y[id] - y.S1) < 1e-6, JSON.stringify(y));
            assert.ok(Math.abs(y.P - y.S1) > 1e-3, JSON.stringify(y));
        },
        "at the effective date, the ownership edges in the window are those started by then": async (g) => {
            const counts = await g.session((s) => s.visibility.windowCounts());
            const want = SERVER.relationships.filter(
                (r) => r.type === "OWNS" && r.properties.start <= EFFECTIVE,
            ).length;
            assert.equal(counts.edges, want, JSON.stringify(counts));
        },
    },

    pending: [
        {
            step: 2,
            action: "Read how many neighbors are left on the server from the node's menu",
            reason: "app defect: the 'Expand...' menu row draws only command.label; the '(+N on the server)' count lives only in the command tooltip, which no menu row shows",
        },
        {
            step: 3,
            action: "Compare the as-of hierarchy with the current one",
            reason: "graph-diff (pending: element-only; shared step diff-two-graph-versions): graphty-element has a compare join the app never reaches",
        },
        {
            step: 4,
            action: "Add, change or delete a relationship",
            reason: "typed-graph-editing (partial): the app has no control for it; shared step ask-the-assistant is pending: assistant only",
        },
        {
            step: 5,
            action: "Try a hierarchy scenario (reparent, several parents, orphans) before saving",
            reason: "hierarchy-scenario-editing (missing): no scenario editing",
        },
    ],
    knownBugs: [{ check: "the source's line reads 'capped'", bug: 11500 }],
};
