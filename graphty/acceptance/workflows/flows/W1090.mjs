/**
 * W1090 Downstream Trace from an Entity of Concern to Brands Through Shipment Records: 40 shipment
 * rows (20 shipper-consignee pairs, 10 of them repeated) fold into one edge per pair; two spellings
 * of Acme are merged, ownership links are added, and everything downstream of the listed smelter
 * is painted, with the path to a brand traced and noted. Every runnable step is a shared step, so
 * the test is the prepared state and the deliverable check; cross-script name matching, a
 * stage-constrained hop rule and right-of-reply records are pending.
 *
 * Differences from the plan, from the source:
 *  - repeated rows fold at load with graphty-element's load setting data.knownFields.repeatedEdges
 *    "sum" (join-an-edge-table's call for a table that is already the loaded edge table): with no
 *    weight column each row weighs 1, so a pair's weight is its shipment count; there is no date
 *    range per pair;
 *  - the registry rows have no kind column, so 'Shipments only' keeps the edges the shipment load
 *    supplied (a source rule) instead of "kind = shipment";
 *  - a pattern by grade is the style channel "edge.style" (graphty-element has no "edge.pattern");
 *  - the left-to-right tree is the Layered layout (graphviz-dot, rankdir LR): the Tree layout places
 *    rows by distance from one start node and takes no direction.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1090.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
    addSource,
    applyLayout,
    bindStyle,
    csvRows,
    fixturePath,
    joinOntoNodes,
    latestPath,
    look,
    notes,
} from "../prepare-data.mjs";
import { layerMembers, noteOn, relativeLayer } from "../prepare-analysis.mjs";

const CONCERN = "Nova Smelting";
const BRAND = "Brand North";
const SHIPMENTS = csvRows("w1090-shipments.csv");

export default {
    id: "W1090",
    name: "Downstream Trace from an Entity of Concern to Brands Through Shipment Records",
    data: "fixtures/w1090-shipments.csv (40 rows), w1090-names.csv, w1090-registry.csv and w1090-listed.csv",

    async prepare(p) {
        await p.openFile("w1090-shipments.csv");
        await p.session(
            async (s, f) => {
                await s.config.set({ data: { knownFields: { repeatedEdges: "sum" } } });
                const draft = await s.data.prepare(
                    { config: { file: new File([f.text], f.name) }, name: f.name },
                    { guess: "values" },
                );
                await draft.load({
                    mapping: { rowsAre: "edges", source: "shipper", target: "consignee", time: "date" },
                    directed: true,
                    mode: "replace",
                });
                await s.config.set({ data: { directed: true } });
            },
            { name: "w1090-shipments.csv", text: readFileSync(fixturePath("w1090-shipments.csv"), "utf8") },
        );
        await joinOntoNodes(p, "w1090-names.csv", "variant", ["name"]);
        await p.session((s) =>
            s.data.mergeNodes(["Acme Trading Co", "ACME TRADING CO LTD"], { into: "Acme Trading Co" }),
        );
        await p.session(async (s, id) => {
            const hit = s.find(String(id)).records.find((r) => r.kind === "node" && String(r.id) === id);
            await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
        }, CONCERN);
        await relativeLayer(p, "Downstream", [{ kind: "hops", of: { nodes: [CONCERN] }, direction: "out" }], "#D62728");
        await addSource(p, "w1090-registry.csv", { rowsAre: "edges", source: "parent", target: "child" });
        await joinOntoNodes(p, "w1090-listed.csv", "name", ["listed"]);
        const listed = await p.session((s) =>
            s.data
                .nodes()
                .filter((n) => n.listed === true || n.listed === "true")
                .map((n) => n.id),
        );
        await relativeLayer(p, "Near listed", [{ kind: "hops", of: { nodes: listed }, max: 2 }], "#FF7F0E");
        await p.session(async (s) => {
            const key = s.data.sources().find((x) => x.name === "w1090-shipments.csv").key;
            const card = await s.visibility.addCondition({
                effect: "keep",
                name: "Shipments only",
                rule: { kind: "source", sources: [key], side: "edges" },
            });
            await s.visibility.updateCondition(card.id, { on: false });
        });
        await bindStyle(p, "edge.style", "grade");
        await applyLayout(p, "graphviz-dot", { options: { rankdir: "LR" } });
        await p.session(
            async (s, o) => {
                await s.runs.start(
                    "shortest-path",
                    { source: o.from, target: o.to, direction: "out" },
                    { style: { name: "Shortest path" } },
                );
            },
            { from: CONCERN, to: BRAND },
        );
        await noteOn(p, "Evidence: bill of lading 2024-118", BRAND);
    },

    async walk() {},

    checks: {
        "repeat shipments are one edge per pair, weighing their count": async (g) => {
            // the shipment edges are the ones with a product; the registry's ownership links have none
            const edges = await g.session((s) =>
                s.data
                    .edges()
                    .filter((e) => e.product !== undefined)
                    .map((e) => [String(e.source), String(e.target), e.weight]),
            );
            const count = {};
            for (const r of SHIPMENTS) {
                const from = r.shipper === "ACME TRADING CO LTD" ? "Acme Trading Co" : r.shipper;
                const k = `${from}>${r.consignee}`;
                count[k] = (count[k] ?? 0) + 1;
            }
            const shipments = edges;
            assert.equal(shipments.length, 20);
            assert.equal(new Set(shipments.map(([a, b]) => `${a}>${b}`)).size, shipments.length, "one edge per pair");
            for (const [a, b, w] of shipments) assert.equal(w, count[`${a}>${b}`], `${a} to ${b}`);
        },
        "the two Acme spellings are one node": async (g) => {
            const ids = await g.session((s) =>
                ["Acme Trading Co", "ACME TRADING CO LTD"].filter((id) => s.data.node(id)),
            );
            assert.deepEqual(ids, ["Acme Trading Co"]);
        },
        "'Downstream' paints every node the smelter reaches along the flow": async (g) => {
            const edges = await g.session((s) => s.data.edges().map((e) => [String(e.source), String(e.target)]));
            const reach = new Set([CONCERN]);
            for (let grew = true; grew;) {
                grew = false;
                for (const [a, b] of edges)
                    if (reach.has(a) && !reach.has(b)) {
                        reach.add(b);
                        grew = true;
                    }
            }
            assert.deepEqual(await layerMembers(g, "Downstream"), [...reach].sort());
        },
        "the path runs from the smelter to the brand along directed edges, left to right": async (g) => {
            const { nodes } = await latestPath(g);
            assert.equal(nodes[0], CONCERN);
            assert.equal(nodes.at(-1), BRAND);
            const { edges, x } = await g.session(
                (s, ids) => ({
                    edges: s.data.edges().map((e) => `${e.source}>${e.target}`),
                    x: ids.map((id) => s.positions.get(id).x),
                }),
                nodes,
            );
            for (let i = 1; i < nodes.length; i++) {
                assert.ok(edges.includes(`${nodes[i - 1]}>${nodes[i]}`), `${nodes[i - 1]} to ${nodes[i]}`);
                assert.ok(x[i] > x[i - 1], `${nodes[i]} is right of ${nodes[i - 1]}`);
            }
        },
        "the note is on the brand": async (g) => {
            const all = await notes(g);
            assert.equal(all.length, 1);
            assert.equal(all[0].text, "Evidence: bill of lading 2024-118");
            assert.ok(all[0].targets.includes(BRAND), all[0].targets);
        },
        "edges of different grades are drawn with different line styles": async (g) => {
            const styles = await look(g, "edge", "edge.style");
            const grades = await g.session((s) => s.data.edges().map((e) => [e.id, e.grade]));
            const by = {};
            for (const [id, grade] of grades) {
                if (!grade) continue;
                by[grade] ??= new Set();
                by[grade].add(String(styles[id]));
            }
            for (const [grade, set] of Object.entries(by)) assert.equal(set.size, 1, `${grade}: ${[...set]}`);
            assert.ok(
                new Set(Object.values(by).map((set) => [...set][0])).size > 1,
                JSON.stringify(Object.fromEntries(Object.entries(by).map(([k, v]) => [k, [...v]]))),
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Match Chinese, pinyin and English names across scripts",
            reason: "cross-script-name-matching (missing): no cross-script matching",
        },
        {
            step: 2,
            action: "Keep only hops whose product fits the next production stage",
            reason: "stage-constrained-trace (missing): no stage-constrained hop rule",
        },
        {
            step: 3,
            action: "Record right-of-reply letters and responses per company",
            reason: "right-of-reply-tracking (missing): no right-of-reply fields",
        },
    ],
    knownBugs: [
        // the folded edge holds the summed weight internally (decideRepeat), but its record reads no
        // weight at all here (the file has no weight column), the same defect as a record keeping the
        // first row's weight
        { check: "repeat shipments are one edge per pair, weighing their count", bug: 11520 },
    ],
};
