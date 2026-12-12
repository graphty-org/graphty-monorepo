/**
 * W289 Researcher's One-Off File Reader or Score: a lab's own tab-separated files shown as a graph with
 * the lab's score colored per node, checked against the lab spreadsheet. A custom reader and a lab
 * REST service are pending; every runnable step is shared, so the test is the prepared state and the
 * deliverable check. Data: fixtures/lab-genes.tsv (8 genes G1-G8, lab_score 0.1-0.8) and
 * fixtures/lab-scores.tsv (12 pairs, one with an empty gene_b, which is refused at load).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W289.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { bind, fileOf, loadTables } from "../fixtures/prepared-state.mjs";

// the lab spreadsheet: lab-genes.tsv
const LAB = Object.fromEntries(
    readFileSync(fileOf("lab-genes.tsv"), "utf8")
        .trim()
        .split("\n")
        .slice(1)
        .map((line) => line.split("\t"))
        .map(([gene, score]) => [gene, Number(score)]),
);

/**
 * A color's relative luminance (WCAG), from a JSON-encoded "#rrggbb" or "#rrggbbaa" string.
 * @param json the color as styles.explain gives it, JSON-encoded
 * @returns the luminance, 0 (black) to 1 (white)
 */
function lightness(json) {
    const hex = /#([0-9a-f]{6})/i.exec(json)?.[1];
    if (hex === undefined) throw new Error(`not a hex color: ${json}`);
    const [r, g, b] = [0, 2, 4].map((i) => {
        const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export default {
    id: "W289",
    name: "Researcher's One-Off File Reader or Score",
    data: "fixtures/lab-genes.tsv (Key: gene) and fixtures/lab-scores.tsv (From: gene_a, To: gene_b)",

    async prepare(p) {
        await p.openFile("lab-genes.tsv");
        await loadTables(p, "lab-genes.tsv", "lab-scores.tsv", { key: "gene", source: "gene_a", target: "gene_b" });
        await bind(p, { channel: "node.color", column: "lab_score" });
    },

    async walk() {},

    checks: {
        "8 genes, each with the lab spreadsheet's lab_score": async (g) => {
            const nodes = await g.session((s) => s.data.nodes().map((n) => [String(n.id), n.lab_score]));
            assert.deepEqual(Object.fromEntries(nodes), LAB);
        },
        "11 edges: the row with an empty gene_b is refused": async (g) => {
            const { edges, refused } = await g.session((s) => ({
                edges: s.data.edges().length,
                refused: s.data.lastImport()?.counts.rejected,
            }));
            assert.equal(edges, 11);
            assert.equal(refused, 1);
        },
        "the data issues list one blank-id on the edge rows, with no fix offered": async (g) => {
            const issues = await g.session((s) =>
                s.data
                    .issues()
                    .map((i) => ({ code: i.code, count: i.count, rowsAre: i.params.rowsAre, fixes: i.fixes })),
            );
            assert.deepEqual(issues, [{ code: "blank-id", count: 1, rowsAre: "edges", fixes: [] }]);
        },
        "node color follows lab_score: each gene its own color, lowest and highest apart": async (g) => {
            const colors = await g.session((s) =>
                [...s.data.nodes()]
                    .sort((a, b) => a.lab_score - b.lab_score)
                    .map((n) => JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"])),
            );
            assert.equal(colors.length, 8);
            assert.equal(new Set(colors).size, 8, `eight distinct colors: ${colors}`);
            // the ramp is ordered: lightness rises (or falls) steadily along lab_score
            const light = colors.map((c) => lightness(c));
            const rising = light.every((v, i) => i === 0 || v > light[i - 1]);
            const falling = light.every((v, i) => i === 0 || v < light[i - 1]);
            assert.ok(rising || falling, `lightness along lab_score: ${light.map((v) => v.toFixed(3))} (${colors})`);
        },
    },

    pending: [
        {
            step: 1,
            action: "Register a custom file reader",
            reason: "element-only (plugin-file-reader-contract): no app control registers a reader",
        },
        {
            step: 2,
            action: "Call a lab REST service for a score",
            reason: "capability service-plugin-bridge (missing)",
        },
    ],
    knownBugs: [],
};
