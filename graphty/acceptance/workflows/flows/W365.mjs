/**
 * W365 Privilege Screen and Names Legend: counsel and a privilege-breaking press contact marked on
 * the mailbox's people graph. fixtures/attorneys.csv (role, affiliation, aliases for p05 and p12,
 * and p14, who is not in the graph) is joined onto the people, an "Attorneys" layer paints everyone
 * with a role and a "Privilege breakers" layer everyone at @press.example (p08, who also gets a
 * note). The walk shows the legend. Ranking communications by propagating from counsel is
 * graphty-element only (personalized PageRank has no seed set in Analyze).
 *
 * Data: fixtures/people-domains.csv (the studio's people.csv with an email column) and the studio's
 * messages.csv (p11 -> p13 left out: 12 people, 22 edges).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W365.
 */
import assert from "node:assert/strict";

import { layerMembers, legendNames, showLegend } from "../prepare-analysis.mjs";
import { oneNoteOn } from "../prepare-data.mjs";
import { conditionLayer, fileArg, loadWithRoles } from "../fixtures/process-map-state.mjs";

let join = null;

export default {
    id: "W365",
    name: "Privilege Screen and Names Legend",
    data: "fixtures/people-domains.csv (Key id) and the studio's messages.csv (From from, To to), directed, unmatched ends left out; fixtures/attorneys.csv joined on id",

    async prepare(p) {
        await p.openFile("messages.csv");
        await loadWithRoles(p, {
            nodes: "people-domains.csv",
            edges: "messages.csv",
            node: { key: "id", label: "name" },
            edge: { source: "from", target: "to" },
            directed: true,
            unmatched: "leave-out",
        });
        // join-columns-onto-nodes: p14 is not in the graph, a notInGraph warning ignored on the join
        join = await p.session(async (s, f) => {
            const draft = await s.data.prepare(
                { config: { file: new File([f.text], f.name) }, name: f.name },
                { onto: "graph" },
            );
            const choices = {
                keys: [{ file: "id", graph: "id" }],
                shape: "node-values",
                columns: ["role", "affiliation", "aliases"],
                unmatchedRows: "leave-out",
                ignore: ["notInGraph"],
            };
            const r = draft.joinReport(choices);
            await draft.load({ join: choices });
            return { matched: r.matched, notInGraph: r.notInGraph };
        }, fileArg("attorneys.csv"));
        await conditionLayer(p, "Attorneys", "node", "data.role != null && data.role != ''", {
            "node.color": "#1F77B4",
        });
        // "email ends with '@press.example'": a selector expression has no functions, so the
        // condition is the text leaf the condition editor's "ends with" writes
        await p.session((s) =>
            s.styles.add({
                name: "Privilege breakers",
                target: "node",
                selector: {
                    match: "rule",
                    where: { kind: "text", reads: "data.email", mode: "ends-with", text: "@press.example" },
                },
                set: { "node.color": "#D62728" },
            }),
        );
        // add-a-note
        await p.session((s) =>
            s.notes.add({ text: "Press contact: breaks privilege", tags: ["breaker"], targets: [{ node: "p08" }] }),
        );
    },

    async walk(u) {
        await u.step("7. Show the names legend", () => showLegend(u));
    },

    checks: {
        "the join matched p05 and p12 and left out p14": async () =>
            assert.deepEqual(join, { matched: 2, notInGraph: 1 }),
        "p05 and p12 carry their role and affiliation": async (g) => {
            const r = await g.session((s) =>
                ["p05", "p12"].map((id) => [s.data.node(id).role, s.data.node(id).affiliation]),
            );
            assert.deepEqual(r, [
                ["in-house counsel", "Finance Legal"],
                ["outside counsel", "Nilsen LLP"],
            ]);
        },
        "the Attorneys layer paints p05 and p12": async (g) =>
            assert.deepEqual(await layerMembers(g, "Attorneys"), ["p05", "p12"]),
        "the Privilege breakers layer paints p08 alone": async (g) =>
            assert.deepEqual(await layerMembers(g, "Privilege breakers"), ["p08"]),
        "p08 carries the breaker note": async (g) =>
            oneNoteOn(g, "p08", ["breaker"], "Press contact: breaks privilege"),
        "the legend names Attorneys and Privilege breakers": async (g) => {
            // the element's legend blocks name their layer by id; the key card writes the names
            const r = await g.session((s) => {
                const ids = new Set(s.styles.legend().map((b) => b.layerId));
                return s.styles
                    .list()
                    .filter((l) => ids.has(l.id))
                    .map((l) => l.name);
            });
            assert.ok(r.includes("Attorneys") && r.includes("Privilege breakers"), JSON.stringify(r));
            await legendNames(g, ["Attorneys", "Privilege breakers"]);
        },
    },

    pending: [
        {
            step: 6,
            action: "Rank likely privileged communications by propagating from counsel",
            reason: "seeded-score-propagation element-only: personalized PageRank is programmatic only in graphty-element; Analyze offers no seed set",
        },
    ],
    knownBugs: [],
};
