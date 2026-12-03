/**
 * W168 Ecosystem Network Analysis of Flows: a flow network drawn as layers, links as wide as their
 * flow and compartments sized by their storage. The river gauges stand in for a flow model: km is
 * the flow and the gauges' depth_cm the storage. Node balance, boundary flows and the ecosystem
 * indices are missing in the app, so the test walks nothing and checks the prepared drawing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W168.
 * Correction to the plan, from the source: gauges.csv added as a separate source (mode "merge"
 * alone) keeps its rows apart from the flow list's gauges, so no gauge would carry depth_cm; the
 * app's join screen joins it onto the nodes by id, which is the prepared step here. flows.csv names
 * G12, which gauges.csv lacks, and gauges.csv's G07 has no depth ("-"): the size check covers the
 * gauges with a number.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

/**
 * Checks a look rises with a number: equal or larger as the number rises, and not all the same.
 * @param rows [{ by, look }]
 */
const rises = (rows) => {
    const sorted = rows.toSorted((a, b) => a.by - b.by);
    for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].look >= sorted[i - 1].look, JSON.stringify(sorted));
    assert.ok(sorted.at(-1).look > sorted[0].look, JSON.stringify(sorted));
};

export default {
    id: "W168",
    name: "Ecosystem Network Analysis of Flows",
    data: "design/ui/studio/tool/files/flows.csv (from,to,km; 15 rows) and gauges.csv (depth_cm as storage)",

    async prepare(p) {
        await p.openFile("flows.csv");
        await p.session(async (s, gauges) => {
            // the gauge table joined onto the nodes by id, as the app's join screen does
            const file = new File([gauges], "gauges.csv", { type: "text/csv" });
            await s.data.import(
                { config: { file }, name: file.name },
                { mode: "merge", join: { keys: [{ file: "id", graph: "id" }] } },
            );
            // bind-an-edge-style-to-a-column and bind-a-node-style-to-a-column
            const bindOn = async (target, channel, column) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                const proposal = s.styles.proposeEncoding({ column: { kind: target, name: column }, channel });
                if (!proposal.ok) throw new Error(`no ${channel} by ${column}: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
            };
            await bindOn("edge", "edge.width", "km");
            await bindOn("node", "node.size", "depth_cm");
            // apply-a-layout: Layered
            await s.layout.set("graphviz-dot");
            await s.layout.settle();
        }, textOf("gauges.csv"));
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "flows are wider as km rises": async (g) =>
            rises(
                await g.session((s) =>
                    s.data.edges().map((e) => ({
                        by: e.km,
                        look: Number(s.styles.explain({ edge: e.id }).merged["edge.width"]),
                    })),
                ),
            ),
        "gauges are larger as depth_cm rises": async (g) =>
            rises(
                await g.session((s) =>
                    s.data
                        .nodes()
                        .filter((n) => typeof n.depth_cm === "number")
                        .map((n) => ({
                            by: n.depth_cm,
                            look: Number(s.styles.explain({ node: n.id }).merged["node.size"]),
                        })),
                ),
            ),
        "the layout is Layered": async (g) => assert.equal(await g.session((s) => s.layout.id), "graphviz-dot"),
    },

    pending: [
        {
            step: 1,
            action: "Check node balance (inputs equal outputs within a tolerance)",
            reason: "missing: capability boundary-flows; no boundary flows",
        },
        {
            step: 2,
            action: "Compute throughflow, cycling index, ascendency, mixed trophic impacts",
            reason: "missing: capability computed-attributes",
        },
    ],
    knownBugs: [],
};
