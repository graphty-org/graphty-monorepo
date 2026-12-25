/**
 * W2006 Group Audit and Violence-Prevention Network for Group Violence Intervention: 10 groups with
 * their locations and 16 reported group pairs (2 reported from both sides, merged), colored by
 * relation, sized by conflict degree, on a map; 12 persons are linked by shared arrests and the
 * neighborhood of two of them kept; the groups table is replaced by a newer one and a note added,
 * then a copy for wider sharing is saved without notes. Every runnable step is a shared step, so the
 * test is the prepared state and the deliverable check; the audit import, incident attribution and
 * a confidentiality marking are pending.
 *
 * Differences from the plan, from the source:
 *  - the tables are loaded through graphty-element after "Open a file" (load-tables-with-column-roles'
 *    own call), with lat and lon declared as the location roles;
 *  - the persons are added as a node source and project-shared-value-edges is graphty-element's
 *    shared-value link join (shape "link");
 *  - replace-a-source-with-a-file is session.data.replaceSource, the call the app's Replace with
 *    file... makes (graphty/src/workspace/replace/commands.ts);
 *  - the 'Share without notes' copy is a version 2 save of every section but notes and results, the
 *    sections that preset leaves out (graphty/src/workspace/project/saveV2Words.ts).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W2006.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { declareLocation, mapLayout, noteOn, runFor, selectNodes } from "../prepare-analysis.mjs";
import {
    addSource,
    bindStyle,
    csvRows,
    fixIssues,
    fixturePath,
    loadTables,
    look,
    rises,
    styleLayer,
} from "../prepare-data.mjs";

const ARRESTS = csvRows("w2006-arrests.csv");
const GROUPS = csvRows("w2006-groups.csv");
const PAIRS = (() => {
    const by = new Map();
    for (const { person, arrest } of ARRESTS) by.set(arrest, [...(by.get(arrest) ?? []), person]);
    const out = new Set();
    for (const people of by.values()) for (const a of people) for (const b of people) if (a < b) out.add(`${a}|${b}`);
    return [...out].sort();
})();

// the group edges and the graph's direction just before the replace, for the merge check's message
let beforeReplace = null;
/**
 * The group-to-group edges and whether the graph is directed.
 * @param s the session
 * @returns the count of group edges and the graph's direction
 */
const groupEdges = (s) => ({
    edges: s.data.edges({ scope: "graph" }).filter((e) => String(e.source).startsWith("GR")).length,
    directed: s.config.data.directed,
});

export default {
    id: "W2006",
    name: "Group Audit and Violence-Prevention Network for Group Violence Intervention",
    data: "fixtures/w2006-groups.csv, w2006-pairs.csv, w2006-persons.csv, w2006-arrests.csv and w2006-groups-next.csv",

    async prepare(p) {
        await loadTables(p, {
            nodes: "w2006-groups.csv",
            edges: "w2006-pairs.csv",
            roles: { nodes: { key: "id" }, edges: { source: "from", target: "to" } },
            directed: false,
        });
        await declareLocation(p, "lat", "lon");
        await fixIssues(p, { "repeated-edge": "merge" });
        await bindStyle(p, "edge.color", "relation");
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Conflicts",
                rule: {
                    kind: "union",
                    side: "edges",
                    within: "graph",
                    branches: [
                        {
                            start: "all",
                            steps: [
                                {
                                    op: "keep",
                                    rule: { kind: "categories", attribute: "data.relation", values: ["conflict"] },
                                },
                            ],
                        },
                    ],
                },
            }),
        );
        const degree = await runFor(p, "degree", "Degree");
        await bindStyle(p, "node.size", { run: degree, field: "value" });
        await mapLayout(p);
        await styleLayer(p, {
            name: "Umbrella A",
            target: "node",
            selector: { match: "rule", where: { kind: "categories", attribute: "data.umbrella", values: ["A"] } },
            set: { "node.color": "#1F77B4" },
        });
        await addSource(p, "w2006-persons.csv", { rowsAre: "nodes", key: "id" });
        await p.session(
            async (s, f) => {
                const draft = await s.data.prepare(
                    { config: { file: new File([f.text], f.name) }, name: f.name },
                    { onto: "graph" },
                );
                await draft.load({
                    join: {
                        keys: [{ file: "person", graph: "id" }],
                        shape: "link",
                        link: { columns: ["arrest"], minShared: 1 },
                    },
                });
            },
            { name: "w2006-arrests.csv", text: readFileSync(fixturePath("w2006-arrests.csv"), "utf8") },
        );
        beforeReplace = await p.session(groupEdges);
        await selectNodes(p, ["P1", "P2"]);
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Near P1 and P2",
                rule: { kind: "neighborhood", seeds: ["P1", "P2"], depth: 2 },
            }),
        );
        await p.session(
            async (s, f) => {
                const key = s.data.sources().find((x) => x.name === "w2006-pairs.csv").key;
                await s.data.replaceSource(key, {
                    config: {
                        nodeFile: new File([f.groups], "w2006-groups-next.csv"),
                        edgeFile: new File([f.pairs], "w2006-pairs.csv"),
                    },
                    name: "w2006-groups-next.csv",
                });
            },
            {
                groups: readFileSync(fixturePath("w2006-groups-next.csv"), "utf8"),
                pairs: readFileSync(fixturePath("w2006-pairs.csv"), "utf8"),
            },
        );
        await noteOn(p, "Call-in planned", "GR03");
    },

    async walk() {},

    checks: {
        "the pairs reported from both sides are one edge each": async (g) => {
            // every edge: the Conflicts and neighborhood cards hide the ally edges and the groups
            const pairs = await g.session((s) =>
                s.data
                    .edges({ scope: "graph" })
                    .filter((e) => String(e.source).startsWith("GR"))
                    .map((e) => [String(e.source), String(e.target)].sort().join("|")),
            );
            const after = await g.session(groupEdges);
            assert.equal(pairs.length, 14, JSON.stringify({ beforeReplace, after }));
            assert.equal(new Set(pairs).size, 14);
        },
        "conflict and ally edges are drawn in different colors": async (g) => {
            const colors = await look(g, "edge", "edge.color", "graph");
            const edges = await g.session((s) => s.data.edges({ scope: "graph" }).map((e) => [e.id, e.relation]));
            const c = edges.find(([, r]) => r === "conflict")[0];
            const a = edges.find(([, r]) => r === "ally")[0];
            assert.notEqual(colors[c], colors[a]);
        },
        "group size follows conflict degree": async (g) => {
            const sizes = await look(g, "node", "node.size", "graph");
            const records = await g.session((s) => {
                const r = s.results.get(s.runs.list().find((x) => x.algorithm === "degree").id);
                return s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => String(n.id).startsWith("GR") && r.node(n.id) !== undefined)
                    .map((n) => ({ id: n.id, degree: r.node(n.id).value }));
            });
            rises(records, sizes, (r) => r.degree, "group size by conflict degree");
        },
        "the groups sit at their coordinates on the map": async (g) => {
            assert.equal(await g.session((s) => s.layout.id), "location-map");
            // a map projection draws x in proportion to longitude, and y in latitude's order
            const at = await g.session(
                (s, ids) => ids.map((id) => [s.positions.get(id).x, s.positions.get(id).y]),
                GROUPS.map((r) => r.id),
            );
            const last = GROUPS.length - 1;
            const xPerDegree = (at[last][0] - at[0][0]) / (GROUPS[last].lon - GROUPS[0].lon);
            assert.ok(xPerDegree > 0, `x grows eastward: ${JSON.stringify(at)}`);
            for (const [i, group] of GROUPS.entries()) {
                const x = at[0][0] + xPerDegree * (group.lon - GROUPS[0].lon);
                assert.ok(Math.abs(at[i][0] - x) <= xPerDegree * 0.0001, `${group.id} x is ${at[i][0]}, not ${x}`);
            }
            const ySign = Math.sign((at[last][1] - at[0][1]) / (GROUPS[last].lat - GROUPS[0].lat));
            assert.notEqual(ySign, 0, "y follows latitude");
            for (const [i, group] of GROUPS.entries())
                if (i)
                    assert.equal(
                        Math.sign((at[i][1] - at[i - 1][1]) / (group.lat - GROUPS[i - 1].lat)),
                        ySign,
                        group.id,
                    );
        },
        "the 12 persons exist and the person ties join exactly the persons sharing an arrest": async (g) => {
            const { persons, ties } = await g.session((s) => ({
                persons: s.data.nodes({ scope: "graph" }).filter((n) => /^P\d+$/.test(String(n.id))).length,
                ties: s.data
                    .edges({ scope: "graph" })
                    .filter((e) => /^P\d+$/.test(String(e.source)))
                    .map((e) => [String(e.source), String(e.target)].sort().join("|"))
                    .sort(),
            }));
            assert.equal(persons, 12);
            assert.deepEqual(ties, PAIRS);
        },
        "the visible persons are within 2 hops of P1 and P2": async (g) => {
            let reach = new Set(["P1", "P2"]);
            for (let hop = 0; hop < 2; hop++) {
                const next = new Set(reach);
                for (const pair of PAIRS) {
                    const [a, b] = pair.split("|");
                    if (reach.has(a)) next.add(b);
                    if (reach.has(b)) next.add(a);
                }
                reach = next;
            }
            const shown = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .sort(),
            );
            assert.deepEqual(shown, [...reach].sort());
        },
        "after the replace there are 11 groups": async (g) =>
            assert.equal(
                await g.session(
                    (s) => s.data.nodes({ scope: "graph" }).filter((n) => String(n.id).startsWith("GR")).length,
                ),
                11,
            ),
        "the copy for wider sharing holds no notes, though the project has one": async (g) => {
            const { notes, text } = await g.session(async (s) => ({
                notes: s.notes.list().length,
                text: (
                    await s.project.save({
                        format: 2,
                        sections: ["data", "style", "recipe", "settings", "view"],
                        markSaved: false,
                    })
                ).text,
            }));
            assert.equal(notes, 1);
            assert.ok(!text.includes("Call-in planned"));
        },
    },

    pending: [
        {
            step: 1,
            action: "Import a group audit table and split ally and conflict list columns into one signed edge per pair",
            reason: "group-audit-network (missing): no audit import; a group-pair edge table loads instead",
        },
        {
            step: 2,
            action: "Attach reviewed incidents to groups and conflict edges and count them",
            reason: "incident-group-attribution (missing): no incident attribution",
        },
        {
            step: 3,
            action: "Stamp the confidentiality marking on every export",
            reason: "deliverable-handling-marking (pending: missing; shared step mark-deliverable-handling): no handling marking",
        },
    ],
    knownBugs: [{ check: "the pairs reported from both sides are one edge each", bug: 11421 }],
};
