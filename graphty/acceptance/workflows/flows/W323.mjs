/**
 * W323 Recurring Deliverables Regenerated from Refreshed Data: last month's organization network
 * replaced with this month's, the deliverable's setup kept. Prepared: a saved report setup in the
 * browser (before the page loads), the people and messages tables loaded with their roles, a "Scope"
 * card taking out the director, nodes colored by team, a "Monthly" camera, and the messages replaced
 * with the refreshed period. Every runnable step is a shared step or missing, so the test is the
 * prepared state and the deliverable check; the walk only opens Export > Report > Saved, where the
 * deliverable check reads the kept setup. The period-to-period diff and a coverage gate are missing
 * in the app.
 *
 * The loaded source is the node and edge tables as one pair, so the replace hands graphty-element
 * the same pair with the refreshed edge table (people.csv and messages-v2.csv). The report setup is
 * seeded in the app's own shape (graphty/src/workspace/export/reportConfigs.ts: name, title, rowCap,
 * sections); no shared-step test saves one.
 *
 * Data: design/ui/studio/tool/files/people.csv (12 people, id,name,team) and messages.csv (23 rows;
 * its end p13 is not in people.csv), then fixtures/messages-v2.csv (messages.csv without p08>p01,
 * with p12>p05 and p07>p10; 24 rows).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W323.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { bindStyle, fixturePath, loadTables } from "../prepare-data.mjs";

const SETUP = {
    name: "Monthly readout",
    title: "Monthly readout",
    rowCap: 20,
    sections: ["image", "methods", "tables"],
};

export default {
    id: "W323",
    name: "Recurring Deliverables Regenerated from Refreshed Data",
    data: "design/ui/studio/tool/files/people.csv and messages.csv, replaced by fixtures/messages-v2.csv, directed",

    async prepare(p) {
        await p.storage({ "graphty.reportConfigs.v1": [SETUP] });
        await loadTables(p, {
            nodes: "people.csv",
            edges: "messages.csv",
            roles: { nodes: { key: "id", label: "name" }, edges: { source: "from", target: "to", weight: "emails" } },
            directed: true,
        });
        assert.deepEqual(
            await p.session((s) => [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length]),
            [13, 23],
        );
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "exclude",
                name: "Scope",
                rule: { kind: "categories", attribute: "data.team", values: ["Director"] },
            });
        });
        await bindStyle(p, "node.color", "team");
        await p.session(
            async (s, files) => {
                await s.views.save([{ name: "Monthly" }]);
                const key = s.data.sources()[0].key;
                await s.data.replaceSource(key, {
                    config: {
                        nodeFile: new File([files.people], "people.csv", { type: "text/csv" }),
                        edgeFile: new File([files.messages], "messages-v2.csv", { type: "text/csv" }),
                    },
                    name: "messages-v2.csv",
                });
            },
            {
                people: readFileSync(fixturePath("people.csv"), "utf8"),
                messages: readFileSync(fixturePath("messages-v2.csv"), "utf8"),
            },
        );
    },

    async walk(u) {
        await u.step("Deliverable: Export, Report, then open the Saved list", async () => {
            await u.key("Control+e");
            const dialog = u.page.getByRole("dialog", { name: "Export" });
            await dialog.getByRole("grid", { name: "What to export" }).getByText("Report", { exact: true }).click();
            await u.click(dialog.getByRole("combobox", { name: "Saved", exact: true }));
        });
    },

    checks: {
        "after the replace: 24 messages, p08>p01 gone, p12>p05 and p07>p10 present, node ids kept": async (g) => {
            const facts = await g.session((s) => {
                const pairs = new Set(s.data.edges({ scope: "graph" }).map((e) => `${e.source}>${e.target}`));
                return {
                    edges: s.data.edges({ scope: "graph" }).length,
                    gone: !pairs.has("p08>p01"),
                    added: pairs.has("p12>p05") && pairs.has("p07>p10"),
                    // the whole graph: the Scope card hides p12 from what is shown
                    ids: s.data
                        .nodes({ scope: "graph" })
                        .map((n) => String(n.id))
                        .sort(),
                };
            });
            assert.deepEqual(facts, {
                edges: 24,
                gone: true,
                added: true,
                ids: Array.from({ length: 13 }, (_, i) => `p${String(i + 1).padStart(2, "0")}`),
            });
        },
        "the 'Scope' card still hides p12": async (g) =>
            assert.deepEqual(
                await g.session((s) => [
                    s.visibility.conditions.some((c) => c.name === "Scope"),
                    s.visibility.nodes.has("p12"),
                ]),
                [true, false],
            ),
        "the team binding is still on the node Everything layer": async (g) =>
            assert.match(
                await g.session((s) =>
                    JSON.stringify(
                        s.styles.list().find((l) => l.name === "Everything" && l.target === "node").encode?.[
                            "node.color"
                        ] ?? null,
                    ),
                ),
                /team/,
            ),
        "the 'Monthly' view exists": async (g) => assert.ok(await g.session((s) => s.views.has("Monthly"))),
        "Export > Report > Saved still lists the seeded setup": async (g) =>
            assert.deepEqual(await g.page.getByRole("option").allInnerTexts(), [SETUP.name]),
        "the last import is the replace: 24 edge records read": async (g) => {
            const report = await g.session((s) => {
                const r = s.data.lastImport();
                return r && { edgeRecords: r.counts.edgeRecords, rejected: r.counts.rejected };
            });
            assert.deepEqual(report, { edgeRecords: 24, rejected: 0 });
        },
    },

    pending: [
        {
            step: 10,
            action: "Show the period-to-period diff and suppress small counts",
            reason: "graph-diff (element-only): graphty-element diffs graphs; the app shows only the replace receipt; small-count suppression missing",
        },
        {
            step: 11,
            action: "Coverage gate before publishing comparisons",
            reason: "comparison-coverage-gate (missing): no coverage gate",
        },
    ],
    knownBugs: [],
};
