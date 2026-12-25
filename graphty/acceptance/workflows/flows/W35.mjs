/**
 * W35 Participatory Influence Mapping (Net-Map): a Net-Map drawing kept as data. The actors and
 * their directed links are read from two tables (the paste itself is proven by the paste-data shared
 * step, so the same rows open as files), link types are colored, influence sizes the actors, three
 * actors are pinned at their drawn places, the village chief carries a note, Degree is measured and
 * a card keeps the funding links. The walk sets the arrowhead on every link through the Style tab,
 * shows the legend, then saves the project and reopens it ("Open a file" from the start page), so
 * the checks read the map as it comes back.
 *
 * Fixtures: fixtures/netmap-influence-actors.csv (id, influence 1-5, goal + or -: 10 actors) and
 * fixtures/netmap-influence-links.csv (source, target, link_type: 16 directed links, funds 5, advises
 * 4, commands 4, informs 3). The plan names them netmap-actors.csv and netmap-links.csv; both names are
 * taken in fixtures/ by different tables.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W35.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { legend, opened } from "../steps.mjs";

// the data files beside the tests (a test may not import the runner, which imports it)
const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const text = (name) => readFileSync(`${FIXTURES}${name}`, "utf8");
const PINS = { Ministry: [0, 0], Donor: [60, 0], "Village chief": [30, 50] };
const NOTE = "Says the chief decides who gets seed";
// the arrowhead the walk picks, as the Target end menu names it, and its value
const ARROW = { name: "Diamond", value: "diamond" };
// where the walk saves the project before it reopens it
let savedProject = null;

/**
 * Runs in the page: the pinned actors, their places, and the note.
 * @param s the session
 * @returns what must come back on reopen
 */
function kept(s) {
    const at = (id) => {
        const p = s.positions.get(id);
        return [Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000];
    };
    return {
        pinned: ["Ministry", "Donor", "Village chief"].filter((id) => s.positions.pinned.has(id)),
        places: Object.fromEntries(["Ministry", "Donor", "Village chief"].map((id) => [id, at(id)])),
        notes: s.notes.list().map((n) => ({ text: n.text, targets: n.targets })),
    };
}

/**
 * Main menu, Back to start: the start page, answering Discard when the app asks about unsaved changes.
 * @param u the user's hands
 */
async function backToStart(u) {
    await u.click(u.button("Main menu"));
    await u.page.getByRole("menuitem", { name: "Back to start" }).click();
    const discard = u.page.getByRole("dialog", { name: "Discard unsaved changes?" });
    const start = u.page.getByRole("button", { name: /^Open a file/ });
    await discard.or(start).first().waitFor();
    if (await discard.isVisible()) await discard.getByRole("button", { name: "Discard", exact: true }).click();
}

/**
 * Every edge's record in the whole graph, shown or hidden by a filter card.
 * @param g the readers
 * @returns every edge's record
 */
const graphEdges = (g) => g.session((s) => s.data.edges({ scope: "graph" }).map((e) => ({ ...e })));

/**
 * Every edge's styled value of one channel, by id, in the whole graph (a color as "#RRGGBB").
 * @param g the readers
 * @param channel the style channel ("edge.color")
 * @returns edge id to its value
 */
const graphEdgeLook = (g, channel) =>
    g.session(
        (s, ch) =>
            Object.fromEntries(
                s.data.edges({ scope: "graph" }).map((e) => {
                    const v = s.styles.explain({ edge: e.id }).merged[ch];
                    return [e.id, v && typeof v === "object" && "hex" in v ? v.hex.toUpperCase() : (v ?? null)];
                }),
            ),
        channel,
    );

export default {
    id: "W35",
    name: "Participatory Influence Mapping (Net-Map)",
    data: "fixtures/netmap-influence-actors.csv (10 actors) and fixtures/netmap-influence-links.csv (16 directed links)",

    async prepare(p) {
        await p.openFile("netmap-influence-links.csv");
        await p.session(
            async (s, { nodes, edges, pins, note }) => {
                // load-tables-with-column-roles: the actor table and the link table, with their roles
                const file = (body, name) => new File([body], name, { type: "text/csv" });
                const draft = await s.data.prepare(
                    {
                        config: {
                            nodeFile: file(nodes, "netmap-influence-actors.csv"),
                            edgeFile: file(edges, "netmap-influence-links.csv"),
                        },
                        name: "Net-Map",
                    },
                    { guess: "values" },
                );
                await draft.load({
                    mapping: {
                        tables: {
                            nodes: { rowsAre: "nodes", key: "id" },
                            edges: { rowsAre: "edges", source: "source", target: "target", kind: "link_type" },
                        },
                    },
                    directed: true,
                    mode: "replace",
                });
                // bind-an-edge-style-to-a-column and bind-a-node-style-to-a-column, into the Everything layers
                for (const [target, channel, name] of [
                    ["edge", "edge.color", "link_type"],
                    ["node", "node.size", "influence"],
                ]) {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const proposal = s.styles.proposeEncoding({ column: { kind: target, name }, channel });
                    if (!proposal.ok) throw new Error(`no ${channel} binding for ${name}: ${JSON.stringify(proposal)}`);
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                    await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
                }
                // pin-a-node: three actors at their drawn places
                await s.positions.set(Object.entries(pins).map(([id, [x, y]]) => ({ id, x, y, z: 0 })));
                await s.positions.pin(Object.keys(pins));
                // add-a-note on the village chief
                s.notes.add({ text: note, tags: [], targets: [{ node: "Village chief" }] });
                // run-an-algorithm: Degree, with the style the app's Run passes
                await s.runs.start("degree", {}, { style: { name: "Degree", groups: "layers" } });
                // add-a-filter-card: only the funding links
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "edges", where: "data.link_type == 'funds'" },
                    name: "Funds only",
                });
            },
            {
                nodes: text("netmap-influence-actors.csv"),
                edges: text("netmap-influence-links.csv"),
                pins: PINS,
                note: NOTE,
            },
        );
        savedProject = join(mkdtempSync(join(tmpdir(), "w35-")), "net-map.graphty.json");
    },

    async walk(u) {
        await u.step(
            "3. Show arrows on directed links: Everything (edges), Arrowheads, Target end, Diamond",
            async () => {
                await u.page.getByRole("treeitem", { name: /^Everything, .*\bedges?\b/ }).click();
                // Everything styles nodes and edges; the inspector opens on its Node tab
                await u.page.getByRole("tab", { name: "Edge", exact: true }).click();
                await u.click("Add to edge arrowheads");
                // the "+" adds the Target end line, a choice field named "Edge target end, <its value>"
                await u.page.getByRole("menuitem", { name: "Target end", exact: true }).click();
                await u.page.getByRole("combobox", { name: /^Edge target end/ }).click();
                await u.page.getByRole("option", { name: ARROW.name, exact: true }).click();
            },
        );
        await u.step("show the legend (L)", () => legend(u));
        await u.step("Main menu, Save local copy..., then reopen it: Back to start, Open a file", async () => {
            const download = u.page.waitForEvent("download");
            await u.click(u.button("Main menu"));
            await u.page.getByRole("menuitem", { name: /^Save local copy/ }).click();
            await (await download).saveAs(savedProject);
            await backToStart(u);
            await u.upload(u.page.getByRole("button", { name: /^Open a file/ }), savedProject);
            await opened(u);
        });
    },

    checks: {
        "16 links, each with its link type, drawn in 4 colors, one per type": async (g) => {
            // every link: with Funds only on, the readers without a scope read only the 5 shown links
            const [colors, edges] = [await graphEdgeLook(g, "edge.color"), await graphEdges(g)];
            assert.equal(edges.length, 16);
            assert.deepEqual(
                Object.keys(colors).filter((id) => colors[id] === null),
                [],
                "every link has a color",
            );
            const byType = {};
            for (const e of edges) {
                byType[e.link_type] ??= new Set();
                byType[e.link_type].add(colors[e.id]);
            }
            assert.deepEqual(Object.keys(byType).sort(), ["advises", "commands", "funds", "informs"]);
            for (const [type, set] of Object.entries(byType))
                assert.equal(set.size, 1, `every ${type} link shares a color`);
            assert.equal(new Set(Object.values(byType).map((set) => [...set][0])).size, 4);
        },
        "the chosen arrowhead is drawn on all 16 links": async (g) => {
            const heads = await graphEdgeLook(g, "edge.arrowHead");
            const values = Object.values(heads).map((v) => (v && typeof v === "object" ? v.type : v));
            assert.equal(values.length, 16);
            assert.deepEqual([...new Set(values)], [ARROW.value], JSON.stringify(heads));
        },
        "actor size grows with influence": async (g) => {
            const [sizes, nodes] = [await g.nodeLook("node.size"), await g.nodes()];
            assert.deepEqual(
                Object.keys(sizes).filter((id) => sizes[id] === null),
                [],
                "every actor has a size",
            );
            const sorted = [...nodes].sort((a, b) => a.influence - b.influence);
            assert.ok(new Set(sorted.map((n) => sizes[n.id])).size > 1, "sizes vary");
            for (let i = 1; i < sorted.length; i++)
                assert.ok(sizes[sorted[i].id] >= sizes[sorted[i - 1].id], `${sorted[i].id} is not drawn smaller`);
        },
        "with Funds only on, the 5 funding links are shown": async (g) => {
            const shown = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => e.link_type));
            assert.equal(shown.length, 5);
            assert.deepEqual([...new Set(shown)], ["funds"]);
        },
        "after the reopen, the three actors are pinned at their places and the note is on the village chief": async (
            g,
        ) => {
            const now = await g.session(kept);
            assert.deepEqual(now.pinned, ["Ministry", "Donor", "Village chief"]);
            for (const [id, [x, y]] of Object.entries(PINS)) assert.deepEqual(now.places[id], [x, y], id);
            assert.equal(now.notes.length, 1);
            assert.equal(now.notes[0].text, NOTE);
            assert.deepEqual(
                now.notes[0].targets.map((t) => t.node),
                ["Village chief"],
            );
        },
    },

    pending: [
        {
            step: 7,
            action: "Record goal codes and influence as structured per-node values typed in the app",
            reason: "missing: no per-node value entry in the app; notes are free text, so typed influence and goal codes cannot become node columns (this test loads them from netmap-influence-actors.csv instead)",
        },
    ],
    knownBugs: [],
};
