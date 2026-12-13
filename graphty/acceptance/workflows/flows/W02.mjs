/**
 * W02 Visual Exploration - Overview to Detail: a reader moves from the whole graph's shape to one
 * character's neighborhood. Every walkable step is a shared step proven in its own test (zoom,
 * hover, select, inspect, table, find, tooltip, camera view), so the test prepares their combined
 * state and checks it; only the overview minimap is left, pending. The walk is empty.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W02.
 */
import assert from "node:assert/strict";

/**
 * run-an-algorithm's prepared form, in the page: the algorithm started as the app's Analyze Run
 * starts it (graphty/src/workspace/analyze/run.ts), its layers named for it.
 * @param s the workspace element's session
 * @param run the algorithm's key and the app's name for it
 * @returns the run's id
 */
async function runAs(s, run) {
    const { key, name } = run;
    const style = {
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
    };
    return (await s.runs.start(key, {}, { style })).runId;
}

export default {
    id: "W02",
    name: "Visual Exploration - Overview to Detail",
    data: "Sample 'Les Miserables' (77 nodes, 254 edges) from the start page's Samples",

    async prepare(p) {
        await p.openSample("Les Miserables");
        await p.session(async (s) => {
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
        });
        await p.session(runAs, { key: "degree", name: "Degree" });
        await p.session(async (s) => {
            // bind-a-node-style-to-a-column: node size on the Everything node layer by Degree
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const size = s.styles.proposeEncoding({ run: "degree", field: "value", channel: "node.size" });
            if (!size.ok) throw new Error(`no size binding: ${JSON.stringify(size)}`);
            // add-a-tooltip: the tooltip on the same layer reads the name column
            const tip = s.styles.proposeEncoding({ column: { kind: "node", name: "name" }, channel: "node.tooltip" });
            if (!tip.ok) throw new Error(`no tooltip binding: ${JSON.stringify(tip)}`);
            const set = Object.fromEntries(
                Object.entries(own.set ?? {}).filter(([c]) => c !== "node.size" && c !== "node.tooltip"),
            );
            await s.styles.update(own.id, {
                set,
                encode: { ...own.encode, "node.size": size.binding, "node.tooltip": tip.binding },
            });
        });
        await p.session(async (s) => {
            await s.layout.setDimension("3d");
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "degree", min: 2 },
                name: "Degree 2 or more",
            });
            const valjean = s.find("Valjean").records.find((r) => r.kind === "node" && r.name === "Valjean").id;
            await s.selection.apply({ neighborsOf: [valjean], depth: 1 }, "replace", { cause: "user" });
            await s.views.save([{ name: "Valjean close-up" }]);
        });
    },

    // every runnable step of this workflow is a shared step, proven in its own test
    async walk() {},

    checks: {
        "the Valjean neighborhood is selected: Valjean and his neighbors the Degree 2 or more filter shows": async (
            g,
        ) => {
            const { selected, expected } = await g.session((s) => {
                const valjean = s.find("Valjean").records.find((r) => r.kind === "node" && r.name === "Valjean").id;
                const near = new Set([valjean]);
                for (const e of s.data.edges()) {
                    if (e.source === valjean) near.add(e.target);
                    if (e.target === valjean) near.add(e.source);
                }
                const shown = new Set(s.data.nodes({ scope: "visible" }).map((n) => n.id));
                return {
                    selected: [...s.selection.nodes].map(String).sort(),
                    expected: [...near]
                        .filter((id) => shown.has(id))
                        .map(String)
                        .sort(),
                };
            });
            assert.ok(expected.length > 1);
            assert.deepEqual(selected, expected);
        },
        "find gives Javert's node": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s
                        .find("Javert")
                        .records.filter((r) => r.kind === "node")
                        .map((r) => r.name),
                ),
                ["Javert"],
            ),
        "node size follows Degree": async (g) => {
            const [high, low] = await g.session((s) => {
                const result = s.results.get("degree");
                const ranked = s.data
                    .nodes()
                    .map((n) => ({ id: n.id, value: result.node(n.id).value }))
                    .sort((x, y) => y.value - x.value);
                const [top, one] = [ranked[0], ranked.at(-1)];
                const size = (id) => s.styles.explain({ node: id }).merged["node.size"];
                return [size(top.id), size(one.id)];
            });
            assert.ok(high > low, `the highest-degree node is drawn larger: ${high} > ${low}`);
        },
        "the camera view 'Valjean close-up' is saved and opening it moves the camera there": async (g) => {
            const moved = await g.element(async (element) => {
                const s = element.session;
                const saved = s.views.get("Valjean close-up")?.camera;
                if (!saved) return "no view";
                await element.setCameraState({ ...saved, position: { x: 500, y: 500, z: 500 } }, { animate: false });
                await s.views.open("Valjean close-up", { animate: false });
                const now = element.getCameraState();
                return ["x", "y", "z"].every((axis) => Math.abs(now.position[axis] - saved.position[axis]) < 0.01);
            });
            assert.equal(moved, true);
        },
        "the tooltip on the Everything node layer reads the name column": async (g) => {
            const tip = await g.session((s) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                return JSON.stringify(own.encode?.["node.tooltip"] ?? null);
            });
            assert.match(tip, /name/);
        },
        "the graph is drawn in 3D": async (g) => assert.equal(await g.session((s) => s.layout.dimension), "3d"),
    },

    pending: [
        {
            step: 16,
            action: "Show an overview minimap with the viewport rectangle",
            reason: "capability overview-minimap is element-only in the app: graphty-element has a minimap property, but no app control switches it on (no 'minimap' in graphty/src)",
        },
    ],
    knownBugs: [],
};
