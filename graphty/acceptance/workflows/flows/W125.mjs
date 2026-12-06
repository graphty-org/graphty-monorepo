/**
 * W125 FIU and Tax Analysis Across Filers: a financial intelligence analyst combines two banks'
 * reports on shared subjects, finds the bridging facilitator, keeps the largest cluster, marks what
 * the second bank added, maps the subjects and notes a proposal. Marking possibly-the-same subjects
 * with a tentative link is missing, so that step is pending and every other step is shared: the
 * walk is empty and the checks read the deliverable.
 *
 * Differences from the plan, each because of the app as built:
 *  - the plan opens a project fixture made from the two Bank A tables; the test loads the same
 *    tables through the element after opening the links file (load-tables-with-column-roles' own
 *    call), so the Bank B file is a second source on a graph opened from files, as a user adding
 *    it would have;
 *  - the runner opens the app without the source-steps experiment, so Bank B's file is added the
 *    way the join screen adds it: joined onto the nodes by id, its unmatched rows added.
 *  - the map is laid out in the 2D view (a flat map): in the 3D view Map is a globe, whose screen
 *    x does not follow longitude alone;
 *  - the plan's map check counts every subject; the app keeps the element's working graph on, so
 *    the Map layout, applied after the Largest cluster filter, places only the shown subjects.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W125.
 */
import assert from "node:assert/strict";

import { addFile, loadTables, run } from "../fixtures/prepared-state.mjs";
import { declareLocation, mapLayout } from "../prepare-analysis.mjs";

export default {
    id: "W125",
    name: "FIU and Tax Analysis Across Filers",
    data: "fixtures/fiu-subjects-a.csv (30), fixtures/fiu-links-a.csv (40, undirected) and fixtures/fiu-subjects-b.csv (12)",

    async prepare(p) {
        await p.openFile("fiu-links-a.csv");
        await loadTables(
            p,
            "fiu-subjects-a.csv",
            "fiu-links-a.csv",
            { key: "id", source: "from", target: "to" },
            { directed: false },
        );
        // add-a-second-source and join-columns-onto-nodes: Bank B's subjects matched exactly on id
        await addFile(p, "fiu-subjects-b.csv", {
            join: { keys: [{ file: "id", graph: "id" }], shape: "node-values", unmatchedRows: "add" },
        });
        await run(p, "components", "Connected components");
        await run(p, "betweenness", "Betweenness");
        await p.session(async (s) => {
            // add-a-filter-card: only the largest connected network
            await s.visibility.addCondition({
                effect: "keep",
                name: "Largest cluster",
                rule: { kind: "member", of: "largest-component" },
            });
            // add-a-style-layer-with-a-condition: what Bank B's file added
            const b = s.data.sources().find((x) => x.name === "fiu-subjects-b.csv").key;
            await s.styles.add({
                name: "From Bank B",
                target: "node",
                selector: { match: "rule", where: { kind: "source", sources: [b] } },
                set: { "node.color": "#FFA500" },
            });
            // find-a-node: the facilitator
            await s.selection.apply({ nodes: ["S-07"] }, "replace", { cause: "user" });
        });
        // apply-a-layout: Map, with the app's starting values, in 2D. The 3D view draws Map as a globe
        // turned to face the data, where a node's screen x depends on its latitude too, so west to
        // east reads on the flat map the 2D view draws.
        await declareLocation(p);
        await mapLayout(p);
        await p.session(async (s) => {
            // add-a-note: the proposal, on the graph
            await s.notes.add({
                text: "Case proposal: S-07 links both filers' reports",
                tags: ["proposal"],
                targets: [{ graph: true }],
            });
        });
    },

    // every runnable step of this workflow is a shared step, prepared above
    async walk() {},

    checks: {
        "the two banks' subjects make 37 nodes: the 5 exact matches merged, the 2 misspelled kept apart": async (g) => {
            // the whole graph: absent a scope, nodes() reads the working graph, which the filter cuts
            const ids = await g.session((s) => s.data.nodes({ scope: "graph" }).map((n) => String(n.id)));
            assert.equal(ids.length, 30 + 12 - 5);
            assert.ok(ids.includes("S 05") && ids.includes("S-05"), "S 05 is not merged into S-05");
        },
        "Connected components and Betweenness finished, and S-07 has the top betweenness": async (g) => {
            const { statuses, top } = await g.session((s) => {
                const result = s.results.get("betweenness");
                const ranked = s.data
                    .nodes({ scope: "graph" })
                    .map((n) => [String(n.id), result.node(n.id)?.value ?? -1])
                    .sort((a, b) => b[1] - a[1]);
                return {
                    statuses: [s.runs.get("components")?.status, s.runs.get("betweenness")?.status],
                    top: ranked[0][0],
                };
            });
            assert.deepEqual(statuses, ["succeeded", "succeeded"]);
            assert.equal(top, "S-07");
        },
        "the filter shows exactly the largest network": async (g) => {
            const { visible, largest } = await g.session((s) => ({
                visible: s.visibility.summary.visibleNodes,
                largest: Math.max(...s.data.statistics({ scope: "all" }).components.sizes),
            }));
            assert.equal(visible, largest);
        },
        "the From Bank B layer paints exactly the nodes whose lineage names Bank B's file": async (g) => {
            const { painted, fromB } = await g.session((s) => {
                const b = s.data.sources().find((x) => x.name === "fiu-subjects-b.csv").key;
                const layer = s.styles.list().find((l) => l.name === "From Bank B");
                const ids = s.data.nodes({ scope: "graph" }).map((n) => n.id);
                return {
                    painted: ids
                        .filter((id) =>
                            s.styles.explain({ node: id }).contributions.some((c) => c.layerId === layer.id),
                        )
                        .map(String)
                        .sort(),
                    fromB: ids
                        .filter((id) => s.data.sourcesOf(id).includes(b))
                        .map(String)
                        .sort(),
                };
            });
            assert.equal(fromB.length, 12);
            assert.deepEqual(painted, fromB);
        },
        // The app keeps the element's working graph on, so a layout places what the filter shows:
        // the largest network's 22 subjects, of which S-02, S-13 and S-19 have no location (the
        // whole graph's other 3 without one, S-26, B-02 and B-04, are outside it).
        "the map places the shown subjects by longitude, west to east": async (g) => {
            const placed = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .filter((n) => n.lat !== undefined && n.lat !== "" && n.lat !== null)
                    .map((n) => ({ lon: Number(n.lon), x: s.positions.get(n.id).x })),
            );
            assert.equal(placed.length, 22 - 3, "19 shown subjects have a location");
            placed.sort((a, b) => a.lon - b.lon);
            for (let i = 1; i < placed.length; i++) assert.ok(placed[i].x >= placed[i - 1].x, JSON.stringify(placed));
        },
        "the map reports the 3 shown subjects without a location as unplaced": async (g) => {
            const without = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .filter((n) => n.lat === undefined || n.lat === "" || n.lat === null)
                    .map((n) => String(n.id))
                    .sort(),
            );
            const unplaced = await g.element((el) => (el.mapFrame?.unplaced ?? []).map(String).sort());
            assert.deepEqual(without, ["S-02", "S-13", "S-19"]);
            assert.deepEqual(unplaced, without);
        },
        "the proposal note is listed": async (g) => {
            const tags = await g.session((s) => s.notes.list().flatMap((n) => n.tags ?? []));
            assert.ok(tags.includes("proposal"), JSON.stringify(tags));
        },
    },

    pending: [
        {
            step: 3,
            action: "Mark possibly-the-same subjects with a tentative link that can be confirmed or rejected later",
            reason: "missing capability entity-resolution-review: no tentative links, candidate queue or not-a-match memory",
        },
    ],
    knownBugs: [],
};
