/**
 * W172 Animal Social and Contact Networks: a dolphin association network for January to June,
 * colored by sex and sized by Degree, with Degree, Eigenvector, Clustering coefficient and Louvain.
 * Null-network tests are missing in the app, so the test walks nothing and checks the prepared
 * network.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W172.
 * Corrections to the plan, from the source: dolphins.csv added as a separate source (mode "merge"
 * alone) keeps its rows apart from the association list's dolphins, so none would carry its sex;
 * the app's join screen joins it onto the nodes by id (a draft prepared onto the graph, loaded
 * with the join), which is the prepared step here. The time
 * window never hides anything (graphty-element/src/session/visibility/VisibilityApi.ts), so the
 * window's associations are the shown edges not outside it.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hideRunLayers } from "../prepare-analysis.mjs";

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

const RUNS = [
    ["degree", "Degree"],
    ["eigenvector", "Eigenvector"],
    ["clustering-coefficient", "Clustering coefficient"],
    ["louvain", "Louvain"],
];

export default {
    id: "W172",
    name: "Animal Social and Contact Networks",
    data: "fixtures/dolphin-associations.csv (24 dated associations over D01-D12) and fixtures/dolphins.csv (sex)",

    async prepare(p) {
        await p.openFile("dolphin-associations.csv");
        await p.session(
            async (s, { dolphins, runs }) => {
                await s.config.set({ data: { directed: false } });
                // the dolphin table joined onto the nodes by id, as the app's join screen does: a
                // draft held onto the graph, loaded with the join (session.data.import ignores a
                // join choice, issue #11096)
                const file = new File([dolphins], "dolphins.csv", { type: "text/csv" });
                await (
                    await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
                ).load({ join: { keys: [{ file: "id", graph: "id" }], shape: "node-values", columns: ["sex"] } });
                // declare-a-field-role (time) and move-the-timeline-window: January to June
                await s.time.setField({ edges: { start: "data.date" } }, { asDates: true });
                await s.time.window({ from: "2026-01-01", to: "2026-06-30T23:59:59" });
                // run-an-algorithm, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
                const palettes = s.catalog
                    .palettes()
                    .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                    .map((palette) => palette.id);
                for (const [key, name] of runs)
                    await s.runs.start(
                        key,
                        {},
                        {
                            style: {
                                name,
                                groups: "layers",
                                groupName: ({ rank, taken }) => {
                                    let n = rank;
                                    while (taken.includes(`Group ${n}`)) n += 1;
                                    return `Group ${n}`;
                                },
                                groupPalettes: palettes,
                            },
                        },
                    );
                // bind-a-node-style-to-a-column: color by sex, size by Degree
                const degree = s.runs.list().find((r) => r.algorithm === "degree");
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const color = s.styles.proposeEncoding({
                    column: { kind: "node", name: "sex" },
                    channel: "node.color",
                });
                const size = s.styles.proposeEncoding({ run: degree.id, field: "value", channel: "node.size" });
                if (!color.ok || !size.ok) throw new Error(`no binding: ${JSON.stringify([color, size])}`);
                await s.styles.update(own.id, {
                    set: Object.fromEntries(
                        Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color" && c !== "node.size"),
                    ),
                    encode: { ...own.encode, "node.color": color.binding, "node.size": size.binding },
                });
            },
            { dolphins: textOf("dolphins.csv"), runs: RUNS },
        );
        // the runs' color layers sit above the Everything layer and would paint over the sex
        // colors: the reader switches them off, as the Style tree's switch does
        await hideRunLayers(p, await p.session((s) => s.runs.list().map((r) => r.id)));
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "the window's associations are the 12 dated January to June": async (g) => {
            const shown = await g.session(async (s) => {
                const outside = await s.scope.resolve({
                    define: { kind: "rule", where: { kind: "state", state: "outsideWindow" }, reading: "clipped" },
                });
                return s.data
                    .edges({ scope: "visible" })
                    .filter((e) => !outside.edges.has(e.id))
                    .map((e) => String(e.date).slice(0, 7));
            });
            assert.equal(shown.length, 12, JSON.stringify(shown));
            assert.ok(
                shown.every((month) => month <= "2026-06"),
                JSON.stringify(shown),
            );
        },
        "the four results have a value on every shown dolphin": async (g) => {
            const missing = await g.session(
                (s, keys) =>
                    keys.flatMap((key) => {
                        const run = s.runs.list().find((r) => r.algorithm === key);
                        const result = s.results.get(run.id);
                        return s.data
                            .nodes({ scope: "visible" })
                            .filter((n) => !result.node(n.id))
                            .map((n) => `${key} ${n.id}`);
                    }),
                RUNS.map(([key]) => key),
            );
            assert.deepEqual(missing, []);
        },
        "females are one color and males another": async (g) => {
            const by = await g.session((s) => {
                const out = {};
                for (const n of s.data.nodes())
                    out[n.sex] = (out[n.sex] ?? new Set()).add(
                        JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]),
                    );
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            assert.equal(by.F?.length, 1, JSON.stringify(by));
            assert.equal(by.M?.length, 1, JSON.stringify(by));
            assert.notEqual(by.F[0], by.M[0]);
        },
        "dolphins are larger as their Degree rises": async (g) => {
            // dolphin-associations.csv is not regular: D05 has 3 associations, D06 has 5, the rest 4
            const rows = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                const result = s.results.get(run.id);
                return s.data.nodes().map((n) => ({
                    degree: result.node(n.id).value,
                    size: Number(s.styles.explain({ node: n.id }).merged["node.size"]),
                }));
            });
            const sorted = rows.toSorted((a, b) => a.degree - b.degree);
            for (let i = 1; i < sorted.length; i++)
                assert.ok(sorted[i].size >= sorted[i - 1].size, JSON.stringify(sorted));
            assert.ok(sorted.at(-1).size > sorted[0].size, `sizes differ with Degree: ${JSON.stringify(sorted)}`);
        },
        "the legend shows color by sex and size by Degree": async (g) => {
            assert.ok(await g.page.getByRole("region", { name: "Legend" }).isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b.field?.path ?? null)}`),
            );
            assert.ok(
                blocks.some((b) => b.startsWith("node.color") && b.includes("sex")),
                blocks.join("; "),
            );
            assert.ok(
                blocks.some((b) => b.startsWith("node.size") && b.includes("degree")),
                blocks.join("; "),
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Test observed effects against permuted null networks",
            reason: "pending: missing (shared step generate-a-null-ensemble)",
        },
    ],
    knownBugs: [],
};
