/**
 * W192 Knowledge-Loss and Key-Person Risk: an organization's advice and information nominations,
 * with the staff list joined on, read for who would be missed. Degree (in), Betweenness, the
 * selection of the two at-risk leaders Ines Castro (p09) and Lars Nilsen (p12) and the simulated
 * removal of both are prepared through graphty-element; node size follows betweenness. Comparing two
 * candidate sets and searching for the key-player set are missing in the app, so this workflow has no
 * step of its own to walk.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W192.
 */
import assert from "node:assert/strict";
import { fileText } from "../prepare-data.mjs";

export default {
    id: "W192",
    name: "Knowledge-Loss and Key-Person Risk",
    data: "fixtures/nominations.csv (22 directed nominations) with fixtures/staff.csv (12 people) joined onto its nodes",

    async prepare(p) {
        await p.openFile("nominations.csv");
        await p.session(async (s, staff) => {
            const palettes = s.catalog
                .palettes()
                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                .map((palette) => palette.id);
            const style = (name) => ({
                name,
                groups: "layers",
                groupName: ({ rank, taken }) => {
                    let n = rank;
                    while (taken.includes(`Group ${n}`)) n += 1;
                    return `Group ${n}`;
                },
                groupPalettes: palettes,
            });
            // join-columns-onto-nodes: name, team and risk from the staff list, by id
            const file = new File([staff], "staff.csv", { type: "text/csv" });
            await (
                await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
            ).load({
                // node-values, as the join screen passes it: with id and manager both naming people,
                // graphty-element's own guess for the staff list is a table of edges
                join: { shape: "node-values", keys: [{ file: "id", graph: "id" }], columns: ["name", "team", "risk"] },
            });
            await s.runs.start("degree", { direction: "in" }, { style: style("Degree") });
            const betweenness = await s.runs.start("betweenness", {}, { style: style("Betweenness") });
            // select-nodes-on-the-canvas, then simulate-removing-nodes on the selection
            await s.selection.apply({ nodes: ["p09", "p12"] }, "replace", { cause: "user" });
            await s.runs.start("removal-impact", { nodes: ["p09", "p12"] });
            // bind-a-node-style-to-a-column: node size by the Betweenness result
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({
                run: betweenness.runId,
                field: "value",
                channel: "node.size",
            });
            if (!proposal.ok) throw new Error(`no size by betweenness: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.size"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.size": proposal.binding } });
        }, fileText("staff.csv"));
    },

    // Every step this workflow has of its own is pending (below).
    async walk() {},

    checks: {
        "the staff list is on the nominees: Ines Castro is p09, at risk of retiring": async (g) =>
            assert.deepEqual(
                await g.session((s) => {
                    const n = s.data.node("p09");
                    return [n?.name, n?.risk];
                }),
                ["Ines Castro", "retiring"],
            ),
        "removing p09 and p12, simulated, cuts p13 off from the other ten": async (g) => {
            const impact = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "removal-impact");
                const st = s.data.statistics({ scope: "all" });
                return {
                    status: run?.status,
                    graph: run && s.results.get(run.id)?.graph,
                    nodes: st.nodeCount,
                    edges: st.edgeCount,
                };
            });
            assert.equal(impact.status, "succeeded");
            assert.equal(impact.graph.componentsBefore, 1);
            assert.equal(impact.graph.componentsAfter, 2);
            assert.equal(impact.graph.largestAfter, 10);
            assert.deepEqual([impact.nodes, impact.edges], [13, 22], "the network itself is unchanged");
        },
        "the node with the highest betweenness is drawn largest": async (g) => {
            const { top, sizes } = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "betweenness");
                return {
                    top: s.results.get(run.id).ranking("value", 1)[0].id,
                    sizes: Object.fromEntries(
                        s.data.nodes().map((n) => [n.id, s.styles.explain({ node: n.id }).merged["node.size"]]),
                    ),
                };
            });
            const largest = Math.max(...Object.values(sizes).map(Number));
            assert.equal(Number(sizes[top]), largest, `${top} is drawn largest: ${JSON.stringify(sizes)}`);
            assert.ok(new Set(Object.values(sizes)).size > 1, "sizes vary");
        },
    },

    pending: [
        {
            step: 8,
            action: "Compare the damage of two candidate sets side by side",
            reason: "missing capability: no side-by-side comparison of two removal sets",
        },
        {
            step: 9,
            action: "Search for the set of k people whose removal fragments the network most",
            reason: "missing capability: no key-player set search",
        },
    ],
    knownBugs: [],
};
