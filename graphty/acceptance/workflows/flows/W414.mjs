/**
 * W414 Group Comparison of Connectomes in 3D and VR (NeuroCave): ten brain regions at anatomical
 * x, y, z with signed correlation edges for two groups. Prepared: a "Strength above 0.1" card, a
 * "Group G1" card (on) and a "Group G2" card (off), Louvain, edges colored by sign and a saved camera
 * "Axial". While side-by-side linked views are missing, the walk looks at group G2 on the same
 * anatomical positions by switching the cards (sequential, not side by side). Matrix study-folder
 * import and VR are pending.
 *
 * Data: fixtures/connectome.gexf (made by fixtures/make-research-network-files.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W414.
 */
import assert from "node:assert/strict";

import { runFor } from "../prepare-analysis.mjs";
import { bindStyle, look } from "../prepare-data.mjs";
import { filterCard, place, useFilter } from "../steps.mjs";

// the regions' positions in the file
const AT = {
    frontal: [-40, 40, 20],
    parietal: [-35, -40, 45],
    temporal: [-50, -10, -15],
    occipital: [-20, -85, 5],
    insula: [-35, 5, 0],
};
const FILE = Object.fromEntries(
    Object.entries(AT).flatMap(([lobe, [x, y, z]]) => [
        [`L-${lobe}`, [x, y, z]],
        [`R-${lobe}`, [-x, y, z]],
    ]),
);
const G2 = [
    "L-frontal-R-frontal",
    "L-parietal-R-parietal",
    "L-temporal-R-temporal",
    "L-occipital-R-occipital",
    "L-frontal-L-parietal",
    "L-insula-R-insula",
    "L-temporal-L-insula",
].sort();

export default {
    id: "W414",
    name: "Group Comparison of Connectomes in 3D and VR (NeuroCave)",
    data: "fixtures/connectome.gexf (10 regions at anatomical positions, 16 signed edges, 8 per group)",

    async prepare(p) {
        await p.openFile("connectome.gexf");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [10, 16]);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Strength above 0.1",
                rule: { kind: "range", attribute: "data.abs_corr", min: 0.1 },
            });
            for (const group of ["G1", "G2"])
                await s.visibility.addCondition({
                    effect: "keep",
                    name: `Group ${group}`,
                    rule: { kind: "categories", attribute: "data.group", values: [group] },
                });
            await s.visibility.updateCondition(s.visibility.conditions.find((c) => c.name === "Group G2").id, {
                on: false,
            });
        });
        await runFor(p, "louvain", "Louvain");
        await bindStyle(p, "edge.color", "sign");
        await p.session((s) => s.views.save([{ name: "Axial" }]));
    },

    async walk(u) {
        await u.step(
            "3. Interim for side-by-side views: look at group G2 on the same anatomical positions",
            async () => {
                await place(u, "Data");
                await useFilter(u, "Group G1", false);
                await useFilter(u, "Group G2", true);
                // an edge-value card's group name carries no count (#11481); its chip reads "8 of 16, 0 shown"
                await filterCard(u, "Group G1")
                    .getByText(/, 0 shown$/)
                    .waitFor();
            },
        );
    },

    checks: {
        "group G2 shows its 7 edges above 0.1": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .edges()
                        .filter((e) => s.visibility.edges.has(e.id))
                        .map((e) => `${e.source}-${e.target}:${e.group}`)
                        .sort(),
                ),
                G2.map((e) => `${e}:G2`),
            ),
        "every region sits at its anatomical x, y, z from the file": async (g) => {
            const now = await g.session((s) =>
                Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])),
            );
            for (const [id, [x, y, z]] of Object.entries(FILE))
                assert.deepEqual(
                    [now[id]?.x, now[id]?.y, now[id]?.z].map((v) => Math.round(v * 1000) / 1000),
                    [x, y, z],
                    id,
                );
        },
        "edges are colored by sign, two colors": async (g) => {
            const edges = await g.session((s) => s.data.edges());
            const colors = await look(g, "edge", "edge.color");
            const by = {};
            for (const e of edges) {
                by[e.sign] ??= new Set();
                by[e.sign].add(colors[e.id]);
            }
            assert.deepEqual(Object.keys(by).sort(), ["negative", "positive"]);
            for (const set of Object.values(by)) assert.equal(set.size, 1, JSON.stringify(by));
            assert.notEqual([...by.negative][0], [...by.positive][0]);
        },
        "the camera Axial is saved": async (g) => assert.ok(await g.session((s) => s.views.has("Axial"))),
    },

    pending: [
        {
            step: 1,
            action: "Load per-subject matrices, an index of groups and an atlas",
            reason: "missing (data-import): No matrix import; the test opens a prepared group network",
        },
        {
            step: 2,
            action: "Compare the two groups side by side with linked cameras",
            reason: "compare-networks-side-by-side (pending: missing): Missing in the app and graphty-element.",
        },
        {
            step: 4,
            action: "Enter VR",
            reason: "enter-vr-or-ar (pending: no WebXR in the test browser): WebXR has no device in headless Chromium; the command is disabled there ('Not available').",
        },
    ],
    knownBugs: [],
};
