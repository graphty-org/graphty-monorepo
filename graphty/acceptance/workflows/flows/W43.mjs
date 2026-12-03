/**
 * W43 Laying Out, Styling and Reading a Network Figure: Les Miserables as a figure: size by Degree
 * (10 to 150), a seeded ForceAtlas2 layout, color by Louvain group, edge width by shared chapters,
 * labels on the characters of Degree 10 or more, a card keeping the strong ties, a saved camera and
 * the legend. Every runnable step is a shared step, so the prepare builds it and the walk shows the
 * legend.
 *
 * Against the plan: its "Big labels" layer sets node.label to "name", which would print the word
 * "name" on every node it paints; the layer here binds the label to the name column instead, which
 * is what a label of each character's name means.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W43.
 */
import assert from "node:assert/strict";

import { legend } from "../steps.mjs";

/**
 * Runs in the page: each node's Degree and Louvain group, and its drawn size, color and label.
 * @param s the session
 * @returns one row per node
 */
function looks(s) {
    const louvain = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "louvain").id;
    return s.data.nodes().map((n) => {
        const merged = s.styles.explain({ node: n.id }).merged;
        const c = merged["node.color"];
        return {
            id: n.id,
            degree: s.results.get("degree").node(n.id).value,
            group: s.results.get(louvain).node(n.id).group,
            size: merged["node.size"] ?? null,
            color: c && typeof c === "object" && "hex" in c ? c.hex : (c ?? null),
            name: n.name,
            label: merged["node.label"] ?? null,
        };
    });
}

export default {
    id: "W43",
    name: "Laying Out, Styling and Reading a Network Figure",
    data: "Sample: Les Miserables (77 nodes, 254 edges; edge column shared_chapters)",

    async prepare(p) {
        await p.openSample("Les Miserables");
        await p.session(async (s) => {
            const style = (name) => ({
                name,
                groups: "layers",
                groupName: ({ rank, taken }) => {
                    let n = rank;
                    while (taken.includes(`Group ${n}`)) n += 1;
                    return `Group ${n}`;
                },
                groupPalettes: s.catalog
                    .palettes()
                    .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                    .map((palette) => palette.id),
            });
            const bind = async (target, spec) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                const proposal = s.styles.proposeEncoding(spec);
                if (!proposal.ok) throw new Error(`no ${spec.channel} binding: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== spec.channel));
                await s.styles.update(own.id, { set, encode: { ...own.encode, [spec.channel]: proposal.binding } });
            };
            // run-an-algorithm: Degree; bind-a-node-style-to-a-column: size by it, 10 to 150
            const degree = s.runs.start("degree", {}, { style: style("Degree") });
            await degree;
            await bind("node", { run: degree.id, field: "value", channel: "node.size", range: [10, 150] });
            // apply-a-layout: force, ForceAtlas2, the app's starting seed
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
            // run-an-algorithm: Louvain, seeded; color by its groups
            const louvain = s.runs.start("louvain", {}, { seed: 1, style: style("Louvain") });
            await louvain;
            await bind("node", { run: louvain.id, field: "group", channel: "node.color" });
            // bind-an-edge-style-to-a-column: edge width by shared chapters
            await bind("edge", { column: { kind: "edge", name: "shared_chapters" }, channel: "edge.width" });
            // add-a-style-layer-with-a-condition: names on the characters of Degree 10 or more
            const label = s.styles.proposeEncoding({ column: { kind: "node", name: "name" }, channel: "node.label" });
            if (!label.ok) throw new Error(`no label binding for name: ${JSON.stringify(label)}`);
            await s.styles.add({
                name: "Big labels",
                target: "node",
                selector: { match: "expression", where: `${s.results.path(degree.id)} >= \`10\`` },
                encode: { "node.label": label.binding },
            });
            // add-a-filter-card: the ties of two or more shared chapters
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "edges", where: "data.shared_chapters >= `2`" },
                name: "Strong ties",
            });
            // save-and-open-a-camera-view: Figure
            await s.views.save([{ name: "Figure" }]);
        });
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
    },

    checks: {
        "node size grows with Degree, from 10 to 150": async (g) => {
            const rows = await g.session(looks);
            assert.deepEqual(
                rows.filter((r) => r.size === null).map((r) => r.id),
                [],
                "every node has a size",
            );
            const sorted = [...rows].sort((a, b) => a.degree - b.degree);
            for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].size >= sorted[i - 1].size, sorted[i].id);
            for (const r of rows) assert.ok(r.size >= 10 && r.size <= 150, `${r.id}: ${r.size}`);
        },
        "nodes are drawn in one color per Louvain group": async (g) => {
            const rows = await g.session(looks);
            assert.deepEqual(
                rows.filter((r) => r.color === null).map((r) => r.id),
                [],
                "every node has a color",
            );
            const byGroup = {};
            for (const r of rows) {
                byGroup[r.group] ??= new Set();
                byGroup[r.group].add(r.color);
            }
            for (const [group, set] of Object.entries(byGroup)) assert.equal(set.size, 1, `group ${group}`);
            assert.equal(new Set(Object.values(byGroup).map((set) => [...set][0])).size, Object.keys(byGroup).length);
        },
        "edge width grows with shared chapters": async (g) => {
            const [widths, edges] = [await g.edgeLook("edge.width"), await g.edges()];
            assert.deepEqual(
                Object.keys(widths).filter((id) => widths[id] === null),
                [],
                "every edge has a width",
            );
            const sorted = [...edges].sort((a, b) => a.shared_chapters - b.shared_chapters);
            assert.ok(new Set(sorted.map((e) => widths[e.id])).size > 1, "widths vary");
            for (let i = 1; i < sorted.length; i++)
                assert.ok(widths[sorted[i].id] >= widths[sorted[i - 1].id], sorted[i].id);
        },
        "names are drawn exactly on the characters of Degree 10 or more": async (g) => {
            const rows = await g.session(looks);
            for (const r of rows) {
                if (r.degree >= 10) assert.equal(r.label, r.name, `${r.id} is labeled with its name`);
                else assert.ok(r.label === null || r.label === "", `${r.id} has no label: ${r.label}`);
            }
        },
        "every shown tie has two or more shared chapters": async (g) => {
            const shown = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => e.shared_chapters));
            assert.ok(shown.length > 0);
            assert.deepEqual(
                shown.filter((v) => v < 2),
                [],
            );
        },
        "the Figure camera is saved and opening it restores its camera": async (g) => {
            const facts = await g.element(async (element) => {
                const s = element.session;
                const saved = s.views.get("Figure").camera;
                // move the camera away first, so opening the view has something to restore
                const at = element.getCameraState().position;
                await element.setCameraPosition({ x: at.x + 50, y: at.y + 30, z: at.z }, { animate: false });
                const away = element.getCameraState();
                await s.views.open("Figure", { animate: false });
                return { saved, away, now: element.getCameraState() };
            });
            assert.ok(
                Math.abs(facts.away.position.x - facts.saved.position.x) > 1,
                `the camera moved away first: ${JSON.stringify(facts.away.position)}`,
            );
            for (const part of ["position", "target"])
                for (const axis of ["x", "y", "z"])
                    assert.ok(Math.abs(facts.now[part][axis] - facts.saved[part][axis]) < 0.01, `${part}.${axis}`);
        },
        "a seeded re-apply of the layout gives the same positions": async (g) => {
            const { before, after } = await g.session(async (s) => {
                const read = () =>
                    s.data.nodes().map((n) => {
                        const at = s.positions.get(n.id);
                        return [Math.round(at.x * 1000), Math.round(at.y * 1000), Math.round(at.z * 1000)];
                    });
                const first = read();
                await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
                await s.layout.settle();
                return { before: first, after: read() };
            });
            assert.deepEqual(after, before);
        },
        "the run records name Degree and Louvain": async (g) =>
            assert.deepEqual(await g.session((s) => s.runs.list().map((r) => s.runs.get(r.id).record.algorithm)), [
                "degree",
                "louvain",
            ]),
        "the legend is shown": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            assert.doesNotMatch(await region.innerText(), /No styles/);
        },
    },

    pending: [
        {
            step: 14,
            action: "Show where the drawing disagrees with the partition",
            reason: "missing: no measure of agreement between the drawing and a partition, and no highlight of misplaced nodes",
        },
    ],
    knownBugs: [],
};
