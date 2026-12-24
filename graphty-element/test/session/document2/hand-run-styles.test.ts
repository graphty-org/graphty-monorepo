/**
 * @file A style saved from one graph applies to another (issue #11011): a layer coloring by a
 * hand-started run is written in the style section under the run's name, and a layer on every
 * element whose encodings read what the other graph lacks still paints what it sets.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../../session";
import { answeringFromProject, graphIdsOf } from "../../../src/session/projectFile";
import { createRunResult } from "../../../src/session/results";
import type { RunExecutionContext } from "../../../src/session/runs";

/**
 * A session whose runs give every other node group 1, the rest group 0.
 * @returns The session.
 */
function grouping(): GraphSession {
    const session: GraphSession = createGraphSession({
        features: ["save-files-v2"],
        runs: {
            execute: answeringFromProject((context: RunExecutionContext) => {
                const ids = graphIdsOf(session);
                return Promise.resolve({
                    result: createRunResult({
                        runId: context.runId,
                        shape: "node-metric",
                        fields: [
                            {
                                name: "group",
                                plainName: "group",
                                technicalName: "group",
                                kind: "node",
                                type: "number",
                                path: "results.$.group",
                            },
                        ],
                        measured: { nodes: ids.nodes.length, edges: ids.edges.length },
                        nodes: ids.nodes.map((id, at) => ({ id, values: { group: at % 2 } })),
                        edges: [],
                        caveats: {
                            exact: true,
                            direction: "as-loaded",
                            precision: "f64",
                            method: "test",
                            facts: [],
                            seed: 7,
                            notes: [],
                        },
                        durationMs: 1,
                    }),
                });
            }, new Map()),
        },
    });
    return session;
}

describe("a style section saved from one graph and opened on another", () => {
    it("carries a hand-started run's coloring by its name, and a layer whose label column is missing", async () => {
        const from = grouping();
        await from.data.import({
            type: "csv",
            config: { data: "source,target,shared\nA,B,1\nB,C,2\n" },
            name: "a.csv",
        });
        await from.runs.start("louvain", undefined, { style: false });
        const [run] = from.runs.list();
        await from.styles.add({
            name: "Communities",
            target: "node",
            selector: { match: "everything" },
            encode: {
                "node.color": {
                    by: `results.${run.id}.group`,
                    scale: "ordinal",
                    map: { "0": "#ff0000", "1": "#00ff00" },
                },
            },
        });
        await from.styles.add({
            name: "Wide",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.width": 12 },
            encode: { "edge.label": { by: "data.shared", scale: "passthrough" } },
        });
        const saved = await from.project.save({ format: 2, sections: ["style"], form: "section" });
        assert.deepEqual(saved.report.leftOut, []);

        const to = grouping();
        await to.data.import({ type: "csv", config: { data: "source,target\nP,Q\nQ,R\n" }, name: "b.csv" });
        await to.runs.start("louvain", undefined, { style: false });
        const opened = await to.project.open(new File([saved.text], "a.graphty-style.json"));
        assert.deepEqual(opened.problems, []);

        const added = to.styles.list().filter((layer) => layer.name === "Communities" || layer.name === "Wide");
        assert.deepEqual(
            added.map((layer) => [layer.name, layer.enabled]),
            [
                ["Communities", true],
                ["Wide", true],
            ],
        );
        const colorOf = (node: string): unknown =>
            (to.styles.explain({ node }).merged["node.color"] as { hex?: string } | undefined)?.hex;
        assert.deepEqual([colorOf("P"), colorOf("Q")], ["#ff0000", "#00ff00"]);
    });

    it("keeps a layer on a hand-started run whose id is not a name bound when the whole project reopens", async () => {
        const from = grouping();
        await from.data.import({ type: "csv", config: { data: "source,target\nA,B\nB,C\n" }, name: "a.csv" });
        await from.runs.start("louvain", undefined, { style: false, as: "my-rank" });
        await from.styles.add({
            name: "Communities",
            target: "node",
            selector: { match: "everything" },
            encode: {
                "node.color": {
                    by: "results.my-rank.group",
                    scale: "ordinal",
                    map: { "0": "#ff0000", "1": "#00ff00" },
                },
            },
        });
        const saved = await from.project.save({ format: 2 });

        const to = grouping();
        const opened = await to.project.open(new File([saved.text], "a.graphty"));
        assert.notInclude(
            opened.problems.map((each) => each.code),
            "W_REFERENCE_UNBOUND",
        );
        const layer = to.styles.list().find((each) => each.name === "Communities");
        assert.isTrue(layer?.enabled);
    });
});
