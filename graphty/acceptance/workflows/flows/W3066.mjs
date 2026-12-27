/**
 * W3066 Kinase Activity Inference and Kinase-Substrate Network from Phosphoproteomics: 45
 * phosphosites and the 6 kinases that act on them (the links' kinase ends added as nodes), each
 * kinase's activity score joined from outside, kept to the sites and the significant kinases
 * (fdr below 0.05), nodes left with no edge filtered out, the kinases colored by z (diverging around
 * 0) and sized by degree, the sites colored by log2fc (diverging around 0), drawn top to bottom
 * (Layered, Graphviz). The walk shows the legend. Recording the database release, scoring kinases
 * in the app and coverage flags are pending.
 *
 * Data: fixtures/ks-sites.csv, fixtures/ks-links.csv and fixtures/ks-scores.csv (K1-K3 significant;
 * S07 acted on by K1 and K2; S41-S45 in no link), built into fixtures/kinase.graphty.json by
 * fixtures/build-law-genealogy-evidence-projects.mjs with the Kind role on the "kind" column.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W3066.
 */
import assert from "node:assert/strict";

import { legendShows } from "../prepare-data.mjs";
import { legend } from "../steps.mjs";

/** The isolated count read before the filters, set in the prepare. */
const SAVED = {};

export default {
    id: "W3066",
    name: "Kinase Activity Inference and Kinase-Substrate Network from Phosphoproteomics",
    data: "fixtures/kinase.graphty.json: 45 sites and 6 kinases (z, fdr), 55 kinase-site links",

    async prepare(p) {
        await p.openProject("kinase.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [51, 55]);
        SAVED.isolated = await p.session((s) => s.data.statistics({ scope: "all" }).components.isolatedCount);
        await p.session(async (s) => {
            // run-an-algorithm: Degree over the whole graph, before the filters; no run layer, so
            // nothing paints over the bindings below
            const degree = await s.runs.start("degree", { direction: "total" }, { style: false });
            await s.visibility.addCondition({
                effect: "keep",
                name: "Sites and significant kinases",
                rule: {
                    kind: "any",
                    of: [
                        { kind: "categories", attribute: "data.kind", values: ["site"] },
                        { kind: "range", attribute: "data.fdr", max: 0.0499 },
                    ],
                },
            });
            await s.visibility.addCondition({ effect: "exclude", name: "No edges", rule: { kind: "isolated" } });
            const propose = (column, channel, extra = {}) => {
                const spec =
                    column === degree
                        ? { run: degree.runId, field: "value" }
                        : { column: { kind: "node", name: column } };
                const proposal = s.styles.proposeEncoding({ ...spec, channel });
                if (!proposal.ok) throw new Error(`no ${channel} binding by ${column}: ${JSON.stringify(proposal)}`);
                return { ...proposal.binding, ...extra };
            };
            const of = (kind) => ({
                match: "rule",
                where: { kind: "categories", attribute: "data.kind", values: [kind] },
            });
            await s.styles.add({
                name: "Kinases",
                target: "node",
                selector: of("kinase"),
                encode: {
                    "node.color": propose("z", "node.color", { midpoint: 0 }),
                    "node.size": propose(degree, "node.size"),
                },
            });
            await s.styles.add({
                name: "Sites",
                target: "node",
                selector: of("site"),
                encode: { "node.color": propose("log2fc", "node.color", { midpoint: 0 }) },
            });
            await s.layout.set("graphviz-dot", { options: { rankdir: "TB" } });
            await s.layout.settle();
        });
    },

    async walk(u) {
        await u.step("4. Show the legend for the figure", () => legend(u));
    },

    checks: {
        "the key card shows the z scale and the log2fc scale": (g) =>
            legendShows(g, [
                ["node.color", "z"],
                ["node.color", "log2fc"],
            ]),
        "before the filters, 5 sites were in no link": () => assert.equal(SAVED.isolated, 5),
        "the shown kinases are K1-K3, and every shown site links to one of them": async (g) => {
            const r = await g.session((s) => {
                const shown = s.data.nodes({ scope: "visible" });
                const kinases = shown
                    .filter((n) => n.kind === "kinase")
                    .map((n) => String(n.id))
                    .sort();
                const linked = new Set(
                    s.data
                        .edges()
                        .filter((e) => kinases.includes(String(e.source)))
                        .map((e) => String(e.target)),
                );
                return {
                    kinases,
                    orphans: shown.filter((n) => n.kind === "site" && !linked.has(String(n.id))).map((n) => n.id),
                };
            });
            assert.deepEqual(r, { kinases: ["K1", "K2", "K3"], orphans: [] });
        },
        "the kinases sit on another rank than the sites": async (g) => {
            const r = await g.session((s) => {
                const shown = s.data.nodes({ scope: "visible" });
                const ys = (kind) =>
                    new Set(
                        shown.filter((n) => n.kind === kind).map((n) => Math.round(s.positions.get(n.id).y * 1000)),
                    );
                return { kinase: [...ys("kinase")], site: [...ys("site")] };
            });
            for (const y of r.kinase) assert.ok(!r.site.includes(y), JSON.stringify(r));
        },
        "S07 has in-degree 2, from K1 and K2": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .edges()
                        .filter((e) => e.target === "S07")
                        .map((e) => String(e.source))
                        .sort(),
                ),
                ["K1", "K2"],
            ),
    },

    pending: [
        {
            step: 1,
            action: "Record the kinase-substrate source release",
            reason: "pending shared step record-a-dataset-version (missing)",
        },
        {
            step: 2,
            action: "Score kinase activity in the app",
            reason: "missing capability target-set-activity-scoring (scores are joined from outside)",
        },
        {
            step: 3,
            action: "Flag kinases resting on few measured substrates",
            reason: "missing capability annotation-coverage-flags",
        },
    ],
    knownBugs: [
        // The Isolated rule reads the whole graph, so the 20 sites (S21-S40) linked only to K4-K6,
        // which the first card hides, are not dropped: they stay shown with no shown edge, and the
        // shown-nodes-only Layered layout puts them on the kinases' top rank. Fixed on master by
        // pull request #11414, not yet merged into this branch: remove both markers once it is
        { check: "the shown kinases are K1-K3, and every shown site links to one of them", bug: 11397 },
        { check: "the kinases sit on another rank than the sites", bug: 11397 },
    ],
};
