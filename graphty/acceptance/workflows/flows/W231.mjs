/**
 * W231 Student Lab - Supplied Dataset to a Sized, Colored, Exported Figure: a student opens the
 * supplied Les Miserables network, runs four measures, sizes nodes by Degree, colors them by
 * Louvain group, labels them and keeps the giant component's nodes of degree 2 or more. The walk
 * reads what Betweenness means in Analyze and the legend the styling drew.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W231.
 * The node color is the Louvain run's own folder of Group layers (one of the plan's two choices), so
 * there is no separate color binding to prepare.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, filterCard } from "../prepare-data.mjs";
import {
    legendNames,
    readMeaning,
    resultPath,
    resultValues,
    runFor,
    showLegend,
    firstTwoGroupColors,
} from "../prepare-analysis.mjs";

const BETWEENNESS_MEANS = "Which nodes sit on the most shortest paths between others.";
// what the walk read, for the checks (a walk cannot read the element, only the page)
const read = { runsBefore: null };

export default {
    id: "W231",
    name: "Student Lab - Supplied Dataset to a Sized, Colored, Exported Figure",
    data: "Sample 'Les Miserables' (77 nodes, 254 edges)",

    async prepare(p) {
        await p.openSample("Les Miserables");
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        const degree = await runFor(p, "degree", "Degree");
        await runFor(p, "betweenness", "Betweenness");
        await runFor(p, "pagerank", "PageRank");
        await runFor(p, "louvain", "Louvain");
        await bindStyle(p, "node.size", { run: degree, field: "value" });
        await bindStyle(p, "node.label", "name");
        await filterCard(p, {
            name: "Giant, degree 2+",
            side: "nodes",
            steps: [
                { op: "keep", rule: { kind: "member", of: "largest-component" } },
                { op: "keep", rule: { kind: "range", attribute: await resultPath(p, degree), min: 2 } },
            ],
        });
        read.runsBefore = await p.session((s) => s.runs.list().length);
    },

    async walk(u) {
        await u.step("1. Read what each measure means", async () => {
            await readMeaning(u, "Betweenness", BETWEENNESS_MEANS);
        });
        await u.step("2. Read the legend card the styling drew", () => showLegend(u));
    },

    checks: {
        "the Analyses list is closed": async (g) =>
            assert.equal(await g.page.getByRole("listbox", { name: "Analyses" }).count(), 0),
        "closing Analyze ran nothing": async (g) =>
            assert.equal(await g.session((s) => s.runs.list().length), read.runsBefore),
        "the legend names the Louvain groups and the Degree size": async (g) => {
            await legendNames(g, ["Size: Degree"]);
            const blocks = await g.session((s) => s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b)}`));
            assert.ok(
                blocks.some((b) => b.startsWith("node.size") && /degree/i.test(b)),
                JSON.stringify(blocks),
            );
            await legendNames(g, ["Group 1"]);
        },
        "Valjean is drawn larger than a degree-1 node, and labeled Valjean": async (g) => {
            const look = await g.session((s) => {
                const at = (id) => s.styles.explain({ node: id }).merged;
                return { valjean: at("Valjean"), napoleon: at("Napoleon") };
            });
            assert.ok(look.valjean["node.size"] > look.napoleon["node.size"], JSON.stringify(look));
            assert.equal(look.valjean["node.label"], "Valjean");
        },
        "nodes in the two largest Louvain groups get different colors": async (g) => {
            const [one, two] = await firstTwoGroupColors(g, "louvain");
            assert.notEqual(one.color, two.color, `${one.id} and ${two.id}`);
        },
        "every shown node carries Degree, Betweenness, PageRank and a Louvain group": async (g) => {
            const visible = await g.session((s) => s.data.nodes({ scope: "visible" }).map((n) => n.id));
            for (const key of ["degree", "betweenness", "pagerank", "louvain"]) {
                const values = await resultValues(g, key);
                const missing = visible.filter((id) => values[id] === undefined || values[id] === null);
                assert.deepEqual(missing, [], `${key} on every shown node`);
            }
        },
        "the filter shows exactly the nodes of degree 2 or more": async (g) => {
            const { visible, edges, nodes } = await g.session((s) => ({
                visible: s.data.nodes({ scope: "visible" }).length,
                // the whole graph's degrees: without scope "graph" these read only what the filter shows
                nodes: s.data.nodes({ scope: "graph" }).map((n) => n.id),
                edges: s.data.edges({ scope: "graph" }).map((e) => [e.source, e.target]),
            }));
            const degree = Object.fromEntries(nodes.map((id) => [id, 0]));
            for (const [a, b] of edges) {
                degree[a] += 1;
                degree[b] += 1;
            }
            assert.equal(visible, Object.values(degree).filter((d) => d >= 2).length);
        },
    },

    pending: [],
    knownBugs: [],
};
