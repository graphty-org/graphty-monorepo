/**
 * W319 Public Health Cluster Communication without Network Diagrams: case clusters profiled for a
 * line list and aggregate tables. Prepared: the case and contact tables loaded (undirected),
 * Connected components, the cases' onset as their time, and a "Clusters of 5+" card keeping the
 * components of c01 and c07. The walk opens the components result in Data > Calculated and its
 * biggest group, and reads what is over-represented there. Aggregating with small-cell suppression
 * and handling marks are missing in the app.
 *
 * Data: fixtures/cases.csv (c01..c14: c01..c06 are 50+ and F, the rest M; onset every second day from
 * 2024-02-01) and fixtures/contacts.csv (11 contacts: components of 6, 5, 2 and 1).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W319.
 */
import assert from "node:assert/strict";

import { runFor } from "../prepare-analysis.mjs";
import { loadTables } from "../prepare-data.mjs";
import { place } from "../steps.mjs";

const CASES = Array.from({ length: 11 }, (_, i) => `c${String(i + 1).padStart(2, "0")}`);

export default {
    id: "W319",
    name: "Public Health Cluster Communication without Network Diagrams",
    data: "fixtures/cases.csv (14 cases) and fixtures/contacts.csv (11 contacts), undirected",

    async prepare(p) {
        await loadTables(p, {
            nodes: "cases.csv",
            edges: "contacts.csv",
            roles: { nodes: { key: "id" }, edges: { source: "source", target: "target" } },
            directed: false,
        });
        assert.deepEqual(
            await p.session((s) => [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length]),
            [14, 11],
        );
        const components = await runFor(p, "components", "Connected components");
        await p.session(async (s, run) => {
            await s.time.setField({ nodes: { start: "data.onset" } }, { asDates: true });
            const path = s.results.path(run);
            const groupOf = (id) => s.styles.valueAt({ node: id }, path);
            await s.visibility.addCondition({
                effect: "keep",
                name: "Clusters of 5+",
                rule: {
                    kind: "any",
                    of: ["c01", "c07"].map((id) => ({
                        kind: "range",
                        attribute: path,
                        min: groupOf(id),
                        max: groupOf(id),
                    })),
                },
            });
        }, components);
    },

    async walk(u) {
        await u.step("3. Profile clusters: size, members, demographics", async () => {
            await place(u, "Data");
            await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
            await u.page
                .getByRole("list", { name: "Results" })
                .getByRole("button", { name: /^Connected components/ })
                .first()
                .click();
            const panel = u.page.getByRole("complementary", { name: "Inspector" });
            await u.click(panel.getByRole("tab", { name: "Values", exact: true }));
            await u.click(panel.getByRole("button", { name: /^Group 1\b/ }).first());
            await u.click(panel.getByRole("tab", { name: "Values", exact: true }));
            // the group's size and members; its over-represented values are read by the check
            await panel.getByRole("heading", { name: "Members", level: 3 }).waitFor();
        });
    },

    checks: {
        "the component sizes are 6, 5, 2 and 1, and the size-6 group is c01..c06": async (g) => {
            const groups = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "components");
                const path = s.results.path(run.id);
                const by = {};
                for (const n of s.data.nodes({ scope: "graph" })) {
                    const group = s.styles.valueAt({ node: n.id }, path);
                    by[group] = [...(by[group] ?? []), String(n.id)];
                }
                return Object.values(by).map((ids) => ids.sort());
            });
            assert.deepEqual(
                groups.map((ids) => ids.length).sort((a, b) => b - a),
                [6, 5, 2, 1],
            );
            assert.deepEqual(
                groups.find((ids) => ids.length === 6),
                ["c01", "c02", "c03", "c04", "c05", "c06"],
            );
        },
        "the biggest group's over-represented values include age_group 50+ and sex F": async (g) => {
            const section = g.page.getByRole("group", { name: "Over-represented", exact: true });
            // counted, not waited on: a missing section (issue 11089) fails here instead of hanging
            assert.ok((await section.count()) > 0, "the group's inspector has an Over-represented section");
            const text = await section.innerText();
            assert.match(text, /50\+/);
            assert.match(text, /\bF\b/);
        },
        "the line list (Scope 'Shown') is the 11 cases c01..c11": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.visibility.nodes].map(String).sort()), CASES),
        "the timeline runs from 2024-02-01 to 2024-02-27": async (g) => {
            const t = await g.session((s) => {
                const extent = s.time.extent();
                return {
                    from: extent.from === s.time.parse("2024-02-01"),
                    last: extent.to > s.time.parse("2024-02-27") && extent.to <= s.time.parse("2024-02-28"),
                };
            });
            assert.deepEqual(t, { from: true, last: true });
        },
    },

    pending: [
        {
            step: 7,
            action: "Aggregate to cluster level and suppress small cells",
            reason: "privacy-aggregation (missing): no aggregation or small-cell suppression",
        },
        {
            step: 9,
            action: "Mark outputs with handling caveats",
            reason: "deliverable-handling-marking (missing): no handling marking",
        },
    ],
    knownBugs: [
        {
            check: "the biggest group's over-represented values include age_group 50+ and sex F",
            bug: 11089,
        },
    ],
};
