/**
 * W330 Canvas Mapping with Obsidian Canvas and JSON Canvas: a card board (cards with x and y, typed
 * links) laid out on Keep positions, one card pinned at a new place, a note on another, cards colored
 * by type and links by their label kind. Every runnable step is a shared step, so the test is the
 * prepared state and the deliverable check; opening or saving a JSON Canvas file and grouping cards
 * into regions are missing in the app.
 *
 * Data: fixtures/canvas-cards.csv (id,text,type,x,y; c01..c06) and fixtures/canvas-edges.csv
 * (source,target,label_kind; 5 links).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W330.
 */
import assert from "node:assert/strict";

import { noteOn } from "../prepare-analysis.mjs";
import { bindStyle, csvRows, loadTables } from "../prepare-data.mjs";

const CARDS = csvRows("canvas-cards.csv");

/**
 * The colors one channel draws, by id.
 * @param s the session
 * @param o { kind, channel }
 * @returns id to color
 */
function colors(s, o) {
    const out = {};
    for (const rec of o.kind === "node" ? s.data.nodes() : s.data.edges())
        out[rec.id] = s.styles.explain({ [o.kind]: rec.id }).merged[o.channel]?.hex ?? null;
    return out;
}

export default {
    id: "W330",
    name: "Canvas Mapping with Obsidian Canvas and JSON Canvas",
    data: "fixtures/canvas-cards.csv (id,text,type,x,y; 6 cards) and fixtures/canvas-edges.csv (5 links), directed",

    async prepare(p) {
        await loadTables(p, {
            nodes: "canvas-cards.csv",
            edges: "canvas-edges.csv",
            roles: { nodes: { key: "id", label: "text" }, edges: { source: "source", target: "target" } },
            directed: true,
        });
        await p.session(async (s) => {
            // declare-a-field-role, X / Y, then Keep positions
            await s.data.setRole({ kind: "node", name: "x" }, "x");
            await s.data.setRole({ kind: "node", name: "y" }, "y");
            await s.layout.set("fixed");
            await s.layout.settle();
            // pin-a-node: c05 moved to 450, 75 on the cards' scale (Keep positions draws the columns at
            // one scale, read from c02 at x 200) and pinned
            const scale = s.positions.get("c02").x / 200;
            await s.positions.set([{ id: "c05", x: 450 * scale, y: 75 * scale, z: 0 }]);
            await s.positions.pin(["c05"]);
        });
        await noteOn(p, "Turn into a note", "c02");
        await bindStyle(p, "node.color", "type");
        await bindStyle(p, "edge.color", "label_kind");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [6, 5]);
    },

    async walk() {},

    checks: {
        "every card but c05 sits at its x, y, at one scale; c05 is pinned at 450, 75": async (g) => {
            const { at, pinned } = await g.session((s) => ({
                at: Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])),
                pinned: s.positions.pinned.has("c05"),
            }));
            const scale = at.c02.x / 200;
            assert.ok(scale > 0, "c02 (x 200) is to the right of c01 (x 0)");
            const near = (v, want, what) => assert.ok(Math.abs(v - want * scale) <= scale * 0.01, what);
            for (const card of CARDS.filter((c) => c.id !== "c05")) {
                near(at[card.id].x, card.x, `${card.id}'s x`);
                near(at[card.id].y, card.y, `${card.id}'s y`);
            }
            assert.equal(pinned, true);
            near(at.c05.x, 450, "c05's x");
            near(at.c05.y, 75, "c05's y");
        },
        "the note on c02 is listed": async (g) =>
            assert.ok(
                await g.session((s) =>
                    s.notes
                        .list()
                        .some((n) => n.text === "Turn into a note" && JSON.stringify(n.targets).includes("c02")),
                ),
            ),
        "four type colors on the cards": async (g) => {
            const drawn = await g.session(colors, { kind: "node", channel: "node.color" });
            const byType = new Map(CARDS.map((c) => [c.type, drawn[c.id]]));
            assert.equal(byType.size, 4);
            assert.equal(new Set(byType.values()).size, 4, JSON.stringify([...byType]));
            for (const c of CARDS) assert.equal(drawn[c.id], byType.get(c.type), c.id);
        },
        "four label_kind colors on the links": async (g) => {
            const drawn = await g.session(colors, { kind: "edge", channel: "edge.color" });
            const kinds = await g.session((s) => s.data.edges().map((e) => [e.id, e.label_kind]));
            const byKind = new Map();
            for (const [id, kind] of kinds) {
                if (byKind.has(kind)) assert.equal(drawn[id], byKind.get(kind), String(id));
                byKind.set(kind, drawn[id]);
            }
            assert.equal(new Set(byKind.values()).size, 4, JSON.stringify([...byKind]));
        },
        "the saved project holds the pin, the note and both bindings": async (g) => {
            const saved = JSON.parse(await g.session(async (s) => (await s.project.save({ format: 1 })).text));
            const member = (kind) => saved.members.find((m) => m.kind === kind);
            assert.deepEqual(member("graphty-arrangement").pins.map(String), ["c05"]);
            assert.ok(
                member("graphty-notes").notes.some(
                    (n) => n.text === "Turn into a note" && JSON.stringify(n).includes('"c02"'),
                ),
                JSON.stringify(member("graphty-notes")),
            );
            const everything = (target) =>
                member("graphty-style").layers.find((l) => l.name === "Everything" && l.target === target);
            assert.match(JSON.stringify(everything("node").encode?.["node.color"] ?? null), /\btype\b/);
            assert.match(JSON.stringify(everything("edge").encode?.["edge.color"] ?? null), /label_kind/);
        },
    },

    pending: [
        {
            step: 1,
            action: "Open or save a JSON Canvas file",
            reason: "json-canvas-io (missing): no JSON Canvas importer or exporter",
        },
        {
            step: 9,
            action: "Group cards into regions",
            reason: "annotation (partial): no group regions drawn around node sets",
        },
    ],
    knownBugs: [],
};
