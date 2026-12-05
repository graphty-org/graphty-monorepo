/**
 * W318 Interactive Web Exports, Newsroom Embeds and Public Databases: a reporter's sources narrowed
 * to what may be published. Prepared: the name column given the Name role, an "On the record" card,
 * Rita Vance (s02) found and selected,
 * the canvas filtered to her one-hop neighborhood, a tooltip showing each node's kind, the node label
 * taken off the Everything layer and s02 pinned. The walk rests the real pointer on s02 (a tooltip is
 * drawn only on the pointer's path) and shows the legend. A standalone HTML page or embed and a
 * private share link are missing in the app.
 *
 * graphty-element draws a node's tooltip on the canvas (a text plane over the node,
 * graphty-element/src/Node.ts showTooltip), not as an HTML element, so the page has no
 * role="tooltip" for it; the checks read the drawn tooltip from the element, as
 * shared/add-a-tooltip.mjs does. The legend click moves the pointer away, so step 6 rests it on s02
 * again after the legend shows.
 *
 * Data: design/ui/studio/tool/files/sources.graphml (24 nodes, 59 edges; node name, kind, donations,
 * on_record, email).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W318.
 */
import assert from "node:assert/strict";

import { showLegend } from "../prepare-analysis.mjs";
import { bindStyle } from "../prepare-data.mjs";
import { centerNode } from "../steps.mjs";

/**
 * The pointer moved onto the middle of the drawing, where centerNode put the node, and left there.
 * @param u the user's hands
 */
async function restOnCenter(u) {
    const box = await u.page.getByRole("img", { name: "Graph drawing" }).boundingBox();
    await u.page.mouse.move(box.x + box.width / 2 - 20, box.y + box.height / 2);
    await u.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
}

export default {
    id: "W318",
    name: "Interactive Web Exports, Newsroom Embeds and Public Databases",
    data: "design/ui/studio/tool/files/sources.graphml (24 nodes, 59 edges)",

    async prepare(p) {
        await p.openFile("sources.graphml");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [24, 59]);
        await p.session(async (s) => {
            // A GraphML file's nodes are named by a column called "label"; this file keeps its names
            // in "name", so the reader gives that column the Name role, as the Fields control does
            // (graphty/src/workspace/data-place/Fields.tsx). Find and the inspector then call s02
            // Rita Vance.
            await s.data.setRole({ kind: "node", name: "name" }, "label");
            await s.visibility.addCondition({
                effect: "keep",
                name: "On the record",
                rule: { kind: "expression", where: "data.on_record == `true`" },
            });
            const hit = s.find("Rita Vance").records.find((r) => r.kind === "node");
            await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
            await s.visibility.addCondition({
                effect: "keep",
                name: "Neighbors of Rita Vance",
                rule: { kind: "neighborhood", seeds: ["s02"], depth: 1 },
            });
        });
        await bindStyle(p, "node.tooltip", "kind");
        await p.session(async (s) => {
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.label"));
            const encode = Object.fromEntries(Object.entries(own.encode ?? {}).filter(([c]) => c !== "node.label"));
            await s.styles.update(own.id, { set, encode });
            await s.positions.pin(["s02"]);
        });
    },

    async walk(u) {
        await u.step("5. Show a tooltip on hover", async () => {
            // Find puts Rita Vance (s02) in the middle of the drawing, where the pointer goes
            await centerNode(u, "Rita Vance");
            await restOnCenter(u);
        });
        await u.step("6. Show the legend", async () => {
            await showLegend(u);
            // the Legend click took the pointer away: rest it on s02 again, so the checks see its tooltip
            await restOnCenter(u);
        });
    },

    checks: {
        "s02's tooltip reads its kind, person": async (g) =>
            assert.equal(await g.session((s) => s.styles.explain({ node: "s02" }).merged["node.tooltip"]), "person"),
        "the pointer rests on s02": async (g) => assert.equal(await g.session((s) => s.selection.hovered), "s02"),
        "a tooltip saying person is drawn over s02": async (g) => {
            const shown = await g.element((e) => {
                const node = e.graph.getNode("s02");
                return { drawn: node?.tooltip !== undefined, text: node?.tooltipText };
            });
            assert.deepEqual(shown, { drawn: true, text: "person" });
        },
        "no node label is drawn": async (g) => {
            const labels = await g.session((s) =>
                s.data.nodes().map((n) => s.styles.explain({ node: n.id }).merged["node.label"] ?? ""),
            );
            assert.ok(
                labels.every((l) => l === "" || l === null),
                JSON.stringify(labels),
            );
        },
        "the legend shows no node's name": async (g) => {
            const names = await g.session((s) => s.data.nodes().map((n) => n.name));
            const text = await g.page.getByRole("region", { name: "Legend" }).innerText();
            for (const name of names) assert.ok(!text.includes(name), `the legend shows ${name}`);
        },
        "the shown nodes are s02 and its on-the-record neighbors (what Scope 'Shown' exports)": async (g) => {
            const facts = await g.session((s) => {
                const near = new Set(["s02"]);
                for (const e of s.data.edges()) {
                    if (String(e.source) === "s02") near.add(String(e.target));
                    if (String(e.target) === "s02") near.add(String(e.source));
                }
                const want = s.data
                    .nodes()
                    .filter((n) => near.has(String(n.id)) && n.on_record === true)
                    .map((n) => String(n.id))
                    .sort();
                return { shown: [...s.visibility.nodes].map(String).sort(), want };
            });
            assert.ok(facts.want.length > 1);
            assert.deepEqual(facts.shown, facts.want);
        },
        "s02 is pinned": async (g) => assert.ok(await g.session((s) => s.positions.pinned.has("s02"))),
    },

    pending: [
        {
            step: 12,
            action: "Export a standalone interactive HTML page or phone-readable embed",
            reason: "phone-readable-embed (element-only): graphty-element can be embedded but the app exports no HTML page or embed",
        },
        {
            step: 13,
            action: "Private share link",
            reason: "private-share-link (missing): no share links",
        },
    ],
    knownBugs: [],
};
