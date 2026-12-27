/**
 * W3103 Metabolite Concentration Table to a DSPC Partial Correlation Network: 20 metabolites and 40
 * partial correlations, kept to the significant ones (p below 0.05) with |coef| of 0.2 or more,
 * Connected components computed and edges colored by coef on a diverging scale around 0. The walk
 * reads the largest subnetwork's Over-represented metabolite class. Reading the samples table,
 * mapping names, computing DSPC, width by |coef| and the PDF and SIF exports are pending.
 *
 * Data: fixtures/dspc-nodes.csv (m01-m10 amino acids, m11-m20 lipids and sugars) and
 * fixtures/dspc-edges.csv (25 edges with p below 0.05, 19 of them with |coef| of 0.2 or more; those
 * join m01-m11 into the largest component), built into fixtures/dspc.graphty.json by
 * fixtures/build-law-genealogy-evidence-projects.mjs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W3103.
 */
import assert from "node:assert/strict";

import { run } from "../fixtures/prepared-state.mjs";
import { bindStyle, look } from "../prepare-data.mjs";
import { overRepresented } from "../steps.mjs";

/** The components run's id, set in the prepare. */
let components;

export default {
    id: "W3103",
    name: "Metabolite Concentration Table to a DSPC Partial Correlation Network",
    data: "fixtures/dspc.graphty.json: 20 metabolites with class, 40 partial correlations with coef and p",

    async prepare(p) {
        await p.openProject("dspc.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [20, 40]);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "p below 0.05",
                rule: { kind: "range", attribute: "data.p", max: 0.0499 },
            });
            await s.visibility.addCondition({
                effect: "keep",
                name: "|coef| 0.2 or more",
                rule: {
                    kind: "any",
                    of: [
                        { kind: "range", attribute: "data.coef", max: -0.2 },
                        { kind: "range", attribute: "data.coef", min: 0.2 },
                    ],
                },
            });
        });
        components = await run(p, "components", "Connected components");
        await bindStyle(p, "edge.color", "coef", { midpoint: 0 });
    },

    async walk(u) {
        await u.step("5. Enrich the largest subnetwork's metabolite classes", () =>
            overRepresented(u, "Connected components", "Group 1"),
        );
    },

    checks: {
        "Over-represented lists the class amino acid for Group 1": async (g) => {
            const text = await g.page.getByRole("group", { name: "Over-represented" }).innerText();
            assert.match(text, /class: amino acid/, text);
        },
        "every shown edge has p below 0.05 and |coef| of 0.2 or more": async (g) => {
            const edges = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => [e.p, e.coef]));
            assert.equal(edges.length, 19);
            for (const [p, coef] of edges) assert.ok(p < 0.05 && Math.abs(coef) >= 0.2, `${p} ${coef}`);
        },
        "edge color is diverging around 0: negative and positive edges differ": async (g) => {
            const r = await g.session((s) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
                return {
                    binding: own.encode["edge.color"],
                    edges: s.data.edges({ scope: "visible" }).map((e) => [e.id, e.coef]),
                };
            });
            assert.equal(r.binding.midpoint, 0);
            assert.match(JSON.stringify(r.binding), /coef/);
            const colors = await look(g, "edge", "edge.color");
            const neg = new Set(r.edges.filter(([, c]) => c < 0).map(([id]) => colors[id]));
            const pos = new Set(r.edges.filter(([, c]) => c > 0).map(([id]) => colors[id]));
            for (const c of neg) assert.ok(!pos.has(c), `${c} is drawn for a negative and a positive edge`);
        },
        "a finished components result, its largest group the 11 nodes m01-m11": async (g) => {
            const r = await g.session((s, id) => {
                const res = s.results.get(id);
                const [largest] = s.runs.get(id).result.summary().groups;
                return {
                    status: s.runs.get(id).status,
                    members: s.data
                        .nodes()
                        .filter((n) => res.node(n.id)?.group === largest.group)
                        .map((n) => String(n.id))
                        .sort(),
                };
            }, components);
            assert.equal(r.status, "succeeded");
            assert.deepEqual(
                r.members,
                Array.from({ length: 11 }, (_, i) => `m${String(i + 1).padStart(2, "0")}`),
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Upload the samples-by-metabolites table and check missing values",
            reason: "missing: no reader treats columns as features (open-an-unsupported-format)",
        },
        { step: 2, action: "Map compound names to ids", reason: "pending shared step map-identifiers (missing)" },
        {
            step: 3,
            action: "Compute DSPC partial correlations and p-values",
            reason: "pending shared step build-a-network-from-a-matrix (missing)",
        },
        {
            step: 4,
            action: "Set edge width by the absolute coefficient",
            reason: "missing: no absolute-value mapping for a signed column",
        },
        {
            step: 6,
            action: "Export a PDF report and SIF subnetworks",
            reason: "missing: report is Markdown and there is no SIF writer",
        },
    ],
    knownBugs: [
        // Connected components paints each group with its own layer, so the group row opens that
        // layer's Values tab, which has no Size row and no Over-represented section
        { step: "5. Enrich the largest subnetwork's metabolite classes", bug: 11089 },
    ],
};
