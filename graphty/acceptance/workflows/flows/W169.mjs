/**
 * W169 Qualitative Network Models and Press Perturbations: a signed digraph with negative links in
 * red ending in a tee and positive links ending in an arrow, a simulated removal of N2, and a
 * validation note on N3. Press perturbations over many signed community matrices are missing in
 * the app; removal is the nearest it offers. The test walks nothing and checks the prepared state.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W169.
 */
import assert from "node:assert/strict";

const RED = "#D32F2F";

export default {
    id: "W169",
    name: "Qualitative Network Models and Press Perturbations",
    data: "fixtures/signed-digraph.csv (9 directed links with sign, over N1-N6, two self-limiting loops)",

    async prepare(p) {
        await p.openFile("signed-digraph.csv");
        await p.session(async (s, red) => {
            // load-tables-with-column-roles: From and To guessed; directed
            await s.config.set({ data: { directed: true } });
            // add-a-style-layer-with-a-condition, twice
            await s.styles.add({
                name: "Negative",
                target: "edge",
                selector: { match: "rule", where: { kind: "range", attribute: "data.sign", max: -1 } },
                set: { "edge.color": red, "edge.arrowHead": "tee" },
            });
            await s.styles.add({
                name: "Positive",
                target: "edge",
                selector: { match: "rule", where: { kind: "range", attribute: "data.sign", min: 1 } },
                set: { "edge.arrowHead": "normal" },
            });
            // select-nodes-on-the-canvas, then simulate-removing-nodes
            await s.selection.apply({ nodes: ["N2"] }, "replace", { cause: "user" });
            await s.runs.start("removal-impact", { nodes: ["N2"] });
            // add-a-note
            s.notes.add({
                text: "Observed: N3 rises after pressing N2",
                tags: ["validation"],
                targets: [{ node: "N3" }],
            });
        }, RED);
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "the Negative and Positive layers are in place": async (g) => {
            const names = await g.session((s) => s.styles.list().map((l) => l.name));
            assert.ok(names.includes("Negative") && names.includes("Positive"), JSON.stringify(names));
        },
        "exactly the 5 negative links are red, ending in a tee; the positive ones end in an arrow": async (g) => {
            const rows = await g.session((s) =>
                s.data.edges().map((e) => {
                    const merged = s.styles.explain({ edge: e.id }).merged;
                    return {
                        sign: e.sign,
                        red: JSON.stringify(merged["edge.color"] ?? null)
                            .toUpperCase()
                            .includes("#D32F2F"),
                        arrow: merged["edge.arrowHead"],
                    };
                }),
            );
            assert.equal(rows.filter((r) => r.red).length, 5, JSON.stringify(rows));
            assert.ok(
                rows.every((r) => r.red === (r.sign === -1)),
                JSON.stringify(rows),
            );
            assert.ok(
                rows.every((r) => r.arrow === (r.sign === -1 ? "tee" : "normal")),
                JSON.stringify(rows),
            );
        },
        "the legend lists both layers": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const text = await region.innerText();
            assert.ok(text.includes("Negative") && text.includes("Positive"), text);
        },
        "removing N2 splits the model and cuts N1 and N3 off": async (g) => {
            const impact = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "removal-impact");
                const result = s.results.get(run.id);
                return {
                    before: result.graph.componentsBefore,
                    after: result.graph.componentsAfter,
                    cutOff: s.data
                        .nodes()
                        .filter((n) => result.node(n.id)?.in === true)
                        .map((n) => String(n.id))
                        .sort(),
                };
            });
            assert.deepEqual(impact, { before: 1, after: 2, cutOff: ["N1", "N3"] });
        },
        "the validation note is on N3": async (g) => {
            const notes = await g.session((s) =>
                s.notes.list().map((n) => ({ text: n.text, tags: n.tags, targets: n.targets })),
            );
            assert.ok(
                notes.some(
                    (n) =>
                        n.text.startsWith("Observed") &&
                        n.tags?.includes("validation") &&
                        n.targets.some((t) => t.node === "N3"),
                ),
                JSON.stringify(notes),
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Simulate 1,000 signed community matrices and read the share of positive and negative outcomes",
            reason: "missing: capability perturbation-simulation; no press perturbation simulation",
        },
    ],
    knownBugs: [],
};
