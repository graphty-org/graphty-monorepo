#!/usr/bin/env node
/**
 * Builds the project fixtures of the case-law, court citation, tissue, public tender, DNA match,
 * autocluster, asset tree, evidence network, kinase, git history, metabolite and partial
 * correlation workflow tests (flows/W2037.mjs to flows/W3103.mjs): each a node table and an edge
 * table loaded with their column roles (the shared step "load-tables-with-column-roles"), as
 * build-table-projects.mjs loads them, then the joins and projections the test plans bake in, then
 * saved with format 1 beside this file. The tables come from make-law-genealogy-evidence-files.mjs;
 * run that first.
 *
 *   node graphty/acceptance/workflows/fixtures/build-law-genealogy-evidence-projects.mjs [--dist <dir>]
 *   FIXTURES=tenders.graphty.json node graphty/acceptance/workflows/fixtures/build-law-genealogy-evidence-projects.mjs
 *
 * The DNA match project is dna-surname-matches.graphty.json (the plans' dna-matches.graphty.json,
 * after the table it reads). "Projection" below is the join screen's "Edge between items sharing
 * <value>": a link join whose edges carry the shared count (graphty-element's JoinLink, as: "edges").
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { buildFixture, FIXTURES, holdSlots } from "../run.mjs";
import { loadTables } from "./build-table-projects.mjs";

const E = (source, target, more = {}) => ({ rowsAre: "edges", source, target, ...more });
const N = (key = "id", more = {}) => ({ rowsAre: "nodes", key, ...more });
const text = (name) => readFileSync(join(FIXTURES, name), "utf8");

/**
 * A table read onto the open graph with one join (the join screen's Join), as one load.
 * @param p the prepared-state helpers
 * @param name the table's file under fixtures/
 * @param joinChoices graphty-element's JoinChoices
 * @returns when it is loaded
 */
const joinTable = (p, name, joinChoices) =>
    p.session(
        async (s, o) => {
            const draft = await s.data.prepare(
                { config: { file: new File([o.text], o.name, { type: "text/csv" }) }, name: o.name },
                { onto: "graph", guess: "values" },
            );
            await draft.load({ join: o.join });
        },
        { name, text: text(name), join: joinChoices },
    );

/**
 * Columns of a table joined onto the nodes whose id equals its key column.
 * @param p the prepared-state helpers
 * @param name the table
 * @param key its key column
 * @param columns the columns joined
 * @returns when it is loaded
 */
const joinColumns = (p, name, key, columns) =>
    joinTable(p, name, { keys: [{ file: key, graph: "id" }], shape: "node-values", columns });

/**
 * The nodes linked by the values they share in a membership table (project-shared-value-edges).
 * @param p the prepared-state helpers
 * @param name the membership table
 * @param item its column naming the node
 * @param sharing its column whose shared values link nodes
 * @param [names] new names for the made columns ({ shared: "studies" })
 * @returns when it is loaded
 */
const projection = (p, name, item, sharing, names) =>
    joinTable(p, name, {
        keys: [{ file: item, graph: "id" }],
        shape: "link",
        link: { columns: [sharing], as: "edges", minShared: 1 },
        ...(names ? { names } : {}),
    });

/**
 * A second file added beside the graph as a source of its own (add-a-second-source).
 * @param p the prepared-state helpers
 * @param name the file
 * @param mapping its TableMapping
 * @param [choices] more load choices
 * @returns when it is loaded
 */
const addSource = (p, name, mapping, choices = {}) =>
    p.session(
        async (s, o) => {
            await s.data.import(
                { config: { file: new File([o.text], o.name, { type: "text/csv" }) }, name: o.name },
                { ...o.choices, mapping: o.mapping, mode: "merge" },
            );
        },
        { name, text: text(name), mapping, choices },
    );

export const PROJECTS = [
    {
        output: "case-law.graphty.json",
        nodes: "case-law-decisions.csv",
        edges: "case-law-citations.csv",
        mapping: { nodes: N(), edges: E("citing", "cited", { weight: "count" }) },
        directed: true,
        after: (p) => joinColumns(p, "case-law-topics.csv", "id", ["topic_1", "topic_2", "topic_3"]),
    },
    {
        output: "court-map.graphty.json",
        nodes: "court-decisions.csv",
        edges: "court-citations.csv",
        mapping: { nodes: N(), edges: E("from", "to") },
        directed: true,
    },
    { output: "tissue-cells.graphty.json", nodes: "tissue-cells.csv", mapping: { nodes: N() }, directed: false },
    {
        output: "tenders.graphty.json",
        nodes: "tender-firms.csv",
        mapping: { nodes: N() },
        directed: false,
        async after(p) {
            await projection(p, "tender-bids.csv", "bidder", "tender");
            await addSource(p, "tender-ownership.csv", E("firm", "owner"));
        },
    },
    {
        output: "dna-surname-matches.graphty.json",
        nodes: "dna-surname-matches.csv",
        edges: "dna-surname-icw.csv",
        mapping: { nodes: N(), edges: E("matchid", "icwid") },
        directed: false,
        unmatched: "leave-out",
        separate: true,
    },
    {
        output: "dna-endogamy.graphty.json",
        nodes: "dna-endogamy-matches.csv",
        edges: "dna-endogamy-icw.csv",
        mapping: { nodes: N(), edges: E("matchid", "icwid") },
        directed: false,
    },
    {
        output: "autocluster.graphty.json",
        nodes: "autocluster-members.csv",
        edges: "autocluster-pairs.csv",
        mapping: { nodes: N(), edges: E("source", "target", { weight: "weight" }) },
        directed: false,
        unmatched: "leave-out",
    },
    {
        output: "asset-trees.graphty.json",
        edges: "asset-tree-edges.csv",
        mapping: { edges: E("from", "to", { weight: "distance" }) },
        directed: false,
        after: (p) => joinColumns(p, "asset-sectors.csv", "asset", ["sector", "industry"]),
    },
    {
        output: "nma-arms.graphty.json",
        nodes: "nma-treatments.csv",
        mapping: { nodes: N() },
        directed: false,
        after: (p) => projection(p, "nma-arms.csv", "treatment", "study", { shared: "studies" }),
    },
    {
        output: "nma-rob.graphty.json",
        edges: "nma-comparisons.csv",
        mapping: { edges: E("from", "to") },
        directed: false,
        // each comparison's grade is the highest risk of its two studies (Max over grade_rank)
        after: (p) =>
            joinTable(p, "nma-rob.csv", {
                shape: "edge-values",
                keys: [
                    { file: "from", graph: "source" },
                    { file: "to", graph: "target" },
                ],
                columns: ["grade_rank"],
                aggregate: { grade_rank: "max" },
                names: { "grade_rank (max)": "grade_rank" },
            }),
    },
    {
        output: "nma-outcome-a.graphty.json",
        nodes: "nma-positions.csv",
        edges: "nma-outcome-a.csv",
        mapping: { nodes: N(), edges: E("from", "to") },
        directed: false,
        roles: [
            ["node", "x", "x"],
            ["node", "y", "y"],
        ],
    },
    {
        output: "nma-trials.graphty.json",
        edges: "nma-trials.csv",
        mapping: { edges: E("from", "to") },
        directed: false,
    },
    {
        output: "kinase.graphty.json",
        // the base open reads the sites table (a node table opens as git-files.csv does): opening the
        // two-column kinase,site links file never showed a graph with nodes, so the builder waited
        // on it until its hang guard; loadTables replaces whatever the open read
        open: "ks-sites.csv",
        nodes: "ks-sites.csv",
        edges: "ks-links.csv",
        mapping: { nodes: N("site", { kind: "kind" }), edges: E("kinase", "site") },
        directed: true,
        unmatched: "add",
        after: (p) => joinColumns(p, "ks-scores.csv", "kinase", ["z", "fdr", "kind"]),
    },
    {
        output: "git-knowledge.graphty.json",
        nodes: "git-developers.csv",
        edges: "git-changes.csv",
        mapping: { nodes: N(), edges: E("developer", "file", { weight: "changes" }) },
        directed: false,
        unmatched: "add",
    },
    {
        output: "git-coupling.graphty.json",
        nodes: "git-files.csv",
        mapping: { nodes: N("file") },
        directed: false,
        after: (p) => projection(p, "git-commits.csv", "file", "commit"),
    },
    {
        output: "git-collab.graphty.json",
        nodes: "git-developers.csv",
        mapping: { nodes: N() },
        directed: false,
        async after(p) {
            // the old identities d7 and d8 are nodes of their own until the workflow merges them
            await addSource(p, "git-aliases.csv", N("alias"));
            await projection(p, "git-changes.csv", "developer", "file");
        },
    },
    {
        output: "metabolites.graphty.json",
        nodes: "metab-nodes.csv",
        edges: "metab-edges.csv",
        mapping: { nodes: N("id", { kind: "kind" }), edges: E("from", "to") },
        directed: false,
    },
    {
        output: "dspc.graphty.json",
        nodes: "dspc-nodes.csv",
        edges: "dspc-edges.csv",
        mapping: { nodes: N(), edges: E("from", "to") },
        directed: false,
    },
];

const only = process.env.FIXTURES?.split(",").filter(Boolean);
const picked = PROJECTS.filter((spec) => !only || only.includes(spec.output));
if (!holdSlots(process.argv[1], process.argv.slice(2))) {
    for (const spec of picked) {
        await buildFixture({
            output: spec.output,
            async build(p) {
                await p.openFile(spec.open ?? spec.edges ?? spec.nodes);
                await loadTables(p, spec);
                await spec.after?.(p);
            },
        });
    }
}
