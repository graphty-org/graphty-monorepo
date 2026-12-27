/**
 * W96 Chain-of-Command Mapping for Human Rights Accountability: an investigator maps which unit
 * commanded which, with each claim's dates and citation, and reads the chain above the unit at an
 * incident on its date. The units and the relations are a project fixture with two sources
 * (fixtures/build-table-projects.mjs); everything else is prepared through graphty-element.
 * Imprecise date ranges are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W96.
 * Corrections to the plan, from the source: u3->u9 is left out at load, and graphty-element raises
 * no issue for a row left out (only for an end a load added, graphty-element/src/session/issues.ts),
 * so the prepared Ignore finds nothing to set aside and u9 stays out of the graph. The time window never hides anything
 * (graphty-element/src/session/visibility/VisibilityApi.ts), so the window check reads which
 * edges fall outside it instead of which are visible. The edge's source is read with
 * session.data.sourcesOf, the loads that supplied it (session.data.lineage takes a source-steps
 * reference, not an edge id).
 * The Tree is laid out as the app's Tree form passes it, with the default align "vertical"; the
 * plan reads it top-down, as the catalog's Tree entry promises ("Puts nodes in rows",
 * graphty-element/src/catalog/layouts.ts), so each parent is checked to be drawn above its child on
 * the screen (graphty-element's nodeScreenPosition, where a smaller y is higher). Under "vertical"
 * each layer is a column instead (layout/src/indexed/multipartite.ts), and "horizontal" puts the
 * start node's row at the bottom, so no option draws it top-down: a known bug.
 */
import assert from "node:assert/strict";

/**
 * Where nodes are drawn on the screen, by id: a smaller y is higher on the screen.
 * @param g the readers
 * @param ids the node ids
 * @returns each node's screen y
 */
const screenY = (g, ids) =>
    g.element((e, ids) => Object.fromEntries(ids.map((id) => [id, e.nodeScreenPosition(id)?.y])), ids);

/**
 * The edges of a scope as "from->to" names, sorted.
 * @param g the readers
 * @param where the rule the scope holds
 * @returns the names
 */
const edgesWhere = (g, where) =>
    g.session(async (s, where) => {
        const r = await s.scope.resolve({ define: { kind: "rule", where, reading: "clipped" } });
        return [...r.edges]
            .map((id) => s.data.edge(id))
            .map((e) => `${e.source}->${e.target}:${e.data?.status ?? e.status}`)
            .sort();
    }, where);

export default {
    id: "W96",
    name: "Chain-of-Command Mapping for Human Rights Accountability",
    data: "fixtures/w96-command.graphty.json (w96-units.csv, then w96-relations.csv as a second source)",

    async prepare(p) {
        await p.openProject("w96-command.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length, s.data.sources().length]),
            [5, 5, 2],
            "the fixture is 5 units and 5 relations (u3->u9 left out) in two sources",
        );
        await p.session(async (s) => {
            // fix-a-data-issue: Ignore every issue listed (none: u3->u9 was left out at load)
            for (const issue of s.data.issues()) await s.data.ignoreIssue(issue);
            await s.time.setField({ edges: { start: "data.start", end: "data.end" } }, { asDates: true });
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "categories", attribute: "data.class", values: ["command"] },
                name: "Command only",
            });
            await s.layout.set("hierarchical", { options: { start: "u1", align: "vertical" } });
            await s.layout.settle();
            await s.runs.start(
                "shortest-path",
                { source: "u1", target: "u4", direction: "out" },
                { style: { name: "Shortest path" } },
            );
            await s.time.window({ from: "2025-03-01", to: "2025-03-01" });
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "edge", name: "status" },
                channel: "edge.style",
            });
            if (!proposal.ok) throw new Error(`no edge.style binding: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "edge.style"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "edge.style": proposal.binding } });
            const relations = s.data.sources().find((x) => x.name === "w96-relations.csv");
            await s.selection.apply(
                {
                    scope: {
                        define: {
                            kind: "rule",
                            where: { kind: "source", sources: [relations.key], side: "nodes" },
                            reading: "clipped",
                        },
                    },
                },
                "replace",
                { cause: "user" },
            );
            const conflict = s.data.edges().find((e) => (e.data?.status ?? e.status) === "conflict");
            s.notes.add({
                text: "Conflict claim: cite-3 says 3rd Corps commanded 12th Brigade after 2025-07-01",
                targets: [{ edge: conflict.id }],
            });
        });
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "on 2025-03-01 the command edges in time are u1->u2, the confirmed u2->u3 and u3->u4": async (g) => {
            const inside = await edgesWhere(g, {
                kind: "all",
                of: [
                    { kind: "not", of: { kind: "state", state: "outsideWindow" } },
                    { kind: "edges", where: "data.class == 'command'" },
                ],
            });
            assert.deepEqual(inside, ["u1->u2:confirmed", "u2->u3:confirmed", "u3->u4:confirmed"]);
        },
        "the conflict claim is outside the window and the cooperation edge is filtered out": async (g) => {
            const outside = await edgesWhere(g, { kind: "state", state: "outsideWindow" });
            assert.ok(outside.includes("u2->u3:conflict"), JSON.stringify(outside));
            const shown = await g.session((s) =>
                s.data.edges({ scope: "visible" }).map((e) => e.data?.class ?? e.class),
            );
            assert.ok(!shown.includes("cooperation"), JSON.stringify(shown));
        },
        "the Shortest path from u1 to u4 is u1, u2, u3, u4": async (g) => {
            const path = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const r = s.results.get(run.id);
                return s.data
                    .nodes()
                    .filter((n) => r.node(n.id)?.onPath)
                    .sort((a, b) => r.node(a.id).order - r.node(b.id).order)
                    .map((n) => String(n.id));
            });
            assert.deepEqual(path, ["u1", "u2", "u3", "u4"]);
        },
        "each commander is drawn above the unit it commands": async (g) => {
            const y = await screenY(g, ["u1", "u2", "u3", "u4"]);
            assert.ok(y.u1 < y.u2 && y.u2 < y.u3 && y.u3 < y.u4, JSON.stringify(y));
        },
        "the conflict claim is drawn in another edge style than the confirmed one": async (g) => {
            const look = await g.session((s) =>
                s.data
                    .edges()
                    .filter((e) => String(e.source) === "u2" && String(e.target) === "u3")
                    .map((e) => JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.style"])),
            );
            assert.equal(look.length, 2);
            assert.notEqual(look[0], look[1]);
        },
        "the confirmed u2->u3 claim traces to the relations source, with citation cite-2": async (g) => {
            const facts = await g.session((s) => {
                const e = s.data
                    .edges()
                    .find((x) => String(x.source) === "u2" && (x.data?.status ?? x.status) === "confirmed");
                const relations = s.data.sources().find((x) => x.name === "w96-relations.csv").key;
                return {
                    citation: e.data?.citation ?? e.citation,
                    supplied: s.data.sourcesOf(e.id, { kind: "edge" }),
                    relations,
                };
            });
            assert.equal(facts.citation, "cite-2");
            assert.ok(facts.supplied?.includes(facts.relations), JSON.stringify(facts));
        },
        "the conflict note is on the u2->u3 conflict edge": async (g) => {
            const note = await g.session((s) =>
                s.notes.list().find((n) => n.text.startsWith("Conflict claim: cite-3")),
            );
            assert.equal(note?.targets.length, 1);
            assert.ok("edge" in note.targets[0], JSON.stringify(note.targets));
        },
    },

    pending: [
        {
            step: 10,
            action: "Record imprecise date ranges and precision flags",
            reason: "missing capability temporal-analysis: no app or package feature: imprecise dates and real-start / real-end flags",
        },
    ],
    knownBugs: [{ check: "each commander is drawn above the unit it commands", bug: 11402 }],
};
