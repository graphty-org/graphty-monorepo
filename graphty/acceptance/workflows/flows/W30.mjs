/**
 * W30 Statistical Inference on Networks -- QAP, ERGM and SAOM: the network view and the tables a
 * statistician exports to R or statnet, checked against what the app shows. The inference itself
 * (mixing matrix, permutation tests) is missing in the app, so the test proves only the handoff state.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W30.
 */
import assert from "node:assert/strict";

import { canvasTool } from "../steps.mjs";

export default {
    id: "W30",
    name: "Statistical Inference on Networks -- QAP, ERGM and SAOM",
    data: "Sample 'Florentine families' (15 nodes, 20 edges)",

    async prepare(p) {
        await p.openSample("Florentine families");
        // run-an-algorithm: Degree, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
        await p.session(async (s) => {
            await s.runs.start(
                "degree",
                {},
                {
                    style: {
                        name: "Degree",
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
                    },
                },
            );
        });
        // bind-a-node-style-to-a-column: node color on the Everything node layer by the Degree result,
        // written into that layer as the Style panel does (graphty/src/workspace/style/row.ts). The
        // element's own "Node defaults" layer also matches everything and refuses changes, so the
        // layer is the one the Style layers tree shows as Everything.
        await p.session(async (s) => {
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({ run: "degree", field: "value", channel: "node.color" });
            if (!proposal.ok) throw new Error(`no color binding for the Degree result: ${JSON.stringify(proposal)}`);
            // one layer writes a channel one way: the binding replaces the layer's literal color
            const set = Object.fromEntries(
                Object.entries(own.set ?? {}).filter(([channel]) => channel !== "node.color"),
            );
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
        });
    },

    async walk(u) {
        // the legend is app state: layers set through the element do not open it, so the user opens it
        await u.step("6. Show the legend", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    checks: {
        "the Legend region lists the node color by Degree": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const legend = await region.innerText();
            assert.doesNotMatch(legend, /No styles/);
            assert.ok(legend.includes(": Degree"), `the Legend lists the Degree color: ${legend}`);
        },
        "the legend shows node color by the Degree result": async (g) => {
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.color" && b.path.includes("degree")),
                `a node color block by the Degree result, in ${JSON.stringify(blocks)}`,
            );
        },
        "the graph is 15 nodes and 20 edges, undirected": async (g) =>
            assert.deepEqual(
                await g.session((s) => {
                    const st = s.data.statistics({ scope: "all" });
                    return [st.nodeCount, st.edgeCount, st.directedness];
                }),
                [15, 20, "undirected"],
            ),
        "the Degree run finished with a value on every node": async (g) => {
            const { status, missing } = await g.session((s) => {
                const result = s.results.get("degree");
                return {
                    status: s.runs.get("degree")?.status,
                    missing: s.data
                        .nodes()
                        .filter((n) => typeof result?.node(n.id)?.value !== "number")
                        .map((n) => n.id),
                };
            });
            assert.equal(status, "succeeded");
            assert.deepEqual(missing, []);
        },
        "nodes of different degree are drawn in different colors": async (g) => {
            const byDegree = await g.session((s) => {
                const result = s.results.get("degree");
                const out = {};
                for (const n of s.data.nodes()) {
                    const color = s.styles.explain({ node: n.id }).merged["node.color"];
                    const degree = result.node(n.id).value;
                    out[degree] ??= new Set();
                    out[degree].add(JSON.stringify(color));
                }
                return Object.entries(out).map(([degree, colors]) => [Number(degree), [...colors]]);
            });
            for (const [degree, colors] of byDegree)
                assert.equal(colors.length, 1, `every node of degree ${degree} shares one color`);
            assert.equal(
                new Set(byDegree.map(([, colors]) => colors[0])).size,
                byDegree.length,
                "each degree has its own color",
            );
        },
    },

    pending: [
        {
            step: 7,
            action: "Compute a mixing matrix, EI index or assortativity",
            reason: "capability homophily-mixing is missing in the app: no homophily measures",
        },
        {
            step: 8,
            action: "Run CUG, QAP or MRQAP permutation tests",
            reason: "capability permutation-tests is missing in the app: no permutation tests",
        },
    ],
    knownBugs: [],
};
