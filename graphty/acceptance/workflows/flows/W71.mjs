/**
 * W71 Healthcare Cluster Investigation from Patient Movements: patient contact edges computed
 * outside the app (days shared on a ward), with Louvain and Degree already run. An infection
 * preventionist compares a contact community with plasmid lineage and finds which hospital
 * concentrates the contacts.
 *
 * The plant: the largest contact community (12 patients) holds 8 of the 10 carriers of plasmid
 * lineage pA, and the 5 highest-degree patients are all at hospital H2.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W71.
 */
import assert from "node:assert/strict";

import { weightMeaning } from "../prepare.mjs";
import { loadTables, runAlgorithm } from "../prepare-data.mjs";
import { layerAction, table, tableColumns, tableSort } from "../steps.mjs";

export default {
    id: "W71",
    name: "Healthcare Cluster Investigation from Patient Movements",
    data: "fixtures/ward-patients.csv (30 patients) and fixtures/ward-contacts.csv (days_shared, ward)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "ward-patients.csv",
            edges: "ward-contacts.csv",
            roles: {
                nodes: { key: "id" },
                edges: { source: { column: "source" }, target: { column: "target" }, weight: "days_shared" },
            },
            directed: false,
        });
        await weightMeaning(p, "strength");
        await runAlgorithm(p, "louvain", "Louvain");
        await runAlgorithm(p, "degree", "Degree");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [30, 93]);
    },

    async walk(u) {
        await u.step("3. Compare a contact community with plasmid lineage", async () => {
            await layerAction(u, "Group 1", "Select what it paints", "Louvain");
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("tab", { name: "Values", exact: true })
                .click();
        });
        await u.step("4. Find which hospital concentrates the weighted contacts", async () => {
            await table(u, "Nodes");
            await tableColumns(u, ["hospital", "Degree"]);
            await tableSort(u, "Degree", "descending");
        });
    },

    checks: {
        "the community has a result on every patient": async (g) =>
            assert.equal(
                await g.session((s) => {
                    const result = s.results.get(s.runs.list().find((r) => r.algorithm === "louvain").id);
                    return s.data.nodes().filter((n) => result.node(n.id) === undefined).length;
                }),
                0,
            ),
        "the Group 1 selection holds 8 carriers of pA": async (g) => {
            const st = await g.session((s) => {
                const ids = new Set(s.selection.nodes);
                return {
                    size: ids.size,
                    pA: s.data.nodes().filter((n) => ids.has(n.id) && n.plasmid_lineage === "pA").length,
                };
            });
            assert.equal(st.size, 12, "Group 1 is the 12-patient community");
            assert.equal(st.pA, 8);
        },
        "the inspector Summary's plasmid_lineage row shows pA on 8 of them": async (g) =>
            assert.match(
                await g.page
                    .getByRole("complementary", { name: "Inspector" })
                    .getByRole("group", { name: "plasmid_lineage", exact: true })
                    .innerText(),
                /\bpA\D*\b8\b/,
            ),
        "the Table's top 5 rows by Degree are all at hospital H2": async (g) => {
            const rows = await g.page
                .getByRole("region", { name: "Table" })
                .getByRole("grid", { name: "Nodes" })
                .getByRole("row")
                .allInnerTexts();
            const top = rows.slice(1, 6);
            assert.equal(top.length, 5);
            for (const r of top) assert.match(r, /\bH2\b/, r);
        },
    },

    pending: [
        {
            step: 1,
            action: "Derive contact edges from ward stay intervals",
            reason: "interval-overlap-edges (missing)",
        },
        {
            step: 2,
            action: "Run Walktrap as in the reference study",
            reason: "community-detection: Walktrap is missing from run-an-algorithm",
        },
        {
            step: 5,
            action: "Project patients to facilities sharing patients in a window",
            reason: "bipartite-projection (no projection of a loaded two-mode graph or time windowing)",
        },
    ],
    knownBugs: [],
};
