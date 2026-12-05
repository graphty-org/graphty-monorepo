/**
 * W409 Seeded Collocation Network (#LancsBox GraphColl): the node word policy and its collocates
 * (its neighbors), with Jaccard standing in for logDice. Prepared: a "Collocates of policy" card (one
 * hop from policy), a "Statistic at least 0.12" card, Spring, size by frequency, color by topic and
 * a tooltip reading the concordance column. The walk rests the real pointer on doctor for its
 * concordance preview and reads the legend. graphty-element draws a node's tooltip on the canvas
 * (a text plane, graphty-element/src/Node.ts), not as an HTML role="tooltip", so the checks read the
 * hover event's tooltip words and the node's drawn tooltip. The
 * corpus search, placing collocates left or right of the node word and recording the parameters
 * notation are missing in the app.
 *
 * Data: fixtures/text-words.graphty.json (built by fixtures/build-research-network-projects.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W409.
 */
import assert from "node:assert/strict";

import { listenForHovers, screenPoint } from "../fixtures/prepared-state.mjs";
import { legendNames, showLegend } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, legendShows, look, rises } from "../prepare-data.mjs";

const COLLOCATES = ["bank", "carbon", "care", "doctor", "heat", "market"];

// where doctor is drawn on the page, read at the end of the prepare
let doctor = null;

export default {
    id: "W409",
    name: "Seeded Collocation Network (#LancsBox GraphColl)",
    data: "fixtures/text-words.graphty.json (20 words, 54 edges; jaccard stands in for logDice)",

    async prepare(p) {
        await p.openProject("text-words.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [20, 54]);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Collocates of policy",
                rule: { kind: "neighborhood", seeds: ["policy"], depth: 1 },
            });
            await s.visibility.addCondition({
                effect: "keep",
                name: "Statistic at least 0.12",
                rule: { kind: "range", attribute: "data.jaccard", min: 0.12 },
            });
        });
        await applyLayout(p, "force", { engine: "spring", options: { seed: 1 } });
        await bindStyle(p, "node.size", "frequency");
        await bindStyle(p, "node.color", "topic");
        // add-a-tooltip: the Everything layer's tooltip bound to the concordance column, as the Style
        // panel writes it (a literal "{concordance}" in set would draw those braces, not the column)
        await bindStyle(p, "node.tooltip", "concordance");
        await listenForHovers(p);
        // read once the camera has framed what the cards keep, or the pointer lands where doctor was
        doctor = await screenPoint(p, "doctor");
    },

    async walk(u) {
        await u.step("3. Hover a collocate for its concordance preview", async () => {
            // doctor is drawn under the "Opened text-words" notice: a person waits for it to go, as a
            // pointer resting on the notice keeps it open and never reaches the node
            await u.page.getByText("Opened text-words", { exact: true }).waitFor({ state: "hidden" });
            await u.page.mouse.move(doctor.x - 20, doctor.y);
            await u.page.mouse.move(doctor.x, doctor.y, { steps: 4 });
        });
        await u.step("4. Read the Legend card for the deliverable", async () => {
            await showLegend(u);
            // the Legend click took the pointer off the canvas, which ends the hover and takes the
            // tooltip away: rest it on doctor again, so the checks see its tooltip
            await u.page.mouse.move(doctor.x - 20, doctor.y);
            await u.page.mouse.move(doctor.x, doctor.y, { steps: 4 });
        });
    },

    checks: {
        "policy and its 6 collocates are shown": async (g) =>
            assert.deepEqual(
                await g.session((s) => [...s.visibility.nodes].map(String).sort()),
                ["policy", ...COLLOCATES].sort(),
            ),
        "of policy's edges the 5 at 0.12 or more are drawn, and heat stays through heat-carbon": async (g) => {
            const shown = await g.session((s) =>
                s.data
                    .edges()
                    .filter((e) => s.visibility.edges.has(e.id))
                    .map((e) => [String(e.source), String(e.target)].sort().join("-"))
                    .sort(),
            );
            const policy = shown.filter((e) => e.split("-").includes("policy"));
            assert.deepEqual(
                policy,
                ["bank-policy", "care-policy", "doctor-policy", "market-policy", "carbon-policy"].sort(),
            );
            assert.ok(shown.includes("carbon-heat"), JSON.stringify(shown));
        },
        "the pointer is on doctor and its tooltip reads its concordance": async (g) => {
            assert.equal(String(await g.session((s) => s.selection.hovered)), "doctor");
            const heard = await g.session(() => globalThis.heardHovers ?? []);
            assert.ok(
                heard.some((h) => h.node === "doctor" && h.tooltip === "the doctor in context"),
                JSON.stringify(heard),
            );
            const shown = await g.element((e) => {
                const node = e.graph.getNode("doctor");
                return { drawn: node?.tooltip !== undefined, text: node?.tooltipText };
            });
            assert.deepEqual(shown, { drawn: true, text: "the doctor in context" });
        },
        "words are never smaller for a higher frequency": async (g) => {
            const nodes = await g.session((s) => s.data.nodes());
            rises(nodes, await look(g, "node", "node.size"), (n) => n.frequency, "node size by frequency");
        },
        "words are colored by topic: one color per topic": async (g) => {
            const nodes = await g.session((s) => s.data.nodes());
            const colors = await look(g, "node", "node.color");
            const by = {};
            for (const n of nodes) {
                by[n.topic] ??= new Set();
                by[n.topic].add(colors[n.id]);
            }
            for (const set of Object.values(by)) assert.equal(set.size, 1, JSON.stringify(colors));
            assert.equal(new Set(Object.values(by).map((set) => [...set][0])).size, 4);
        },
        "the filter cards record the threshold": async (g) => {
            const rules = await g.session((s) => s.visibility.conditions.map((c) => JSON.stringify(c.rule)));
            assert.ok(
                rules.some((r) => r.includes('"min":0.12')),
                JSON.stringify(rules),
            );
        },
        "the Legend card shows the topic colors": async (g) => {
            await legendShows(g, [["node.color", "topic"]]);
            await legendNames(g, ["health", "economy", "climate", "bridge"]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Load a corpus and search a node word to get its collocates with logDice, MI and other statistics",
            reason: "missing (co-occurrence-weighting): No corpus or collocation statistics; test opens a prepared collocate network",
        },
        {
            step: 2,
            action: "Place collocates left or right of the node word by where they occur",
            reason: "missing (weight-as-edge-length): No attribute-driven placement constraint",
        },
        {
            step: 5,
            action: "Record the collocation parameters notation with the results",
            reason: "missing (analysis-provenance): Methods text covers app algorithm runs only",
        },
    ],
    knownBugs: [],
};
