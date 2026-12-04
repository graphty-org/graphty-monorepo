/**
 * W154 Patient versus Control Comparison with the Network-Based Statistic: per-edge t-statistics
 * thresholded at t >= 3, the largest surviving component kept, drawn in 3D at the regions' atlas
 * coordinates with edges colored by t. The permutation test and the subject set are missing in the
 * app, so the test proves the thresholded component and its edge table, and walks nothing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W154.
 * Corrections to the plan, from the source:
 * - brain-regions.csv added as a separate source (s.data.import with mode "merge" alone) keeps its
 *   rows apart from the edge list's nodes, so no node carries a label or coordinates. The app's
 *   join screen joins a node table onto the nodes by id (a draft prepared onto the graph, loaded
 *   with a join); that join is the prepared step here. data.import ignores a join choice (issue
 *   #11096), so the join goes through the draft.
 * - "Open a file" reads a CSV edge list as directed until the reader says otherwise; the prepare
 *   sets it undirected.
 * - The threshold card keeps only the ends of the edges it keeps (nodes: "ends"): a component
 *   condition reads the whole graph, not what other cards show (common.json, add-a-filter-card),
 *   so without it every region would stay shown.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { assertAtCoordinates } from "./W152.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A data file's text, found as u.file finds it: fixtures/ first, then the design studio's files.
 * @param name the file's name
 * @returns its text
 */
const textOf = (name) => {
    const own = join(here, "../fixtures", name);
    return readFileSync(existsSync(own) ? own : join(here, "../../../../design/ui/studio/tool/files", name), "utf8");
};

const HOT = ["L01-L02", "L01-L03", "L02-L03", "L03-R03"];

export default {
    id: "W154",
    name: "Patient versus Control Comparison with the Network-Based Statistic",
    data: "fixtures/brain-tstats.csv (34 region pairs with t) and fixtures/brain-regions.csv (12 regions: label, x, y, z, module)",

    async prepare(p) {
        await p.openFile("brain-tstats.csv");
        await p.session(async (s, regions) => {
            await s.config.set({ data: { directed: false } });
            // the region table joined onto the nodes by id, as the app's join screen does
            const file = new File([regions], "brain-regions.csv", { type: "text/csv" });
            const joined = await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" });
            await joined.load({ join: { keys: [{ file: "id", graph: "id" }] } });
            // declare-a-field-role: X, Y, Z, then Keep positions; switch-2d-and-3d
            for (const axis of ["x", "y", "z"]) await s.data.setRole({ kind: "node", name: axis }, axis);
            await s.layout.setDimension("3d");
            await s.layout.set("fixed");
            await s.layout.settle();
            // add-a-filter-card: the primary threshold
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "range", attribute: "data.t", min: 3, nodes: "ends" },
                name: "Primary threshold",
            });
            // run-an-algorithm: components, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
            await s.runs.start(
                "components",
                {},
                {
                    style: {
                        name: "Connected components",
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
            // add-a-filter-card: the largest component
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "member", of: "largest-component" },
                name: "Largest component",
            });
            // bind-an-edge-style-to-a-column: edge color by t on the edge Everything layer
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            const proposal = s.styles.proposeEncoding({ column: { kind: "edge", name: "t" }, channel: "edge.color" });
            if (!proposal.ok) throw new Error(`no edge color by t: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "edge.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "edge.color": proposal.binding } });
        }, textOf("brain-regions.csv"));
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "the shown component is L01, L02, L03 and R03 with the 4 edges of t = 4": async (g) => {
            const shown = await g.session((s) => ({
                nodes: s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .sort(),
                edges: s.data
                    .edges({ scope: "visible" })
                    .map((e) => `${[e.source, e.target].sort().join("-")} ${e.t}`)
                    .sort(),
            }));
            assert.deepEqual(shown, { nodes: ["L01", "L02", "L03", "R03"], edges: HOT.map((pair) => `${pair} 4`) });
        },
        "the shown regions carry their labels from brain-regions.csv": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .map((n) => [String(n.id), n.label])
                        .sort(),
                ),
                [
                    ["L01", "L region 1"],
                    ["L02", "L region 2"],
                    ["L03", "L region 3"],
                    ["R03", "R region 3"],
                ],
            ),
        "the drawing is 3D with the shown regions at their x, y, z, up to one scale": async (g) => {
            assert.equal(await g.session((s) => s.layout.dimension), "3d");
            await assertAtCoordinates(g, "visible");
        },
        "the legend shows edge color by t": async (g) => {
            assert.ok(await g.page.getByRole("region", { name: "Legend" }).isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b.field?.path ?? null)}`),
            );
            assert.ok(
                blocks.some((b) => /^edge\.color "(data\.)?t"$/.test(b)),
                blocks.join("; "),
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Load per-subject matrices and a design matrix with a contrast",
            reason: "pending: missing (shared step load-a-graph-set): no per-subject graph sets",
        },
        {
            step: 2,
            action: "Threshold per-edge t-statistics, run 5,000 permutations, read the component p-value",
            reason: "pending: missing (shared step compare-networks-side-by-side): no permutation statistics in the app or packages",
        },
    ],
    knownBugs: [],
};
