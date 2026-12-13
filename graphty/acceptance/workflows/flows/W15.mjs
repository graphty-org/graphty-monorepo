/**
 * W15 Findings Communication: a saved poster project narrowed to the evidence, Valjean pinned at
 * the center, labels by name, the finding marked, a note, a Degree run for the methods, a camera
 * view and a one-stop tour, then the legend shown for the picture. The exports are shared last
 * steps; the test ends on the state they would write.
 *
 * Correction to the plan, from the source: the two label settings are not in localStorage. The app
 * keeps them in its store, put back after a reload from sessionStorage in the app's own shape
 * (graphty/src/workspace/state/store.ts, ON_RELOAD), so they cannot be seeded with p.storage; the
 * walk switches 'Hide overlapping labels' on in Graph settings, as common.json's
 * set-graph-display-options allows. 'Move labels off nodes and edges' is on by default.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W15.
 */
import assert from "node:assert/strict";

import { canvasTool } from "../steps.mjs";

export default {
    id: "W15",
    name: "Findings Communication",
    data: "design/ui/studio/tool/files/lesmis-poster.graphty.json (Les Miserables, 77 nodes, with a 'Poster' layer)",

    async prepare(p) {
        await p.openProject("lesmis-poster.graphty.json");
        const facts = await p.session((s) => ({
            nodes: s.data.nodes().length,
            poster: s.styles.list().some((l) => l.name === "Poster"),
        }));
        assert.deepEqual(facts, { nodes: 77, poster: true }, "the project is the Les Miserables poster");
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "neighborhood", seeds: ["Valjean"], depth: 1 },
                name: "Evidence",
            });
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
            // pin-a-node: Valjean placed at the center, then pinned
            await s.positions.set([{ id: "Valjean", x: 0, y: 0, z: 0 }]);
            await s.positions.pin(["Valjean"]);
            // bind-a-node-style-to-a-column: node label by name on the Everything node layer
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const label = s.styles.proposeEncoding({ column: { kind: "node", name: "name" }, channel: "node.label" });
            if (!label.ok) throw new Error(`no label binding: ${JSON.stringify(label)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.label"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.label": label.binding } });
            // run-an-algorithm before the Finding layer, unlike the plan's order: a run's layer goes
            // on top of the stack and Degree colors every node, so run after Finding it would paint
            // over Finding on every node, and the legend rightly leaves out a layer no reader can see
            // (graphty/src/workspace/canvas/legendWords.ts keyBlocks)
            await s.runs.start("degree", {}, { style: { name: "Degree", groups: "layers" } });
            await s.styles.add({
                name: "Finding",
                target: "node",
                selector: { match: "expression", where: "data.name == 'Valjean' || data.name == 'Javert'" },
                set: { "node.color": "#D55E00" },
            });
            await s.notes.add({ text: "Valjean and Javert meet through these characters", targets: [{ graph: true }] });
            await s.views.save([{ name: "Finding" }]);
            await s.tours.save([{ name: "Finding tour", tour: { stops: [{ view: "Finding" }] } }]);
        });
    },

    async walk(u) {
        await u.step("8. Show the legend", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
        await u.step("Graph settings: Hide overlapping labels on (the prepared display option)", async () => {
            await u.click("Graph settings");
            const hide = u.page.getByRole("switch", { name: "Hide overlapping labels" });
            if (!(await hide.isChecked())) await hide.click();
        });
    },

    checks: {
        "the Legend region lists the 'Poster' and 'Finding' layers": async (g) => {
            const legend = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await legend.isVisible());
            const text = await legend.innerText();
            assert.match(text, /Poster/);
            assert.match(text, /Finding/);
        },
        "the Graph settings switches read 'Hide overlapping labels' on and 'Move labels off' on": async (g) => {
            assert.ok(await g.page.getByRole("switch", { name: "Hide overlapping labels" }).isChecked());
            assert.ok(await g.page.getByRole("switch", { name: "Move labels off nodes and edges" }).isChecked());
        },
        "the 'Evidence' card shows only Valjean and his neighbors": async (g) => {
            const facts = await g.session((s) => {
                const near = new Set(["Valjean"]);
                for (const e of s.data.edges()) {
                    if (e.source === "Valjean") near.add(e.target);
                    if (e.target === "Valjean") near.add(e.source);
                }
                return {
                    visible: s.data
                        .nodes({ scope: "visible" })
                        .map((n) => String(n.id))
                        .sort(),
                    expected: [...near].map(String).sort(),
                };
            });
            assert.deepEqual(facts.visible, facts.expected);
        },
        "Valjean is pinned, labels read the name column and the 'Finding' layer colors Valjean and Javert": async (
            g,
        ) => {
            const facts = await g.session((s) => ({
                pinned: [...s.positions.pinned],
                label: s.styles.explain({ node: "Javert" }).merged["node.label"],
                painted: s.data
                    .nodes()
                    .filter((n) => s.styles.explain({ node: n.id }).contributions.some((c) => c.name === "Finding"))
                    .map((n) => String(n.id))
                    .sort(),
            }));
            assert.deepEqual(facts.pinned, ["Valjean"]);
            assert.match(JSON.stringify(facts.label), /Javert/);
            assert.deepEqual(facts.painted, ["Javert", "Valjean"]);
        },
        "the graph note, the Degree run record and the 'Finding tour' with its stop exist": async (g) => {
            const facts = await g.session((s) => ({
                note: s.notes
                    .list()
                    .some((n) => n.text.startsWith("Valjean and Javert") && n.targets.some((t) => t.graph)),
                degree: s.runs.get("degree")?.record.algorithm,
                stops: s.tours.get("Finding tour")?.stops.map((stop) => stop.view),
            }));
            assert.deepEqual(facts, { note: true, degree: "degree", stops: ["Finding"] });
        },
    },

    pending: [],
    knownBugs: [],
};
