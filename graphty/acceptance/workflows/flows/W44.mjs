/**
 * W44 Simulating Spreading on a Network: only the seed-picking and state-coloring steps run today.
 * On the food bank volunteers, Degree is measured, the three most connected people are selected as
 * seeds, and nodes are colored by "trained" (yes or no), which stands in for an infection state
 * column since no contact-network sample carries one. Every runnable step is a shared step, so the
 * walk is empty and the test is the prepared state plus the plan's deliverable check; the spreading
 * simulations, their replay and the null comparison are pending.
 *
 * Against the plan: the app's Run of Degree adds a layer that paints node color above the
 * Everything layer, so the trained binding written into Everything would not show; the prepare
 * switches that layer off, as a reader would.
 *
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W44.
 */
import assert from "node:assert/strict";

export default {
    id: "W44",
    name: "Simulating Spreading on a Network",
    data: "design/ui/studio/tool/files/volunteers.graphml (24 nodes, 63 undirected edges; node columns name, role, hours, trained)",

    async prepare(p) {
        await p.openFile("volunteers.graphml");
        await p.session(async (s) => {
            // run-an-algorithm: Degree, with the style the app's Run passes
            const degree = s.runs.start("degree", {}, { style: { name: "Degree", groups: "layers" } });
            await degree;
            // select-nodes-on-the-canvas: the three highest-Degree people, read from the result
            const top = s.data
                .nodes()
                .map((n) => n.id)
                .sort(
                    (a, b) =>
                        s.results.get(degree.id).node(b).value - s.results.get(degree.id).node(a).value ||
                        a.localeCompare(b),
                )
                .slice(0, 3);
            await s.selection.apply({ nodes: top }, "replace", { cause: "user" });
            // the Degree run's own layer paints node color above the Everything layer (the app's Run
            // suggests it), so the reader switches it off for the binding to show
            for (const id of s.runs.layers(degree.id)?.present ?? []) await s.styles.update(id, { enabled: false });
            // bind-a-node-style-to-a-column: node color by trained, into the Everything node layer
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "node", name: "trained" },
                channel: "node.color",
            });
            if (!proposal.ok) throw new Error(`no color binding for trained: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
        });
    },

    // every runnable step of this workflow is a shared step, prepared above
    async walk() {},

    checks: {
        "the selection is three of the most connected people: none left out has a higher Degree": async (g) => {
            const { selected, others } = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "degree");
                const value = (id) => s.results.get(run.id).node(id).value;
                const chosen = new Set(s.selection.nodes);
                return {
                    selected: [...chosen].map((id) => value(id)),
                    others: s.data
                        .nodes()
                        .filter((n) => !chosen.has(n.id))
                        .map((n) => value(n.id)),
                };
            });
            assert.equal(selected.length, 3);
            assert.ok(
                Math.min(...selected) >= Math.max(...others),
                `selected ${selected}, others up to ${Math.max(...others)}`,
            );
        },
        "nodes are drawn in two colors, one for trained and one for not": async (g) => {
            const [colors, nodes] = [await g.nodeLook("node.color"), await g.nodes()];
            assert.deepEqual(
                Object.keys(colors).filter((id) => colors[id] === null),
                [],
                "every node has a color",
            );
            const byState = {};
            for (const n of nodes) {
                const state = String(n.trained);
                byState[state] ??= new Set();
                byState[state].add(colors[n.id]);
            }
            assert.deepEqual(Object.keys(byState).sort(), ["false", "true"]);
            assert.equal(byState.true.size, 1);
            assert.equal(byState.false.size, 1);
            assert.notEqual([...byState.true][0], [...byState.false][0]);
        },
        "every node carries its Degree value": async (g) => {
            const missing = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "degree");
                return s.data
                    .nodes()
                    .filter((n) => typeof s.results.get(run.id).node(n.id)?.value !== "number")
                    .map((n) => n.id);
            });
            assert.deepEqual(missing, []);
        },
    },

    pending: [
        {
            step: 4,
            action: "Choose a spreading process and parameters; run many seeded simulations",
            reason: "missing: no spreading simulation (SIR, SIS, cascade) in the app or packages",
        },
        {
            step: 5,
            action: "Replay one run on the canvas over time",
            reason: "missing: no simulation output to replay on the canvas",
        },
        {
            step: 6,
            action: "Compare against a degree-preserving null",
            reason: "pending shared step generate-a-null-ensemble (missing: no null of the loaded graph)",
        },
    ],
    knownBugs: [],
};
