/**
 * W110 Threat Intelligence Pivoting from One Indicator: an analyst loads a feed of indicators,
 * enriches the suspect domain from an enrichment server, pivots one hop further from an address,
 * drops the content-delivery hub that links everything, merges the domain's case variant and keeps
 * the indicators believed to be one campaign. The feed is a project fixture
 * (fixtures/build-table-projects.mjs); the enrichment server is the stand-in Neo4j server
 * (fixtures/mock-neo4j.mjs, page.route in the prepare); the rest is prepared through graphty-element.
 * STIX or MISP import is pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W110.
 * Corrections to the plan, from the source:
 *  - the stand-in server answers the Neo4j Query API (the one graphty-element's neo4j source
 *    speaks), at http://enrich.test;
 *  - the hub card excludes cdn.test by its degree; an exclude condition hides the nodes it matches
 *    and the edges that touch them, not their neighbors, so the 30 addresses stay as nodes with no
 *    shown edge (graphty-element/docs/guide/filter-conditions.md, "How conditions combine").
 */
import assert from "node:assert/strict";

import { pathsFrom, serveNeo4j } from "../fixtures/mock-neo4j.mjs";

const ENDPOINT = "http://enrich.test";
const QUERY = "MATCH p = (d {name: 'evil.test'})-[*1..2]-() RETURN p";
const BELIEVED = ["evil.test", "203.0.113.5", "hash-a1"];

/** The enrichment server's graph: evil.test's relations, and 203.0.113.9's contact hash-b2. */
const SERVER = {
    nodes: [
        { id: "evil.test", labels: ["Domain"], properties: { name: "evil.test", type: "domain" } },
        { id: "203.0.113.5", labels: ["IP"], properties: { name: "203.0.113.5", type: "ip" } },
        { id: "hash-a1", labels: ["File"], properties: { name: "hash-a1", type: "file" } },
        { id: "203.0.113.9", labels: ["IP"], properties: { name: "203.0.113.9", type: "ip" } },
        { id: "hash-b2", labels: ["File"], properties: { name: "hash-b2", type: "file" } },
    ],
    relationships: [
        { id: "r1", type: "resolves_to", from: "evil.test", to: "203.0.113.5", properties: {} },
        { id: "r2", type: "serves", from: "evil.test", to: "hash-a1", properties: {} },
        { id: "r3", type: "contacts", from: "hash-a1", to: "203.0.113.9", properties: {} },
        { id: "r4", type: "contacted_by", from: "203.0.113.9", to: "hash-b2", properties: {} },
    ],
};

export default {
    id: "W110",
    name: "Threat Intelligence Pivoting from One Indicator",
    data: "fixtures/w110-indicators.graphty.json (w110-indicators.csv and w110-types.csv), and a stand-in enrichment server",

    async prepare(p) {
        await p.openProject("w110-indicators.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [37, 35],
            "the fixture is 6 typed indicators, the case variant Evil.test and 30 addresses, with 35 relations",
        );
        await serveNeo4j(p.page, {
            endpoint: ENDPOINT,
            graph: SERVER,
            queries: { [QUERY]: (graph) => pathsFrom(graph, "evil.test", 2) },
        });
        await p.session(
            async (s, { endpoint, query, believed }) => {
                await s.data.import(
                    { source: "neo4j", config: { query, database: "neo4j" }, name: "Enrichment" },
                    { mode: "merge", endpoint },
                );
                const hit = s.find("evil.test").records.find((r) => r.kind === "node" && r.id === "evil.test");
                await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
                await s.selection.apply({ nodes: ["evil.test"] }, "replace", { cause: "user" });
                await s.data.expand(["203.0.113.9"], { depth: 1, direction: "out" });
                await s.selection.apply({ neighborsOf: ["evil.test"], depth: 2 }, "replace", { cause: "user" });
                await s.visibility.addCondition({
                    effect: "exclude",
                    rule: { kind: "degree", min: 11 },
                    name: "No high-fanout hubs",
                });
                await s.data.mergeNodes(["evil.test", "Evil.test"], { into: "evil.test" });
                await s.sets.createFrom({ nodes: believed }, { name: "Believed" });
                s.notes.add({ text: "Seen in phishing wave 3", targets: [{ node: "evil.test" }] });
                await s.layout.set("force", { options: { seed: 1 } });
                await s.layout.settle();
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const proposal = s.styles.proposeEncoding({
                    column: { kind: "node", name: "type" },
                    channel: "node.color",
                });
                if (!proposal.ok) throw new Error(`no node.color binding: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
                await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
            },
            { endpoint: ENDPOINT, query: QUERY, believed: BELIEVED },
        );
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "cdn.test is hidden and none of its 31 relations is shown": async (g) => {
            const facts = await g.session((s) => ({
                hub: s.visibility.isVisible("cdn.test"),
                shown: s.data.edges({ scope: "visible" }).filter((e) => String(e.source) === "cdn.test").length,
            }));
            assert.deepEqual(facts, { hub: false, shown: 0 });
        },
        "Evil.test is merged away and its relation is on evil.test": async (g) => {
            const facts = await g.session((s) => ({
                variant: s.data.node("Evil.test") !== undefined,
                seen: s.data
                    .edges()
                    .filter((e) => String(e.source) === "evil.test" && String(e.target) === "203.0.113.5")
                    .map((e) => String(e.first_seen ?? "").slice(0, 10))
                    .filter(Boolean)
                    .sort(),
            }));
            assert.equal(facts.variant, false);
            assert.deepEqual(facts.seen, ["2026-10-01", "2026-10-03"], "evil.test holds both feeds' resolutions");
        },
        "the expansion added hash-b2, linked to 203.0.113.9": async (g) => {
            const linked = await g.session((s) =>
                s.data.edges().some((e) => String(e.source) === "203.0.113.9" && String(e.target) === "hash-b2"),
            );
            assert.ok(linked);
        },
        "the set 'Believed' holds its three indicators": async (g) => {
            const members = await g.session(async (s) => {
                const set = s.sets.list().find((x) => x.name === "Believed");
                return [...(await s.scope.resolve({ set: set.id })).nodes].map(String).sort();
            });
            assert.deepEqual(members, [...BELIEVED].sort());
        },
        "the note is on evil.test": async (g) => {
            const note = await g.session((s) => s.notes.list().find((n) => n.text === "Seen in phishing wave 3"));
            assert.deepEqual(note?.targets, [{ node: "evil.test" }]);
        },
        "domains, addresses and files get three colors": async (g) => {
            const c = await g.session((s) =>
                ["evil.test", "203.0.113.5", "hash-a1"].map((id) =>
                    JSON.stringify(s.styles.explain({ node: id }).merged["node.color"]),
                ),
            );
            assert.equal(new Set(c).size, 3, JSON.stringify(c));
        },
    },

    pending: [
        {
            step: 1,
            action: "Import a STIX or MISP bundle",
            reason: "missing capability security-format-import: no app or package feature: STIX / MISP reader",
        },
    ],
    knownBugs: [],
};
