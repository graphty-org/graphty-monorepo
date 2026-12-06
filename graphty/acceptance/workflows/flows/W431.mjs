/**
 * W431 Layered Herb-Compound-Target-Pathway Network Figure: the herb network of W430 as a tiered
 * figure. Prepared: a card taking out compounds with no target (C7), node shape and color by type,
 * Degree with node size bound to it, a "Compounds" layer labeling compounds with their short code,
 * Columns by group on type, the shortest route from herb H1 to pathway P1, and a saved camera
 * "Tiers". The walk rests the real pointer on compound C1 and reads the legend (pressing L, which
 * leaves the pointer where it is). Choosing the tier order with crossing reduction and highlighting
 * a hovered compound's targets are missing in the app.
 *
 * Data: fixtures/herb.graphty.json (built by fixtures/build-research-network-projects.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W431.
 */
import assert from "node:assert/strict";

import { hideRunLayers, runFor } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, latestPath, legendShows, look, rises } from "../prepare-data.mjs";
import { canvasTool } from "../steps.mjs";

const TIERS = ["herb", "compound", "target", "pathway"];
const SHORT = { C1: "Q", C2: "K", C3: "T", C4: "F", C5: "S", C6: "L" };

// where C1 is drawn on the page, read at the end of the prepare
let c1 = null;

export default {
    id: "W431",
    name: "Layered Herb-Compound-Target-Pathway Network Figure",
    data: "fixtures/herb.graphty.json (2 herbs, 7 compounds, 7 targets, 2 pathways; 35 edges)",

    async prepare(p) {
        await p.openProject("herb.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [18, 35]);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "exclude",
                name: "Compounds with targets",
                rule: {
                    kind: "all",
                    of: [
                        { kind: "categories", attribute: "data.type", values: ["compound"] },
                        { kind: "range", attribute: "data.targets", max: 0 },
                    ],
                },
            });
        });
        await bindStyle(p, "node.shape", "type");
        await bindStyle(p, "node.color", "type");
        const degree = await runFor(p, "degree", "Degree");
        // the reader switches the Degree run's own layer off, so the color by type shows
        await hideRunLayers(p, [degree]);
        await bindStyle(p, "node.size", { run: degree, field: "value" });
        await p.session(async (s) => {
            const compounds = await s.styles.add({
                name: "Compounds",
                target: "node",
                selector: { match: "expression", where: "data.type == 'compound'" },
                set: {},
            });
            const label = s.styles.proposeEncoding({ column: { kind: "node", name: "short" }, channel: "node.label" });
            if (!label.ok) throw new Error(`no label by short: ${JSON.stringify(label)}`);
            await s.styles.update(compounds.id, { encode: { "node.label": label.binding } });
        });
        await applyLayout(p, "layers", { options: { groupBy: "data.type" } });
        await p.session(async (s) => {
            await s.runs.start("shortest-path", { source: "H1", target: "P1" }, { style: { name: "Shortest path" } });
            await s.views.save([{ name: "Tiers" }]);
        });
        c1 = await p.element((e) => {
            const box = e.getBoundingClientRect();
            const at = e.nodeScreenPosition("C1");
            return { x: box.left + at.x, y: box.top + at.y };
        });
    },

    async walk(u) {
        await u.step("2. Hover a compound", async () => {
            await u.page.mouse.move(c1.x - 20, c1.y);
            await u.page.mouse.move(c1.x, c1.y, { steps: 4 });
        });
        await u.step("4. Read the Legend card for the deliverable", async () => {
            if ((await canvasTool(u, "Legend").getAttribute("aria-pressed")) !== "true") await u.key("l");
            await u.page.getByRole("region", { name: "Legend" }).waitFor();
        });
    },

    checks: {
        // the default Hovered layer writes no channel (the reader gives it a look), so it covers the
        // hovered node without painting it: explain() lists no contribution from it
        "C1 is hovered and the Hovered layer covers it alone": async (g) => {
            const { hovered, covered } = await g.session((s) => ({
                hovered: String(s.selection.hovered),
                covered: s.styles.counts(s.styles.list().find((l) => l.name === "Hovered" && l.target === "node").id, {
                    scope: "graph",
                }).matched,
            }));
            assert.deepEqual({ hovered, covered }, { hovered: "C1", covered: 1 });
        },
        "C7, the compound with no target, is hidden": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "graph" })
                        .filter((n) => !s.visibility.nodes.has(n.id))
                        .map((n) => String(n.id)),
                ),
                ["C7"],
            ),
        // Columns by group stands the groups in reading order of their values (compound, herb,
        // pathway, target) and offers no way to choose another: pending step 1
        "four columns by type, one per type": async (g) => {
            const rows = await g.session((s) =>
                s.data.nodes().map((n) => ({ type: n.type, at: s.positions.get(n.id) })),
            );
            const axis = ["x", "y"].find((a) =>
                TIERS.every((t) => new Set(rows.filter((r) => r.type === t).map((r) => r.at[a].toFixed(3))).size === 1),
            );
            assert.ok(axis, JSON.stringify(rows));
            const at = TIERS.map((t) => rows.find((r) => r.type === t).at[axis].toFixed(3));
            assert.equal(new Set(at).size, 4, `each type has a column of its own: ${JSON.stringify(at)}`);
        },
        "four shapes and four colors, one of each per type": async (g) => {
            const nodes = await g.session((s) => s.data.nodes());
            // the Shortest path run's layer paints its route (H1, C1, IL6, P1) over the color by
            // type, as the figure means it to, so colors are read off the route; shapes everywhere
            const route = new Set((await latestPath(g)).nodes);
            assert.equal(route.size, 4, JSON.stringify([...route]));
            for (const channel of ["node.shape", "node.color"]) {
                const drawn = await look(g, "node", channel);
                const by = {};
                for (const n of nodes) {
                    if (channel === "node.color" && route.has(String(n.id))) continue;
                    by[n.type] ??= new Set();
                    by[n.type].add(drawn[n.id]);
                }
                for (const set of Object.values(by)) assert.equal(set.size, 1, `${channel}: ${JSON.stringify(drawn)}`);
                assert.equal(new Set(Object.values(by).map((set) => [...set][0])).size, 4, channel);
            }
            const colors = await look(g, "node", "node.color");
            assert.equal(
                new Set([...route].map((id) => colors[id])).size,
                1,
                `the route in one color: ${JSON.stringify(colors)}`,
            );
        },
        "size follows degree, C1 the largest compound": async (g) => {
            const degree = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                const result = s.results.get(run.id);
                return s.data.nodes().map((n) => ({ id: n.id, type: n.type, value: result.node(n.id)?.value }));
            });
            const size = await look(g, "node", "node.size");
            rises(degree, size, (n) => n.value, "node size by degree");
            const compounds = degree.filter((n) => n.type === "compound" && n.id !== "C7");
            assert.equal(compounds.sort((a, b) => size[b.id] - size[a.id])[0].id, "C1");
        },
        "compounds are labeled Q, K, T, F, S, L": async (g) => {
            const labels = await look(g, "node", "node.label");
            for (const [id, short] of Object.entries(SHORT)) assert.equal(labels[id], short, id);
        },
        "the route from H1 to P1 runs herb, compound, target, pathway": async (g) => {
            const route = (await latestPath(g)).nodes;
            const types = await g.session(
                (s, ids) => ids.map((id) => s.data.nodes().find((n) => String(n.id) === id).type),
                route,
            );
            assert.deepEqual(types, TIERS, JSON.stringify(route));
        },
        "the camera Tiers is saved": async (g) => assert.ok(await g.session((s) => s.views.has("Tiers"))),
        "the Legend card shows the type shape and color and the size by Degree": (g) =>
            legendShows(g, [
                ["node.shape", "type"],
                ["node.color", "type"],
                ["node.size", "degree"],
            ]),
    },

    pending: [
        {
            step: 1,
            action: "Choose the tier order and reduce crossings in each tier",
            reason: "missing (layout-tiered-by-attribute): Columns by group has no order or crossing reduction",
        },
        {
            step: 3,
            action: "Highlight the hovered compound's targets",
            reason: "partial (hover-highlight): the Hovered layer matches only the hovered node; the app has no hover-neighbor highlight",
        },
    ],
    knownBugs: [],
};
