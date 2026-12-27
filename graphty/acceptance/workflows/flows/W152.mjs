/**
 * W152 From a Matrix and Atlas Coordinates to a 3D Ball-and-Stick Brain Figure: a brain network
 * with nodes at atlas coordinates, in 3D, thresholded to its strong edges, colored by module, sized
 * by a value, with edge width and color by weight and two saved cameras. The network is a project
 * fixture (fixtures/build-brain-ecology-projects.mjs); everything else is prepared through
 * graphty-element, and the checks read the figure back.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W152.
 * Mismatch with the plan: its step 1 is runnable, but only in a second fresh page that opens
 * brain-matrix.net (a Pajek *Matrix file) through the open-a-graph-file shared step, and a workflow
 * test has one page and one base open. It is listed as pending until open-a-graph-file gains a
 * brain-matrix.net case; the fixture fixtures/brain-matrix.net is in place for it.
 */
import assert from "node:assert/strict";

/**
 * Binds a channel on the Everything layer of nodes or edges, as the Style panel does
 * (graphty/src/workspace/style/row.ts): the binding replaces the layer's literal on that channel.
 * @param p the prepared-state helpers
 * @param target "node" or "edge"
 * @param channel the channel ("node.color")
 * @param column the column bound
 * @returns settles once the layer is updated
 */
const bind = (p, target, channel, column) =>
    p.session(
        async (s, [target, channel, column]) => {
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
            const proposal = s.styles.proposeEncoding({ column: { kind: target, name: column }, channel });
            if (!proposal.ok) throw new Error(`no ${channel} binding by ${column}: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
            await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
        },
        [target, channel, column],
    );

/**
 * Asserts that every node is drawn at its x, y and z columns up to one scale and one offset (a
 * least-squares fit over the drawn axes, then a per-node tolerance), as Keep positions with X, Y and
 * Z roles draws them; a 2D drawing is fit on x and y. Several brain-network workflows share this
 * check.
 * @param g the readers
 * @param scope "all" for every node, or "visible" for the shown ones
 * @returns settles once checked
 */
export async function assertAtCoordinates(g, scope = "all") {
    const { dimension, rows } = await g.session(
        (s, scope) => ({
            dimension: s.layout.dimension,
            rows: s.data.nodes({ scope }).map((n) => ({ id: n.id, data: [n.x, n.y, n.z], at: s.positions.get(n.id) })),
        }),
        scope,
    );
    assert.ok(rows.length > 1, `nodes to place: ${rows.length}`);
    const axes = dimension === "3d" ? [0, 1, 2] : [0, 1];
    const mean = (pick) => [0, 1, 2].map((k) => rows.reduce((t, r) => t + pick(r)[k], 0) / rows.length);
    const at = (r) => [r.at.x, r.at.y, r.at.z];
    const md = mean((r) => r.data);
    const ma = mean(at);
    let num = 0;
    let den = 0;
    for (const r of rows)
        for (const k of axes) {
            num += (at(r)[k] - ma[k]) * (r.data[k] - md[k]);
            den += (r.data[k] - md[k]) ** 2;
        }
    const scale = num / den;
    assert.ok(scale > 0, `positions grow with the coordinates (scale ${scale})`);
    for (const r of rows)
        for (const k of axes) {
            const want = ma[k] + scale * (r.data[k] - md[k]);
            assert.ok(
                Math.abs(at(r)[k] - want) < 1e-3 * Math.max(1, Math.abs(scale) * 100),
                `${r.id} axis ${k}: ${at(r)[k]} is ${want}`,
            );
        }
}

export default {
    id: "W152",
    name: "From a Matrix and Atlas Coordinates to a 3D Ball-and-Stick Brain Figure",
    data: "fixtures/brain-network.graphty.json (brain-regions.csv and brain-edges.csv, built by fixtures/build-brain-ecology-projects.mjs)",

    async prepare(p) {
        await p.openProject("brain-network.graphty.json");
        const facts = await p.session((s) => ({
            size: [s.data.nodes().length, s.data.edges().length],
            layers: ["Everything", "Hovered", "Selected", "Pinned"].filter((n) =>
                s.styles.list().some((l) => l.name === n),
            ),
        }));
        assert.deepEqual(
            facts,
            { size: [12, 34], layers: ["Everything", "Hovered", "Selected", "Pinned"] },
            "the fixture is what its builder makes",
        );
        await p.session(async (s) => {
            // switch-2d-and-3d
            await s.layout.setDimension("3d");
            // add-a-filter-card: the strong edges only
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "range", attribute: "data.weight", min: 0.5 },
                name: "Strong edges",
            });
        });
        // bind-a-node-style-to-a-column and bind-an-edge-style-to-a-column
        await bind(p, "node", "node.color", "module");
        await bind(p, "node", "node.size", "value");
        await bind(p, "edge", "edge.width", "weight");
        await bind(p, "edge", "edge.color", "weight");
        // save-and-open-a-camera-view: the opening camera as "Lateral", the opposite side as "Medial"
        await p.element(async (element) => {
            const camera = element.getCameraState();
            const t = camera.target;
            const across = {
                ...camera,
                position: {
                    x: 2 * t.x - camera.position.x,
                    y: camera.position.y,
                    z: 2 * t.z - camera.position.z,
                },
            };
            await element.session.views.save([{ name: "Lateral", camera }]);
            await element.session.views.save([{ name: "Medial", camera: across }]);
        });
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "the graph is drawn in 3D with every node at its x, y, z, up to one scale": async (g) => {
            assert.equal(await g.session((s) => s.layout.dimension), "3d");
            await assertAtCoordinates(g);
        },
        "the Strong edges card shows the 6 edges of weight 0.9, all drawn equally wide": async (g) => {
            const shown = await g.session((s) =>
                s.data.edges({ scope: "visible" }).map((e) => ({
                    weight: e.weight,
                    width: JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.width"]),
                })),
            );
            assert.equal(shown.length, 6);
            assert.ok(shown.every((e) => e.weight === 0.9));
            assert.equal(new Set(shown.map((e) => e.width)).size, 1, JSON.stringify(shown));
        },
        "nodes are one color per module, and larger as their value rises": async (g) => {
            const rows = await g.session((s) =>
                s.data.nodes().map((n) => {
                    const merged = s.styles.explain({ node: n.id }).merged;
                    return {
                        module: n.module,
                        value: n.value,
                        color: JSON.stringify(merged["node.color"]),
                        size: Number(merged["node.size"]),
                    };
                }),
            );
            const byModule = {};
            for (const r of rows) byModule[r.module] = (byModule[r.module] ?? new Set()).add(r.color);
            assert.deepEqual(Object.keys(byModule).sort(), ["A", "B", "C"]);
            for (const [m, colors] of Object.entries(byModule))
                assert.equal(colors.size, 1, `module ${m} has one color`);
            assert.equal(new Set(Object.values(byModule).map((c) => [...c][0])).size, 3, "three different colors");
            const sorted = rows.toSorted((a, b) => a.value - b.value);
            for (let i = 1; i < sorted.length; i++)
                assert.ok(sorted[i].size >= sorted[i - 1].size, JSON.stringify(sorted));
            assert.ok(sorted.at(-1).size > sorted[0].size, "sizes vary with value");
        },
        "the views Lateral and Medial are saved": async (g) =>
            assert.deepEqual(await g.session((s) => ["Lateral", "Medial"].filter((n) => s.views.has(n))), [
                "Lateral",
                "Medial",
            ]),
        "the legend shows node color and size and edge width and color": async (g) => {
            assert.ok(await g.page.getByRole("region", { name: "Legend" }).isVisible(), "the Legend region is visible");
            const channels = await g.session((s) => s.styles.legend().map((b) => b.channel));
            for (const c of ["node.color", "node.size", "edge.width", "edge.color"])
                assert.ok(channels.includes(c), `${c} in ${JSON.stringify(channels)}`);
        },
    },

    pending: [
        {
            step: 1,
            action: "Load the connectivity matrix as edges (in node-file order)",
            reason: "the plan opens brain-matrix.net in a second fresh page (it would replace the prepared project), and a workflow test has one page; the open-a-graph-file shared test has no brain-matrix.net case yet, so the 68-arc check is not proven anywhere",
        },
        {
            step: 2,
            action: "Show a translucent brain surface (ICBM152 or Colin27) around the nodes",
            reason: "missing: capability anatomical-context-mesh; no context mesh; 3D models load only as node shapes",
        },
    ],
    knownBugs: [],
};
