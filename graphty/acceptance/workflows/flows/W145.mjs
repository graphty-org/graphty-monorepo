/**
 * W145 Preparing a Perspective and Saved Queries for Non-Technical Colleagues: an analyst sets up
 * a sample for colleagues: colors by kind, two ready filter cards left off, a saved Overview
 * camera, a column renamed to a business term and another hidden, and the legend. The walk renames
 * and hides the columns in the table and shows the legend. A perspective object and deep links are
 * pending.
 *
 * The plan's deliverable reopens the saved project in a fresh page; a test has one base open, so
 * the checks read the saved project's text (session.project.save, what Save writes) for what the
 * reopened project would hold. Coloring the edges by their release date (bind-an-edge-style-to-a-column,
 * edge.color by released) is listed as pending and not prepared: graphty-element has no default
 * drawing for a time column on any channel and refuses it (E_UNSUPPORTED, measurement "time";
 * graphty-element/src/session/styles/EncodingSpec.ts chooseDefault), and the app's Style panel
 * offers no other way to bind it (bug #11422).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W145.
 */
import assert from "node:assert/strict";

import { canvasTool } from "../steps.mjs";
import { bind, hopsRule } from "../fixtures/prepared-state.mjs";

export default {
    id: "W145",
    name: "Preparing a Perspective and Saved Queries for Non-Technical Colleagues",
    data: "Sample 'Marvel films' (210 nodes, 582 edges)",

    async prepare(p) {
        await p.openSample("Marvel films");
        await bind(p, { channel: "node.color", column: "kind" });
        await p.session(
            async (s, a) => {
                // add-a-filter-card twice, both saved switched off
                const films = await s.visibility.addCondition({
                    effect: "keep",
                    name: "Films",
                    rule: { kind: "categories", attribute: "data.kind", values: ["film"] },
                });
                await s.visibility.updateCondition(films.id, { on: false });
                const pick = await s.visibility.addCondition({
                    effect: "keep",
                    name: "Around my pick",
                    rule: a.pick,
                });
                await s.visibility.updateCondition(pick.id, { on: false });
                // save-and-open-a-camera-view: Overview
                await s.views.save([{ name: "Overview" }]);
            },
            { pick: hopsRule("selection", "all", 1) },
        );
    },

    async walk(u) {
        await u.step("4. Rename a column to a business term and hide another", async () => {
            await u.key("Shift+T");
            await u.page.getByRole("tab", { name: "Nodes", exact: true }).click();
            await u.page.getByRole("button", { name: "Options for name", exact: true }).click();
            await u.page.getByRole("menuitem", { name: /^Rename/ }).click();
            // The pop-over focuses the field with the old name selected once the menu has handed focus
            // back (graphty/src/workspace/table/HeaderCell.tsx, RenamePopover), so typing replaces it.
            // Not Ctrl+A: the pop-over sits inside the table's grid, whose Select all rows takes Ctrl+A
            // from the field (bug #11606).
            const field = u.page.getByRole("textbox", { name: "Column name" });
            await field.and(u.page.locator(":focus")).waitFor();
            await u.type("Title");
            await u.key("Enter");
            await u.page.getByRole("button", { name: /^Columns: \d+ of \d+/ }).click();
            // the Columns menu lists each column as a menu item check box
            await u.page.getByRole("menuitemcheckbox", { name: "kind", exact: true }).click();
            await u.key("Escape");
        });
        await u.step("5. Show the legend", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    checks: {
        "the node column reads Title and kind is hidden": async (g) => {
            const { names, hidden } = await g.session((s) => ({
                names: s.data
                    .attributes()
                    .filter((a) => a.kind === "node")
                    .map((a) => a.plainName),
                hidden: s.data.hiddenColumns().map((c) => `${c.kind}:${c.name}`),
            }));
            assert.ok(names.includes("Title") && !names.includes("name"), JSON.stringify(names));
            assert.ok(hidden.includes("node:kind"), JSON.stringify(hidden));
            const headers = await g.page.getByRole("columnheader").allInnerTexts();
            assert.ok(
                headers.some((h) => h.includes("Title")),
                JSON.stringify(headers),
            );
            assert.ok(!headers.some((h) => h.trim() === "kind"), JSON.stringify(headers));
        },
        "the legend lists film and actor": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const values = await g.session((s) =>
                s.styles
                    .legend()
                    .find((b) => b.channel === "node.color" && b.kind === "categorical")
                    .swatches.map((w) => String(w.value))
                    .sort(),
            );
            assert.deepEqual(values, ["actor", "film"]);
        },
        "the saved project keeps the two cards switched off, the Overview camera, the kind colors and the columns":
            async (g) => {
                const saved = await g.session(async (s) => {
                    const text = (await s.project.save({ format: 1 })).text;
                    return {
                        text,
                        cards: s.visibility.conditions.map((c) => ({ name: c.name, on: c.on })),
                        views: s.views.has("Overview"),
                    };
                });
                assert.deepEqual(saved.cards.map((c) => [c.name, c.on]).sort(), [
                    ["Around my pick", false],
                    ["Films", false],
                ]);
                assert.ok(saved.views, "the Overview camera is kept");
                for (const word of ['"Films"', '"Around my pick"', '"Overview"', '"Title"', "data.kind"])
                    assert.ok(saved.text.includes(word), `the saved project holds ${word}`);
            },
        "the whole sample is shown with the cards off": async (g) =>
            assert.deepEqual(
                await g.session((s) => [s.visibility.summary.visibleNodes, s.data.nodes({ scope: "graph" }).length]),
                [210, 210],
            ),
    },

    pending: [
        {
            step: "prepared",
            action: "Prepared shared step bind-an-edge-style-to-a-column: edge color by released",
            reason: 'graphty-element has no default drawing for a time column: proposeEncoding refuses edge.color by released (E_UNSUPPORTED, measurement time; EncodingSpec.ts chooseDefault, "Time has no default yet"), and the app\'s Style panel lists the column as unusable (bug #11422)',
        },
        {
            step: 11,
            action: "Bundle labels, properties and types into one role-scoped perspective file",
            reason: "missing capability curated-perspectives: no perspective object",
        },
        {
            step: 12,
            action: "Make a deep link that runs a search",
            reason: "missing capability deep-links: the app reads no such link",
        },
    ],
    knownBugs: [],
};
