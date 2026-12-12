#!/usr/bin/env node
/**
 * Builds the project fixtures of the text, qualitative coding, investigation, note vault, causal
 * and herbal-medicine workflow tests (flows/W403.mjs to flows/W432.mjs): each a node table and an
 * edge table loaded with their column roles (the shared step "load-tables-with-column-roles"), as
 * build-table-projects.mjs loads them, then saved with format 1 beside this file. The tables come
 * from make-research-network-files.mjs; run that first.
 *
 *   node graphty/acceptance/workflows/fixtures/build-research-network-projects.mjs [--dist <dir>]
 *   FIXTURES=sem.graphty.json node graphty/acceptance/workflows/fixtures/build-research-network-projects.mjs
 *
 * It also writes text-words.gml: the text-words project written by graphty-element's GML writer
 * (what Export > Data > Network files > GML saves).
 *
 * Differences from the test plans' fixture notes: the note vault project is note-vault.graphty.json
 * (notes-nodes.csv and notes-links.csv were other tests' files), and herb-base.graphty.json loads
 * herb-base-nodes.csv, the herb node table without its disease_gene column. The two herb projects
 * load their node table as one source and their edge table as a second, so that a newer copy of the
 * node table can replace it alone (W430 replaces it with herb-nodes-v2.csv).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { buildFixture, FIXTURES, holdSlots } from "../run.mjs";
import { loadTables } from "./build-table-projects.mjs";

const E = (source, target, more = {}) => ({ rowsAre: "edges", source, target, ...more });
const N = (key, more = {}) => ({ rowsAre: "nodes", key, ...more });

/**
 * What a bigger weight means, as the Fields control sets it ("strength" is Higher means Closer).
 * @param p the prepared-state helpers
 * @param meaning "strength" or "distance"
 * @returns when the setting is written
 */
const weightMeaning = (p, meaning) =>
    p.session(async (s, m) => {
        await s.config.set({ data: { knownFields: { edgeWeightMeaning: m } } });
    }, meaning);

export const PROJECTS = [
    {
        output: "text-words.graphty.json",
        nodes: "text-words-nodes.csv",
        edges: "text-words-edges.csv",
        mapping: { nodes: N("word"), edges: E("word_a", "word_b", { weight: "jaccard" }) },
        directed: false,
        unmatched: "leave-out",
        async after(p) {
            await weightMeaning(p, "strength");
            const gml = await p.element(async (e) => (await e.exportGraph("gml")).text());
            writeFileSync(join(FIXTURES, "text-words.gml"), gml.endsWith("\n") ? gml : `${gml}\n`);
        },
    },
    {
        output: "codes.graphty.json",
        nodes: "codes-nodes.csv",
        edges: "codes-edges.csv",
        mapping: { nodes: N("code"), edges: E("code_a", "code_b", { weight: "count" }) },
        directed: false,
        after: (p) => weightMeaning(p, "strength"),
    },
    {
        output: "investigation.graphty.json",
        nodes: "entities.csv",
        edges: "relations.csv",
        mapping: { nodes: N("id"), edges: E("from", "to", { time: "date" }) },
        directed: true,
        async after(p) {
            // one node per distinct phone, with an edge from each person who holds it (the join
            // screen's "link" join, as nodes); the join's own kinds are kept, since a `kind` given
            // here would name the phone nodes as well as the edges
            await p.session(
                async (s, text) => {
                    const draft = await s.data.prepare(
                        {
                            config: { file: new File([text], "entities.csv", { type: "text/csv" }) },
                            name: "entities.csv",
                        },
                        { onto: "graph" },
                    );
                    await draft.load({
                        join: {
                            keys: [{ file: "id", graph: "id" }],
                            shape: "link",
                            link: { columns: ["phone"], as: "nodes" },
                        },
                    });
                },
                readFileSync(join(FIXTURES, "entities.csv"), "utf8"),
            );
        },
    },
    {
        output: "note-vault.graphty.json",
        nodes: "note-vault-nodes.csv",
        edges: "note-vault-links.csv",
        mapping: { nodes: N("note"), edges: E("from", "to") },
        directed: true,
    },
    {
        output: "causal-arcs.graphty.json",
        nodes: "causal-tiers.csv",
        edges: "causal-arcs.csv",
        mapping: { nodes: N("node"), edges: E("from", "to", { weight: "strength" }) },
        directed: true,
        after: (p) => weightMeaning(p, "strength"),
    },
    {
        output: "sem.graphty.json",
        nodes: "sem-nodes.csv",
        edges: "sem-paths.csv",
        mapping: { nodes: N("node"), edges: E("from", "to") },
        directed: true,
    },
    {
        output: "lagged.graphty.json",
        nodes: "lagged-vars.csv",
        edges: "lagged-links.csv",
        mapping: { nodes: N("var"), edges: E("from", "to") },
        directed: true,
    },
    {
        output: "services.graphty.json",
        nodes: "services-nodes.csv",
        edges: "services-causes.csv",
        mapping: { nodes: N("service"), edges: E("cause", "effect") },
        directed: true,
    },
    {
        output: "herb.graphty.json",
        // the node table is its own source, so a newer copy of it can replace it alone
        separate: true,
        nodes: "herb-nodes.csv",
        edges: "herb-edges.csv",
        mapping: { nodes: N("id"), edges: E("source", "target") },
        directed: false,
    },
    {
        output: "herb-base.graphty.json",
        // the node table is its own source, so a newer copy of it can replace it alone
        separate: true,
        nodes: "herb-base-nodes.csv",
        edges: "herb-edges.csv",
        mapping: { nodes: N("id"), edges: E("source", "target") },
        directed: false,
    },
];

const only = process.env.FIXTURES?.split(",").filter(Boolean);
const picked = PROJECTS.filter((spec) => !only || only.includes(spec.output));
if (
    process.argv[1].endsWith("build-research-network-projects.mjs") &&
    !holdSlots(process.argv[1], process.argv.slice(2))
) {
    for (const spec of picked) {
        await buildFixture({
            output: spec.output,
            async build(p) {
                await p.openFile(spec.edges);
                await loadTables(p, spec);
                await spec.after?.(p);
            },
        });
    }
}
