#!/usr/bin/env node
/**
 * Builds the project fixtures of the brain-network and ecology workflows, each a node table and an
 * edge table loaded with their column roles (the shared step "load-tables-with-column-roles") and
 * saved as a version 1 .graphty.json beside this file:
 *
 * - brain-network.graphty.json: brain-regions.csv (12 regions, Key = id, X / Y / Z = x, y, z) and
 *   brain-edges.csv (34 edges, From = source, To = target, Weight = weight, undirected), unmatched
 *   ends left out, opened on Keep positions (the "fixed" layout);
 * - pollination-web.graphty.json: pollination-species.csv (9 species) and pollination-visits.csv
 *   (12 visits, From = plant, To = pollinator, Weight = visits, undirected);
 * - pollination-web-variants.graphty.json: the same with pollination-visits-variants.csv, whose 13th
 *   row names "a1" (A1 in lower case), loaded with unmatched ends added so "a1" becomes a node;
 * - foodweb.graphty.json: foodweb-species.csv (12 species) and foodweb-links.csv (20 rows, From =
 *   resource, To = consumer, directed), unmatched ends added (the 20th row names S99).
 *
 * The pollination build also writes pollination.style.json: the style document
 * (session.styles.toDocument()) after node color is bound to the species' group column. The binding
 * is taken off again before the project is saved.
 *
 *   node graphty/acceptance/workflows/fixtures/build-brain-ecology-projects.mjs [--dist <dir>]
 *   FIXTURES=foodweb.graphty.json node graphty/acceptance/workflows/fixtures/build-brain-ecology-projects.mjs
 *
 * FIXTURES (a comma list of output names) builds only those. Rebuild after a change to the project
 * format or a default: each test that opens one checks its counts first, so a stale one fails loudly.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { buildFixture, FIXTURES, holdSlots } from "../run.mjs";
import { loadTables } from "./build-table-projects.mjs";

const E = (source, target, more = {}) => ({ rowsAre: "edges", source, target, ...more });
const N = (more = {}) => ({ rowsAre: "nodes", key: "id", ...more });

/**
 * Binds node color to the species' group on the Everything node layer, writes the style document
 * to pollination.style.json, and takes the binding off again.
 * @param p the prepared-state helpers
 */
async function writePollinationStyle(p) {
    const document = await p.session(async (s) => {
        const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
        const before = { set: own.set ?? {}, encode: own.encode ?? {} };
        const proposal = s.styles.proposeEncoding({ column: { kind: "node", name: "group" }, channel: "node.color" });
        if (!proposal.ok) throw new Error(`no color binding for group: ${JSON.stringify(proposal)}`);
        const set = Object.fromEntries(Object.entries(before.set).filter(([channel]) => channel !== "node.color"));
        await s.styles.update(own.id, { set, encode: { ...before.encode, "node.color": proposal.binding } });
        const doc = s.styles.toDocument();
        await s.styles.update(own.id, before);
        return doc;
    });
    writeFileSync(join(FIXTURES, "pollination.style.json"), JSON.stringify(document, null, 4) + "\n");
}

const POLLINATION = {
    nodes: "pollination-species.csv",
    mapping: { nodes: N(), edges: E("plant", "pollinator", { weight: "visits" }) },
    directed: false,
};

export const PROJECTS = [
    {
        output: "brain-network.graphty.json",
        nodes: "brain-regions.csv",
        edges: "brain-edges.csv",
        mapping: { nodes: N({ label: "label" }), edges: E("source", "target", { weight: "weight" }) },
        directed: false,
        unmatched: "leave-out",
        roles: [
            ["node", "x", "x"],
            ["node", "y", "y"],
            ["node", "z", "z"],
        ],
        async after(p) {
            await p.session(async (s) => {
                await s.layout.set("fixed");
                await s.layout.settle();
            });
        },
    },
    {
        ...POLLINATION,
        output: "pollination-web.graphty.json",
        edges: "pollination-visits.csv",
        after: writePollinationStyle,
    },
    {
        ...POLLINATION,
        output: "pollination-web-variants.graphty.json",
        edges: "pollination-visits-variants.csv",
        unmatched: "add",
    },
    {
        output: "foodweb.graphty.json",
        nodes: "foodweb-species.csv",
        edges: "foodweb-links.csv",
        mapping: { nodes: N(), edges: E("resource", "consumer") },
        directed: true,
        unmatched: "add",
    },
];

const only = process.env.FIXTURES?.split(",").filter(Boolean);
const picked = PROJECTS.filter((spec) => !only || only.includes(spec.output));
if (
    process.argv[1].endsWith("build-brain-ecology-projects.mjs") &&
    !holdSlots(process.argv[1], process.argv.slice(2))
) {
    for (const spec of picked) {
        await buildFixture({
            output: spec.output,
            async build(p) {
                // the base open is the node table, which always opens drawn: a table of edges alone
                // may open on the Data page with its ends to pick (build-table-projects.mjs)
                await p.openFile(spec.nodes);
                await loadTables(p, spec);
                await spec.after?.(p);
            },
        });
    }
}
