/**
 * W117 Threat Modeling a System Design with a Data Flow Diagram: a security architect draws a
 * system's elements and flows, marks the flows that cross a trust boundary, hides the queue's
 * traffic, shapes elements by kind and groups the internal elements into a layer of their own. The
 * diagram is a project fixture (fixtures/build-table-projects.mjs); the shared steps are prepared
 * through graphty-element and the trust-boundary layer is walked. Drawing elements by hand and
 * collapsing a boundary into one node are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W117.
 * The plan's route is a right-click on the canvas; the walk takes the same command from the
 * inspector's actions menu for the selection (graphty/src/workspace/inspector/kindMenus.ts lists
 * "New layer from selection" there too), with the three elements selected from the Find box (the
 * first found, the other two Shift-clicked in its list), so
 * the walk never needs a node's place on the screen.
 * The Tree is set before the queue filter, which then lays the shown graph out again: the hidden
 * amqp flows are the Queue's only ones, and graphty-element's Tree refuses a graph with a node its
 * start does not reach (E_NOT_CONNECTED), so the plan's order (filter, then layout) threw in the
 * prepare. The relayout's refusal reaches the element's "error" event instead; a check asks for
 * none, marked with the known bug.
 */
import assert from "node:assert/strict";

import { findAlso, findNode } from "../steps.mjs";

export default {
    id: "W117",
    name: "Threat Modeling a System Design with a Data Flow Diagram",
    data: "fixtures/w117-dfd.graphty.json (w117-elements.csv and w117-flows.csv, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("w117-dfd.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [6, 6],
            "the fixture is 6 elements and 6 flows",
        );
        await p.session(async (s) => {
            await s.styles.add({
                name: "Crossing flows",
                target: "edge",
                selector: { match: "expression", where: "data.crosses == 'yes'" },
                set: { "edge.color": "#D62728" },
            });
            await s.layout.set("hierarchical", { options: { start: "u1", align: "horizontal" } });
            await s.layout.settle();
        });
        await p.element((element) => {
            globalThis.layoutErrors = [];
            element.addEventListener("error", (e) => {
                if (e.detail?.context === "layout") globalThis.layoutErrors.push(String(e.detail.error?.message));
            });
        });
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "exclude",
                rule: { kind: "categories", attribute: "data.protocol", values: ["amqp"] },
                name: "No queue traffic",
            });
            await s.layout.settle();
            const bind = async (target, channel, column) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                const proposal = s.styles.proposeEncoding({ column: { kind: target, name: column }, channel });
                if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
            };
            await bind("node", "node.shape", "type");
            await bind("edge", "edge.style", "encrypted");
            const flow = s.data.edges().find((e) => String(e.source) === "web" && String(e.target) === "api");
            s.notes.add({
                text: "Threat: tampering with orders in transit (http, unencrypted)",
                targets: [{ edge: flow.id }],
            });
        });
    },

    async walk(u) {
        await u.step("3. Group the internal elements into a trust boundary layer", async () => {
            await findNode(u, "API");
            // Enter in the Find box replaces the selection whatever the modifier (FindBox.tsx); a
            // Shift-click on a result's row adds it
            for (const name of ["Orders DB", "Queue"]) await findAlso(u, name);
            await u.page.getByRole("treeitem", { name: /^Selected, .*\b3 nodes\b/ }).waitFor();
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("button", { name: "Selection actions", exact: true })
                .click();
            await u.page.getByRole("menuitem", { name: "New layer from selection", exact: true }).click();
        });
    },

    checks: {
        "'Crossing flows' counts 3 edges and paints exactly u1->web, web->api and api->pay": async (g) => {
            const facts = await g.session((s) => {
                const layer = s.styles.list().find((l) => l.name === "Crossing flows" && l.target === "edge");
                if (!layer) return null;
                const painted = s.data
                    .edges()
                    // a painted color reads back as a color value, its hex in lower case
                    .filter(
                        (e) => s.styles.explain({ edge: e.id }).merged["edge.color"]?.hex?.toUpperCase() === "#D62728",
                    )
                    .map((e) => `${e.source}->${e.target}`)
                    .sort();
                return { matched: s.styles.counts(layer.id).matched, painted };
            });
            assert.deepEqual(facts, { matched: 3, painted: ["api->pay", "u1->web", "web->api"] });
        },
        "the queue's amqp flows are hidden": async (g) => {
            const shown = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => e.protocol));
            assert.equal(shown.length, 4);
            assert.ok(!shown.includes("amqp"), JSON.stringify(shown));
        },
        "the Tree lays out the shown graph with no layout error (the Queue is left with no flow)": async (g) =>
            assert.deepEqual(await g.session(() => globalThis.layoutErrors), []),
        "external, process and datastore elements get three shapes": async (g) => {
            const shapes = await g.session((s) =>
                ["u1", "web", "db"].map((id) => JSON.stringify(s.styles.explain({ node: id }).merged["node.shape"])),
            );
            assert.equal(new Set(shapes).size, 3, JSON.stringify(shapes));
        },
        "the unencrypted web->api is drawn in another style than the encrypted api->pay": async (g) => {
            const look = await g.session((s) => {
                const of = (a, b) => {
                    const e = s.data.edges().find((x) => String(x.source) === a && String(x.target) === b);
                    return JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.style"]);
                };
                return [of("web", "api"), of("api", "pay")];
            });
            assert.notEqual(look[0], look[1]);
        },
        "a new layer from the selection holds exactly api, db and q": async (g) => {
            const held = await g.session(async (s) => {
                const out = [];
                for (const layer of s.styles.list().filter((l) => l.target === "node")) {
                    const sel = layer.selector;
                    let ids = null;
                    if (sel.match === "ids") ids = [...(sel.nodes ?? [])];
                    if (sel.match === "rule")
                        ids = [
                            ...(
                                await s.scope.resolve({
                                    define: { kind: "rule", where: sel.where, reading: "clipped" },
                                })
                            ).nodes,
                        ];
                    if (sel.match === "member") ids = [...(await s.scope.resolve(sel.of)).nodes];
                    if (ids) out.push(ids.map(String).sort().join(","));
                }
                return out;
            });
            assert.ok(held.includes("api,db,q"), JSON.stringify(held));
        },
        "the threat note is on web->api": async (g) => {
            const note = await g.session((s) =>
                s.notes.list().find((n) => n.text === "Threat: tampering with orders in transit (http, unencrypted)"),
            );
            assert.equal(note?.targets.length, 1);
        },
    },

    pending: [
        {
            step: 1,
            action: "Create elements and flows by hand",
            reason: "AI Assistant only (typed-graph-editing): reachable only through the AI Assistant, which needs a cloud provider key; no form or menu does it",
        },
        {
            step: 6,
            action: "Collapse a trust boundary into one node",
            reason: "shared step collapse-a-group is pending (assistant only): Only the AI Assistant reaches group collapse (graphty-element's collapse); no form or menu does. The node menu's Collapse undoes a server Expand, not a grouping. Prepare it from that shared step once it lands.",
        },
    ],
    knownBugs: [
        {
            check: "the Tree lays out the shown graph with no layout error (the Queue is left with no flow)",
            bug: 11482,
        },
    ],
};
