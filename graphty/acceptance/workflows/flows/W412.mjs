/**
 * W412 Candidate-Gene Prioritization in VR (VRNetzer): the yeast galactose interactome with a gene
 * list (3 seeds, 4 candidates) joined onto it by gene name, laid out with ForceAtlas2, the listed
 * genes selected and kept by a "Seeds and candidates" card, Connected components run and a note on
 * the lead candidate GAL1 (node YBR020W). Every runnable step is a shared step, so the walk is empty.
 * Entering and leaving VR are pending (headless Chromium has no WebXR device), and ranking by random
 * walk with restart is missing in the app.
 *
 * Data: design/ui/studio/tool/files/yeast-galactose.graphml (331 nodes, 361 edges) and
 * fixtures/yeast-gene-lists.csv (made by fixtures/make-research-network-files.mjs; 6 of its 7 names
 * match a gene, NOTAGENE matches none).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W412.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { runFor } from "../prepare-analysis.mjs";
import { applyLayout, fixturePath } from "../prepare-data.mjs";

const LISTED = { GAL4: "seed", GAL80: "seed", GAL3: "seed", GAL1: "candidate", GAL7: "candidate", GAL10: "candidate" };

// the join screen's report, read in the prepare
let report = null;

export default {
    id: "W412",
    name: "Candidate-Gene Prioritization in VR (VRNetzer)",
    data: "design/ui/studio/tool/files/yeast-galactose.graphml (331 nodes, 361 edges) and fixtures/yeast-gene-lists.csv",

    async prepare(p) {
        await p.openFile("yeast-galactose.graphml");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [331, 361]);
        // join-columns-onto-nodes: the list column joined onto the genes whose name matches
        report = await p.session(
            async (s, text) => {
                const draft = await s.data.prepare(
                    { config: { file: new File([text], "yeast-gene-lists.csv") }, name: "yeast-gene-lists.csv" },
                    { onto: "graph", guess: "values" },
                );
                const join = { keys: [{ file: "name", graph: "data.name" }], columns: ["list"] };
                const r = structuredClone(draft.joinReport(join));
                await draft.load({ join });
                return { matched: r.matched, notInGraph: r.notInGraph };
            },
            readFileSync(fixturePath("yeast-gene-lists.csv"), "utf8"),
        );
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await p.session(async (s) => {
            const listed = { kind: "categories", attribute: "data.list", values: ["seed", "candidate"] };
            await s.selection.apply(
                { scope: { define: { kind: "rule", where: listed, reading: "clipped" } } },
                "replace",
                {
                    cause: "user",
                },
            );
            await s.visibility.addCondition({ effect: "keep", name: "Seeds and candidates", rule: listed });
        });
        await runFor(p, "components", "Connected components");
        await p.session(async (s) => {
            await s.notes.add({ text: "Lead candidate: GAL1", targets: [{ node: "YBR020W" }] });
        });
    },

    async walk() {
        // every runnable step of this workflow is a shared step, prepared above
    },

    checks: {
        "the join matched 6 of the 7 listed names": () =>
            assert.deepEqual([report.matched, report.notInGraph], [6, 1], JSON.stringify(report)),
        "the six matched genes carry their list, seed or candidate": async (g) => {
            const lists = await g.session((s) =>
                Object.fromEntries(
                    s.data
                        .nodes()
                        .filter((n) => n.list)
                        .map((n) => [n.name, n.list]),
                ),
            );
            assert.deepEqual(lists, LISTED);
        },
        "the six listed genes are selected and are all the card keeps": async (g) => {
            const facts = await g.session((s) => {
                const name = (id) => s.data.nodes().find((n) => String(n.id) === String(id))?.name;
                return {
                    selected: [...s.selection.nodes].map((x) => name(x)).sort(),
                    shown: [...s.visibility.nodes].map((x) => name(x)).sort(),
                };
            });
            const want = Object.keys(LISTED).sort();
            assert.deepEqual(facts, { selected: want, shown: want });
        },
        "Connected components gives each listed gene its component": async (g) => {
            const groups = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "components");
                const result = s.results.get(run.id);
                return s.data
                    .nodes()
                    .filter((n) => n.list)
                    .map((n) => result.node(n.id)?.group ?? result.node(n.id)?.component ?? null);
            });
            assert.equal(groups.length, 6);
            assert.ok(
                groups.every((v) => v !== null && v !== undefined),
                JSON.stringify(groups),
            );
        },
        "the note on GAL1 is there": async (g) => {
            const notes = await g.session((s) =>
                s.notes.list().map((n) => ({ text: n.text, on: n.targets.some((t) => t.node === "YBR020W") })),
            );
            assert.deepEqual(notes, [{ text: "Lead candidate: GAL1", on: true }]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Enter VR",
            reason: "enter-vr-or-ar (pending: no WebXR in the test browser): WebXR has no device in headless Chromium; the command is disabled there ('Not available').",
        },
        {
            step: 2,
            action: "Rank candidates by random walk with restart from the module",
            reason: "missing (computed-attributes): No random walk with restart in the Analyze catalog",
        },
    ],
    knownBugs: [],
};
