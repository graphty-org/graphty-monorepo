/**
 * W333 org-roam Follow Mode and R igraph Analysis: a note vault's link graph, kept current and
 * analyzed. Prepared: the notes table opened (its id as the Key); the links added as a source read
 * from a web address, then reloaded after the vault changed (the second file adds the note n301,
 * linked from n001); in-degree (backlinks) and Louvain run; a seeded force layout; node size by
 * in-degree; the Everything layer's label taken away; and the canvas filtered to n001's 2-hop
 * neighborhood. Every step of the workflow itself needs something the app lacks: reading the
 * org-roam database, following the note open in an editor (the host's active node), handing a
 * double-clicked node back to the editor, and an interactive HTML export.
 *
 * The web address is served by the test (page.route at https://vault.example/vault-links.csv),
 * first with fixtures/vault-links.csv and then, for the reload, fixtures/vault-links-v2.csv. The
 * reload is session.data.reloadSource, what Data place > Sources > Refresh calls for a web-address
 * source (graphty/src/workspace/data-place/commands.ts).
 *
 * Data: fixtures/vault-notes.csv (n001..n300; every 25th note has no links), fixtures/vault-links.csv
 * (900 directed links) and fixtures/vault-links-v2.csv (the same plus n001 -> n301).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W333.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { runFor } from "../prepare-analysis.mjs";
import { bindStyle, fixturePath } from "../prepare-data.mjs";
import { loadWithRoles, looks, neverFalls, rowsOf } from "../fixtures/process-map-state.mjs";

const URL = "https://vault.example/vault-links.csv";
const LINKS_V2 = rowsOf("vault-links-v2.csv");
/** In-degree of every note over the second links file, as igraph's degree(mode = "in") counts it. */
const IN_DEGREE = {};
for (const { to } of LINKS_V2) IN_DEGREE[to] = (IN_DEGREE[to] ?? 0) + 1;
const counts = {};

export default {
    id: "W333",
    name: "org-roam Follow Mode and R igraph Analysis",
    data: "fixtures/vault-notes.csv (300 notes, Key id) and the links from a web address (fixtures/vault-links.csv, then fixtures/vault-links-v2.csv), directed",

    async prepare(p) {
        let served = "vault-links.csv";
        await p.page.route(URL, (route) =>
            route.fulfill({ status: 200, contentType: "text/csv", body: readFileSync(fixturePath(served), "utf8") }),
        );
        await p.openFile("vault-notes.csv");
        await loadWithRoles(p, { nodes: "vault-notes.csv", node: { key: "id", label: "title" }, directed: true });
        const choices = {
            mode: "merge",
            mapping: { rowsAre: "edges", source: "from", target: "to" },
            unmatched: "add",
        };
        // refresh-a-network-source: the links as a web-address source, then reloaded
        const key = await p.session(
            async (s, o) => {
                await s.data.import({ type: "csv", config: { url: o.url }, name: "vault-links.csv" }, o.choices);
                return s.data.sources().find((x) => x.name === "vault-links.csv").key;
            },
            { url: URL, choices },
        );
        counts.before = await p.session((s) => s.data.edges().length);
        served = "vault-links-v2.csv";
        await p.session((s, o) => s.data.reloadSource(o.key, o.choices), { key, choices });
        counts.after = await p.session((s) => ({
            edges: s.data.edges().length,
            n301: s.data.nodes().some((n) => n.id === "n301"),
        }));
        const degree = await runFor(p, "degree", "Degree", { direction: "in" });
        await runFor(p, "louvain", "Louvain");
        await p.session(async (s) => {
            await s.layout.set("force", { options: { seed: 1 } });
            await s.layout.settle();
        });
        await bindStyle(p, "node.size", { run: degree, field: "value" });
        await p.session(async (s) => {
            // set-graph-display-options, a layer's label removed
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.label"));
            const encode = Object.fromEntries(Object.entries(own.encode ?? {}).filter(([c]) => c !== "node.label"));
            await s.styles.update(own.id, { set, encode });
            // filter-to-a-neighborhood: n001, two hops, both ways
            await s.visibility.addCondition({
                effect: "keep",
                name: "Around n001",
                rule: { kind: "neighborhood", seeds: ["n001"], depth: 2 },
            });
        });
    },

    async walk() {},

    checks: {
        "900 links before the reload, 901 and the new note n301 after it": async () =>
            assert.deepEqual(counts, { before: 900, after: { edges: 901, n301: true } }),
        "in-degree finished, and Louvain's groups are layers in a Louvain folder": async (g) => {
            const r = await g.session((s) => ({
                runs: s.runs.list().map((x) => [x.algorithm, x.status]),
                folder:
                    s.styles.tree().find((row) => row.kind === "folder" && row.name === "Louvain")?.children.length ??
                    0,
            }));
            assert.ok(
                r.runs.some(([a, st]) => a === "degree" && st === "succeeded"),
                JSON.stringify(r.runs),
            );
            assert.ok(
                r.runs.some(([a, st]) => a === "louvain" && st === "succeeded"),
                JSON.stringify(r.runs),
            );
            assert.ok(r.folder > 1, `the Louvain folder holds ${r.folder} layers`);
        },
        "node size never falls as in-degree rises": async (g) => {
            const size = await looks(g, "node", "node.size");
            const rows = await g.session((s) => {
                const run = s.runs.list().find((x) => x.algorithm === "degree");
                const path = s.results.path(run.id);
                return s.data.nodes().map((n) => [n.id, s.styles.valueAt({ node: n.id }, path)]);
            });
            neverFalls(
                rows.map(([id, d]) => [d, size[id]]),
                "node size by in-degree",
            );
        },
        "no node is labeled": async (g) => {
            const labeled = await g.session(
                (s) => s.data.nodes().filter((n) => s.styles.explain({ node: n.id }).merged["node.label"]).length,
            );
            assert.equal(labeled, 0);
        },
        "the shown notes are n001's 2-hop neighborhood": async (g) => {
            const r = await g.session(async (s) => ({
                shown: s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .sort(),
                around: (await s.selection.members({ neighborsOf: ["n001"], depth: 2 })).nodes.map(String).sort(),
            }));
            assert.ok(r.shown.length > 1 && r.shown.length < 301, `${r.shown.length} shown`);
            assert.deepEqual(r.shown, r.around);
        },
        "the top ten by in-degree match igraph's degree(mode = 'in') over the second links file": async (g) => {
            const top = await g.session((s) => {
                const run = s.runs.list().find((x) => x.algorithm === "degree");
                const path = s.results.path(run.id);
                // every note, not only the 2-hop neighborhood the Around n001 card shows
                return s.data
                    .nodes({ scope: "graph" })
                    .map((n) => [String(n.id), s.styles.valueAt({ node: n.id }, path)])
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 10);
            });
            for (const [id, d] of top) assert.equal(d, IN_DEGREE[id] ?? 0, id);
            const expected = Object.values(IN_DEGREE)
                .sort((a, b) => b - a)
                .slice(0, 10);
            assert.deepEqual(
                top.map(([, d]) => d),
                expected,
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Read the org-roam database directly",
            reason: "note-format-import missing: no org-roam, Markdown-vault or SQLite note reader",
        },
        {
            step: 3,
            action: "Follow the note open in the editor (host sets the active node)",
            reason: "active-item-sync element-only: the app takes no active-node input from a host (no URL parameter or message); graphty-element has the selection API",
        },
        {
            step: 9,
            action: "Open a note in the editor by double-clicking its node",
            reason: "active-item-sync element-only: no hand-back of a clicked node to an outside app",
        },
        {
            step: 10,
            action: "Export the graph as a standalone interactive page",
            reason: "data-export partial: the app writes network files (export-data) and images, but no interactive HTML export",
        },
    ],
    knownBugs: [{ check: "900 links before the reload, 901 and the new note n301 after it", bug: 11479 }],
};
