#!/usr/bin/env node
/**
 * Builds the project fixtures that are a node table and an edge table loaded with their column
 * roles (the shared step "load-tables-with-column-roles"), each saved as a .graphty.json beside
 * this file. Each is made as a reader would make it: "Open a file" with the node table (or the only
 * table, or a built-in sample), then the tables read again through graphty-element with the roles set (draft.load with a
 * mapping, mode "replace"), then any extra state the workflow's plan names, then a version 1 save.
 *
 *   node graphty/acceptance/workflows/fixtures/build-table-projects.mjs [--dist <dir>]
 *   FIXTURES=w91-newsroom.graphty.json node graphty/acceptance/workflows/fixtures/build-table-projects.mjs
 *
 * FIXTURES (a comma list of output names) builds only those. Rebuild after a change to the project
 * format or a default: each test that opens one checks its counts first, so a stale one fails loudly.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { buildFixture, FIXTURES, holdSlots } from "../run.mjs";

/**
 * One project: its tables, their roles and what is added after the load.
 * - output: the file written under fixtures/
 * - nodes / edges: CSV files under fixtures/ (either may be absent)
 * - mapping: per table ("nodes", "edges"), graphty-element's TableMapping roles; a lone table's
 *   mapping is given as is
 * - directed, unmatched: the load's choices
 * - separate: the edge table loads as a second source onto the nodes
 * - fold: the edge table joins onto the nodes one edge per pair, each column reduced as named; the
 *   column given ["sum", "count"] keeps its name for the pair's sum and writes its row count as
 *   "count" (counting a key column instead overwrites the edge's end with the count: bug
 *   issue #11093)
 * - roles: [kind, column, role] set after the load with session.data.setRole (latitude, longitude)
 * - sampleFirst: the base open is a built-in sample rather than the edge table
 * - after(p): more prepared state saved into the project
 */
/**
 * An edge table's roles.
 * @param source the From column
 * @param target the To column
 * @param more further roles (kind, weight, time)
 * @returns the TableMapping
 */
const E = (source, target, more = {}) => ({ rowsAre: "edges", source, target, ...more });
/**
 * A node table's roles, keyed on its id column.
 * @param more further roles (label, kind)
 * @returns the TableMapping
 */
const N = (more = {}) => ({ rowsAre: "nodes", key: "id", ...more });

export const PROJECTS = [
    {
        output: "w91-newsroom.graphty.json",
        nodes: "newsroom-people.csv",
        edges: "newsroom-ties.csv",
        mapping: {
            nodes: N({ label: "label", kind: "type" }),
            edges: E("source", "target", { kind: "type", weight: "weight" }),
        },
        directed: false,
        // the edge p8-x9 names x9, which the people sheet lacks: the load adds x9 and graphty-element
        // raises it as an "unknown-end" issue, which the workflow settles in its own prepared state
    },
    {
        output: "w92-fact-check.graphty.json",
        nodes: "w92-people.csv",
        edges: "w92-ties.csv",
        mapping: { nodes: N({ label: "label" }), edges: E("source", "target", { kind: "relation" }) },
        directed: false,
        async after(p) {
            await p.session((s) => {
                s.notes.add({ text: "Working copy: do not publish", targets: [{ graph: true }] });
                s.notes.add({ text: "Right of reply sent 2026-03-12", targets: [{ node: "m1" }] });
            });
        },
    },
    { output: "w93-accounts.graphty.json", nodes: "w93-accounts.csv", mapping: { nodes: N() }, directed: false },
    {
        output: "w94-forwards.graphty.json",
        nodes: "w94-channels.csv",
        edges: "w94-forwards.csv",
        mapping: {
            nodes: N(),
            edges: E("Source", "Target", { kind: "Type", weight: "Weight", time: "Timestamp" }),
        },
        directed: true,
    },
    {
        output: "w95-transfers.graphty.json",
        edges: "w95-transfers.csv",
        mapping: { edges: E("from", "to") },
        directed: true,
        fold: { amount: ["sum", "count"], token: "first", time: "min" },
    },
    {
        output: "w96-command.graphty.json",
        nodes: "w96-units.csv",
        edges: "w96-relations.csv",
        mapping: { nodes: N({ label: "name" }), edges: E("parent", "child", { kind: "class", time: "start" }) },
        directed: true,
        separate: true,
        unmatched: "leave-out",
    },
    {
        output: "w97-calls.graphty.json",
        edges: "cdr-carrier-a.csv",
        mapping: { edges: E("calling", "called") },
        directed: true,
        fold: { duration: ["sum", "count"], date: "min", time: "min" },
    },
    {
        output: "w99-events.graphty.json",
        edges: "w99-events.csv",
        mapping: { edges: E("entity", "other", { time: "time" }) },
        directed: true,
    },
    {
        output: "w100-locations.graphty.json",
        nodes: "w100-cells.csv",
        edges: "w100-events.csv",
        mapping: { nodes: N(), edges: E("phone", "cell", { time: "time" }) },
        directed: true,
        roles: [
            ["node", "lat", "latitude"],
            ["node", "lon", "longitude"],
        ],
    },
    {
        output: "w101-reads.graphty.json",
        nodes: "w101-cameras.csv",
        edges: "w101-reads.csv",
        mapping: { nodes: N(), edges: E("plate", "camera", { time: "time" }) },
        directed: false,
        roles: [
            ["node", "lat", "latitude"],
            ["node", "lon", "longitude"],
        ],
    },
    {
        output: "w102-device1.graphty.json",
        nodes: "w102-people.csv",
        edges: "w102-device1.csv",
        mapping: { nodes: N(), edges: E("from", "to", { time: "time" }) },
        directed: true,
        separate: true,
    },
    {
        output: "w103-court-chart.graphty.json",
        nodes: "w103-entities.csv",
        edges: "w103-links.csv",
        mapping: { nodes: N({ label: "label" }), edges: E("source", "target") },
        directed: false,
        separate: true,
    },
    {
        output: "w104-intel.graphty.json",
        edges: "w104-links.csv",
        mapping: { edges: E("a", "b", { kind: "relation" }) },
        directed: false,
    },
    {
        output: "w106-membership.graphty.json",
        nodes: "w106-entities.csv",
        edges: "w106-membership.csv",
        mapping: { nodes: N({ kind: "type" }), edges: E("person", "activity", { time: "time" }) },
        directed: false,
    },
    {
        output: "w107-links.graphty.json",
        edges: "w107-links.csv",
        mapping: { edges: E("account", "identifier", { kind: "kind" }) },
        directed: false,
        sampleFirst: true,
    },
    {
        output: "ad-graph.graphty.json",
        nodes: "ad-objects.csv",
        edges: "ad-edges.csv",
        mapping: { nodes: N({ kind: "type" }), edges: E("source", "target", { kind: "kind", time: "time" }) },
        directed: true,
    },
    {
        output: "w110-indicators.graphty.json",
        nodes: "w110-types.csv",
        edges: "w110-indicators.csv",
        mapping: { nodes: N({ kind: "type" }), edges: E("from", "to", { kind: "relation", time: "first_seen" }) },
        directed: true,
    },
    {
        output: "w111-tree.graphty.json",
        nodes: "w111-processes.csv",
        edges: "w111-tree.csv",
        mapping: { nodes: N({ label: "name" }), edges: E("parent", "child", { time: "time" }) },
        directed: true,
    },
    {
        output: "w112-logons.graphty.json",
        nodes: "w112-hosts.csv",
        edges: "w112-logons.csv",
        mapping: { nodes: N(), edges: E("source_host", "target_host", { kind: "logon_type", time: "time" }) },
        directed: true,
    },
    {
        output: "w113-conn.graphty.json",
        nodes: "w113-hosts.csv",
        edges: "w113-conn.csv",
        mapping: { nodes: N(), edges: E("src", "dst") },
        directed: true,
        fold: { bytes: ["sum", "count"], proto: "first", port: "first", time: "min" },
    },
    {
        output: "w114-cloud.graphty.json",
        nodes: "w114-nodes.csv",
        edges: "w114-edges.csv",
        mapping: { nodes: N({ kind: "type" }), edges: E("source", "target", { kind: "kind", time: "time" }) },
        directed: true,
    },
    {
        output: "w116-flow.graphty.json",
        nodes: "w116-actions.csv",
        edges: "w116-links.csv",
        mapping: { nodes: N({ label: "name", kind: "kind" }), edges: E("source", "target") },
        directed: true,
    },
    {
        output: "w117-dfd.graphty.json",
        nodes: "w117-elements.csv",
        edges: "w117-flows.csv",
        mapping: { nodes: N({ label: "name", kind: "type" }), edges: E("source", "target") },
        directed: true,
    },
    {
        output: "w118-aml.graphty.json",
        nodes: "w118-accounts.csv",
        edges: "w118-transactions.csv",
        mapping: { nodes: N({ label: "name" }), edges: E("from", "to") },
        directed: true,
        fold: { amount: ["sum", "count"], channel: "first", time: "min" },
    },
    {
        output: "w119-identifiers.graphty.json",
        nodes: "w119-users.csv",
        edges: "w119-identifiers.csv",
        mapping: { nodes: N(), edges: E("user", "identifier", { kind: "kind" }) },
        directed: false,
    },
    {
        output: "w120-money.graphty.json",
        nodes: "w120-accounts.csv",
        edges: "w120-transfers.csv",
        mapping: { nodes: N(), edges: E("from", "to") },
        directed: true,
        fold: { amount: ["sum", "count"], currency: "first", time: "min" },
    },
];

/**
 * Load one project's tables with their roles, replacing what the base open drew. Both tables load
 * as one source, as the app loads a node file and an edge file dropped together; with `separate`
 * the edge table is a second source (the Sources list shows two entries); with `fold` the edge
 * table is joined onto the nodes one edge per pair, its rows reduced as `fold` names (the join
 * screen's "edges per pair").
 * @param p the prepared-state helpers
 * @param spec the project (see PROJECTS)
 */
export async function loadTables(p, spec) {
    const text = (name) => (name ? readFileSync(join(FIXTURES, name), "utf8") : null);
    await p.session(
        async (s, { spec, nodes, edges }) => {
            const file = (body, name) => new File([body], name, { type: "text/csv" });
            const choices = {
                directed: spec.directed,
                ...(spec.unmatched ? { unmatched: spec.unmatched } : {}),
            };
            const replace = async (config, name, mapping) => {
                const draft = await s.data.prepare({ config, name }, { guess: "values" });
                await draft.load({ ...choices, mapping, mode: "replace" });
            };
            if (nodes !== null && edges !== null && !spec.separate && !spec.fold) {
                const config = { nodeFile: file(nodes, spec.nodes), edgeFile: file(edges, spec.edges) };
                await replace(config, `${spec.nodes} + ${spec.edges}`, { tables: spec.mapping });
            } else if (nodes !== null) {
                await replace({ file: file(nodes, spec.nodes) }, spec.nodes, spec.mapping.nodes);
            } else if (spec.fold) {
                await s.data.clear();
            } else {
                await replace({ file: file(edges, spec.edges) }, spec.edges, spec.mapping.edges);
            }
            if (edges !== null && spec.fold) {
                const { source, target } = spec.mapping.edges;
                const draft = await s.data.prepare(
                    { config: { file: file(edges, spec.edges) }, name: spec.edges },
                    { onto: "graph" },
                );
                await draft.load({
                    join: {
                        shape: "edges",
                        keys: [
                            { file: source, graph: "id" },
                            { file: target, graph: "id" },
                        ],
                        aggregate: spec.fold,
                        // the column summed and counted keeps its name for the sum; the count is "count"
                        names: Object.fromEntries(
                            Object.entries(spec.fold)
                                .filter(([, rule]) => Array.isArray(rule))
                                .flatMap(([column]) => [
                                    [`${column} (sum)`, column],
                                    [`${column} (count)`, "count"],
                                ]),
                        ),
                    },
                });
                await s.config.set({ data: { directed: spec.directed } });
            } else if (edges !== null && nodes !== null && spec.separate) {
                await s.data.import(
                    { config: { file: file(edges, spec.edges) }, name: spec.edges },
                    { ...choices, mapping: spec.mapping.edges, mode: "merge" },
                );
            }
            for (const [kind, column, role] of spec.roles ?? []) await s.data.setRole({ kind, name: column }, role);
        },
        { spec: { ...spec, after: undefined }, nodes: text(spec.nodes), edges: text(spec.edges) },
    );
}

const only = process.env.FIXTURES?.split(",").filter(Boolean);
const picked = PROJECTS.filter((spec) => !only || only.includes(spec.output));
if (process.argv[1].endsWith("build-table-projects.mjs") && !holdSlots(process.argv[1], process.argv.slice(2))) {
    for (const spec of picked) {
        await buildFixture({
            output: spec.output,
            async build(p) {
                // the base open: the node table, which always opens drawn; a table of edges alone may
                // open on the Data page to have its ends picked (graphty/src/workspace/start/open.ts),
                // so a project with no node table starts from a built-in sample, replaced below
                if (spec.nodes) await p.openFile(spec.nodes);
                else if (spec.fold || spec.sampleFirst) await p.openSample("Florentine families");
                else await p.openFile(spec.edges);
                await loadTables(p, spec);
                await spec.after?.(p);
            },
        });
    }
}
