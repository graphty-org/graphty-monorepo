/**
 * W87 Requirement Traceability and Automatic Diagram Layout: SysML elements (requirements, blocks,
 * tests) and their relations (derive, satisfy, verify, contain). An engineer builds the relation
 * map around a changed requirement and finds the requirements no block satisfies.
 *
 * Where the plan differs from the app: the plan counts satisfy edges with a Structure step
 * ("Incoming edges at a node", 0 to 0) restricted to satisfy links. The node card's attribute list
 * offers a step on the edges a node touches instead ("Edges (nodes touching)": rel), so the walk
 * takes out every node touching a satisfy edge and then keeps the requirements. (Taken the other way
 * round, a step on rel after "type is requirement" lists only the derive edges, the ones between
 * two requirements.) Only blocks satisfy a
 * requirement, so a requirement touching a satisfy edge is one with an incoming satisfy edge.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W87.
 */
import assert from "node:assert/strict";

import { bindStyle, loadTables } from "../prepare-data.mjs";
import {
    canvasTool,
    filterDone,
    filterStep,
    filterToNeighbors,
    filterValues,
    find,
    follow,
    newFilter,
    place,
    stepExcept,
    useFilter,
} from "../steps.mjs";

export default {
    id: "W87",
    name: "Requirement Traceability and Automatic Diagram Layout",
    data: "fixtures/sysml-elements.csv (40 elements) and fixtures/sysml-rels.csv (derive, satisfy, verify, contain)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "sysml-elements.csv",
            edges: "sysml-rels.csv",
            // declare-a-field-role: rel is the edges' Kind
            roles: {
                nodes: { key: "id" },
                edges: { source: { column: "source" }, target: { column: "target" }, kind: "rel" },
            },
            directed: true,
        });
        await bindStyle(p, "node.shape", "type");
        await bindStyle(p, "edge.color", "rel");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [40, 36]);
    },

    async walk(u) {
        await u.step("1. Build the relation map from the changed requirement", async () => {
            await find(u, "R-12");
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("button", { name: /^Degree/ })
                .click();
            await u.page.getByRole("spinbutton", { name: "Hops" }).click();
            await u.key("Control+a");
            await u.type("2");
            await u.key("Tab");
            await follow(u, "All");
            await filterToNeighbors(u);
            await canvasTool(u, "Layout").click();
            await u.page
                .getByRole("listbox", { name: "Layouts" })
                .getByRole("option", { name: /^Rings around a node/ })
                .click();
            await u.page
                .getByRole("form", { name: "Rings around a node" })
                .getByRole("button", { name: "Apply" })
                .click();
            // the neighborhood card: R-12 and the 8 elements within two hops of it
            await u.page.getByRole("button", { name: /^Filter: 9 of 40 nodes/ }).waitFor();
        });
        await u.step("2. Find requirements with no satisfy edge", async () => {
            await place(u, "Data");
            await useFilter(u, null, false);
            await newFilter(u, "nodes");
            // every node touching a satisfy edge taken out, then the requirements kept
            await filterStep(u, "rel");
            await filterValues(u, "rel", ["satisfy"]);
            await stepExcept(u, "nodes", "rel");
            await filterStep(u, "type", "Keep");
            await filterValues(u, "type", ["requirement"]);
            await filterDone(u);
        });
    },

    checks: {
        "R-12 sits at the center of the rings": async (g) => {
            const at = await g.session((s) => {
                const p = s.positions.get("R-12");
                return { layout: s.layout.id ?? null, x: p.x, y: p.y };
            });
            assert.ok(Math.abs(at.x) < 1e-6 && Math.abs(at.y) < 1e-6, `R-12 at ${JSON.stringify(at)}`);
        },
        "only R-21 remains visible: no block satisfies it": async (g) =>
            assert.deepEqual(await g.session((s) => s.data.nodes({ scope: "visible" }).map((n) => n.id)), ["R-21"]),
    },

    pending: [
        {
            step: 3,
            action: "A traceability matrix with gaps as empty rows",
            reason: "matrix-view (missing): shared step show-an-adjacency-matrix is pending",
        },
        {
            step: 4,
            action: "Nested block layout with ports on borders and orthogonal connectors",
            reason: "orthogonal-port-layout (no orthogonal routing or compound nodes with ports)",
        },
        {
            step: 5,
            action: "Open a SysML v2 model from the Systems Modeling API",
            reason: "dependency-format-import (missing reader)",
        },
    ],
    knownBugs: [],
};
