/**
 * W278 Install to an Embedded, Data-Bound, Styled, Interactive Graph (React): a developer mounts
 * graphty-element in a React page bound to the product's records, styled by type and score. Mounting
 * it and reacting to its layout events are developer work outside the app (pending); in the app the
 * test checks the preview of the same binding and styling. Data: fixtures/product-records.graphml (8
 * records p1-p8: 3 services, 3 teams, 2 customers, distinct scores; 10 owns or uses edges).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W278.
 */
import assert from "node:assert/strict";

import { bind } from "../fixtures/prepared-state.mjs";

export default {
    id: "W278",
    name: "Install to an Embedded, Data-Bound, Styled, Interactive Graph (React)",
    data: "fixtures/product-records.graphml (8 nodes, 10 edges)",

    async prepare(p) {
        await p.openFile("product-records.graphml");
        // apply-a-layout: force with the app's starting seed, settled
        await p.session(async (s) => {
            await s.layout.set("force", { options: { seed: 1 } });
            await s.layout.settle();
        });
        await bind(p, { channel: "node.color", column: "type" });
        await bind(p, { channel: "node.size", column: "score" });
        await bind(p, { channel: "edge.color", column: "relationship" });
    },

    async walk() {},

    checks: {
        "every record keeps its stable id p1-p8": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes()
                        .map((n) => String(n.id))
                        .sort(),
                ),
                ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"],
            ),
        "services share one color, teams another, customers a third": async (g) => {
            const byType = await g.session((s) => {
                const out = {};
                for (const n of s.data.nodes()) {
                    out[n.type] ??= new Set();
                    out[n.type].add(JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]));
                }
                return Object.fromEntries(Object.entries(out).map(([type, colors]) => [type, [...colors]]));
            });
            for (const type of ["service", "team", "customer"])
                assert.equal(byType[type]?.length, 1, `${type}: ${JSON.stringify(byType)}`);
            assert.equal(new Set([byType.service[0], byType.team[0], byType.customer[0]]).size, 3);
        },
        "node size grows with score": async (g) => {
            const rows = await g.session((s) =>
                s.data.nodes().map((n) => [n.score, s.styles.explain({ node: n.id }).merged["node.size"]]),
            );
            const sorted = [...rows].sort((a, b) => a[0] - b[0]);
            for (let i = 1; i < sorted.length; i++)
                assert.ok(sorted[i][1] > sorted[i - 1][1], `size by score: ${JSON.stringify(sorted)}`);
        },
        "owns and uses edges are drawn in different colors": async (g) => {
            const byRel = await g.session((s) => {
                const out = {};
                for (const e of s.data.edges()) {
                    out[e.relationship] ??= new Set();
                    out[e.relationship].add(JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.color"]));
                }
                return Object.fromEntries(Object.entries(out).map(([rel, colors]) => [rel, [...colors]]));
            });
            assert.equal(byRel.owns?.length, 1, JSON.stringify(byRel));
            assert.equal(byRel.uses?.length, 1, JSON.stringify(byRel));
            assert.notEqual(byRel.owns[0], byRel.uses[0]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Install graphty-element and mount it in a React component",
            reason: "element-only (framework-neutral-embedding): a developer task outside the app",
        },
        {
            step: 2,
            action: "React to layout lifecycle events and add custom widgets",
            reason: "element-only (layout-lifecycle-events): graphty-element emits them, no app control reaches them",
        },
    ],
    knownBugs: [],
};
