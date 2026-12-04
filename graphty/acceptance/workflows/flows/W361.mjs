/**
 * W361 Name Normalization and Entity Cleanup: a people table with a repeated person, a shared
 * mailbox and two aliases, cleaned reversibly. Prepared: the people and messages loaded (unknown
 * message ends added), the aliases of fixtures/aliases.csv merged into the people they name
 * ('A. Reyes' into p01, 'b.okafor@org' into p02), Degree run and a "No shared mailboxes" card. The
 * walk merges the two Esther Lin rows (p05 twice, once with a trailing space) with the issue's
 * Merge rows, takes it back with the header's Undo and puts it back with Redo: "reversibly" is the
 * deliverable, so both shared mechanics are walked.
 *
 * The walk takes the plan's route: the Table (Shift+T), its "With issues" rows, then Merge rows in
 * the id column's menu, under the repeated-id issue its warning names.
 *
 * Data: fixtures/people-aliased-dup.csv (16 rows: the studio's people.csv, p05 again as
 * "Esther Lin ", info@org and the two alias rows) and the studio's messages.csv (23 rows; p11 ->
 * p13 adds p13).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W361.
 */
import assert from "node:assert/strict";

import { runFor } from "../prepare-analysis.mjs";
import { card, loadWithRoles, rowsOf } from "../fixtures/process-map-state.mjs";

const ALIASES = rowsOf("aliases.csv");
let beforeAliases = null;

export default {
    id: "W361",
    name: "Name Normalization and Entity Cleanup",
    data: "fixtures/people-aliased-dup.csv (Key id) and the studio's messages.csv (From from, To to, Weight emails), directed, unmatched ends added; fixtures/aliases.csv",

    async prepare(p) {
        await p.openFile("messages.csv");
        await loadWithRoles(p, {
            nodes: "people-aliased-dup.csv",
            edges: "messages.csv",
            node: { key: "id", label: "name" },
            edge: { source: "from", target: "to", weight: "emails" },
            directed: true,
            unmatched: "add",
        });
        beforeAliases = await p.session((s) => s.data.nodes().length);
        // merge-matching-nodes, the alias table: each alias folded into the entity it names
        await p.session(async (s, rows) => {
            for (const { alias, entity } of rows) await s.data.mergeNodes([entity, alias], { into: entity });
        }, ALIASES);
        await runFor(p, "degree", "Degree");
        await card(p, "No shared mailboxes", "nodes", [
            { op: "except", rule: { kind: "categories", attribute: "data.team", values: ["Shared mailbox"] } },
        ]);
    },

    async walk(u) {
        await u.step("7. Merge the two Esther Lin rows, undo the merge, then redo it", async () => {
            await u.key("Shift+T");
            const region = u.page.getByRole("region", { name: "Table" });
            await region.getByRole("tab", { name: "Nodes", exact: true }).click();
            await region.getByText(/^With issues /).click();
            await region.getByRole("img", { name: "Issues in id" }).waitFor();
            await region.getByRole("button", { name: "Options for id", exact: true }).click();
            await u.page.getByRole("menuitemradio", { name: "Merge rows", exact: true }).click();
            await u.page.getByRole("button", { name: /^Undo/, disabled: false }).click();
            await u.page.getByRole("button", { name: /^Redo/, disabled: false }).click();
            await u.page.getByRole("button", { name: /^Redo/, disabled: true }).waitFor();
        });
    },

    checks: {
        "before the alias merge the graph held 16 people": async () => assert.equal(beforeAliases, 16),
        "the aliases are folded into p01 and p02": async (g) => {
            const ids = await g.session((s) => s.data.nodes().map((n) => String(n.id)));
            assert.ok(!ids.includes("A. Reyes") && !ids.includes("b.okafor@org"), ids.join(" "));
            assert.ok(ids.includes("p01") && ids.includes("p02"));
        },
        "after Redo the repeated p05 is merged: no open repeated-id issue": async (g) => {
            const r = await g.session((s) =>
                s.data
                    .issues({ includeFixed: true, includeIgnored: true })
                    .filter((i) => i.code === "repeated-id")
                    .map((i) => ({ status: i.status, fixedBy: i.fixedBy ?? null })),
            );
            assert.deepEqual(r, [{ status: "fixed", fixedBy: "merge-rows" }]);
        },
        "one p05 node holds both rows' messages": async (g) => {
            const r = await g.session((s) => ({
                nodes: s.data.nodes().filter((n) => String(n.id).trim() === "p05").length,
                edges: s.data.edges().filter((e) => e.source === "p05" || e.target === "p05").length,
            }));
            assert.deepEqual(r, { nodes: 1, edges: 3 });
        },
        "14 people, 13 shown without the shared mailbox": async (g) => {
            const r = await g.session((s) => [
                s.data.nodes({ scope: "graph" }).length,
                s.data.nodes({ scope: "visible" }).length,
            ]);
            assert.deepEqual(r, [14, 13]);
        },
        "Degree ranks the people by how many they write to and hear from": async (g) => {
            const top = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                const path = s.results.path(run.id);
                return s.data
                    .nodes()
                    .map((n) => [String(n.id), s.styles.valueAt({ node: n.id }, path)])
                    .sort((a, b) => b[1] - a[1])[0];
            });
            assert.deepEqual(top, ["p12", 6]);
        },
    },

    pending: [
        {
            step: 7,
            action: "After Undo, the repeated id is listed again and the node count is back",
            reason: "a walk cannot read graphty-element between its steps, so only the state after Redo is checked",
        },
        {
            step: 7,
            action: "The alias merge's lineage names aliases.csv",
            reason: "the alias table join is the source-steps experiment; the prepared merge is session.data.mergeNodes per aliases.csv row, which records no lineage naming that file",
        },
    ],
    knownBugs: [],
};
