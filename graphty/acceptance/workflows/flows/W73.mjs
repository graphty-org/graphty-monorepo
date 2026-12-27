/**
 * W73 Probabilistic Who-Infected-Whom Reconstruction: a posterior from an outside sampler, each edge
 * a candidate infector with its probability (the candidates of one case sum to 1). An analyst draws
 * probability as width and opacity, dashes the unlikely edges, reads one case's alternatives and
 * keeps only the consensus parents.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W73.
 */
import assert from "node:assert/strict";

import { weightMeaning } from "../prepare.mjs";
import { bindStyle, loadTables, look, rises } from "../prepare-data.mjs";
import {
    addCondition,
    filterDone,
    filterRange,
    filterStep,
    find,
    follow,
    newFilter,
    newLayer,
    openWhich,
    place,
} from "../steps.mjs";

export default {
    id: "W73",
    name: "Probabilistic Who-Infected-Whom Reconstruction",
    data: "fixtures/who-infected.csv (w00 the index case and w01 to w20, each with 1 to 3 candidate infectors)",

    async prepare(p) {
        await loadTables(p, {
            edges: "who-infected.csv",
            roles: { edges: { source: { column: "source" }, target: { column: "target" }, weight: "probability" } },
            directed: true,
        });
        await weightMeaning(p, "strength");
        await bindStyle(p, "edge.width", "probability");
        await bindStyle(p, "edge.opacity", "probability");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [21, 43]);
    },

    async walk(u) {
        await u.step("2. Dash edges below 0.5 probability with a conditional layer", async () => {
            await newLayer(u);
            await u.page.getByRole("tab", { name: "Edge", exact: true }).click();
            await openWhich(u);
            await addCondition(u, "probability");
            await filterRange(u, "probability", { to: 0.49 });
            await u.page
                .getByRole("dialog", { name: /Which edges$/ })
                .getByRole("button", { name: "Done", exact: true })
                .click();
            await u.click("Add to edge line");
            await u.page.getByRole("menuitem", { name: "Pattern", exact: true }).click();
            await u.page.getByRole("combobox", { name: /^Edge pattern/ }).click();
            await u.page.getByRole("option", { name: "Dashed", exact: true }).click();
            // the layer paints the 28 edges under 0.5, before the cut in step 4 hides them
            await place(u, "Graph");
            await u.page.getByRole("treeitem", { name: "Layer 1, edge layer, 28 edges" }).waitFor();
        });
        await u.step("3. Read one case's alternative infectors", async () => {
            await find(u, "w11");
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("button", { name: /^Degree/ })
                .click();
            await follow(u, "In");
        });
        await u.step("4. Keep only the consensus parent by a probability cut", async () => {
            await newFilter(u, "edges");
            await filterStep(u, "probability");
            await filterRange(u, "probability", { from: 0.5 });
            await filterDone(u);
        });
    },

    checks: {
        "edge width rises with probability": async (g) => {
            const [edges, width] = await Promise.all([
                g.session((s) => s.data.edges({ scope: "graph" })),
                look(g, "edge", "edge.width"),
            ]);
            rises(edges, width, (e) => e.probability, "edge width by probability");
        },
        "the dashed layer is drawn with the Dashed pattern, and no shown edge (0.5 or more) is dashed": async (g) => {
            const st = await g.session((s) => ({
                layer: s.styles.list().find((l) => l.name === "Layer 1")?.set?.["edge.style"],
                shown: s.data
                    .edges({ scope: "visible" })
                    .map((e) => s.styles.explain({ edge: e.id }).merged["edge.style"]),
            }));
            assert.equal(st.layer, "dash");
            assert.ok(st.shown.length > 0 && st.shown.every((v) => v !== "dash"), JSON.stringify(st.shown));
        },
        "w11 lists its three candidate infectors with 0.6, 0.3 and 0.1": async (g) => {
            const list = g.page.getByRole("group", { name: /^w11 and \d+ connections?/ });
            const names = (await list.getByRole("button").allInnerTexts())
                .map((t) => t.replaceAll(/\s+/g, " ").trim())
                .filter((t) => /^w\d\d /.test(t));
            assert.deepEqual(names.sort(), ["w08 0.1", "w09 0.3", "w10 0.6"]);
        },
        "after the cut each case keeps at most one incoming edge": async (g) => {
            const into = await g.session((s) => {
                const out = {};
                for (const e of s.data.edges({ scope: "visible" })) out[e.target] = (out[e.target] ?? 0) + 1;
                return out;
            });
            assert.ok(Object.keys(into).length > 0);
            for (const [id, n] of Object.entries(into)) assert.equal(n, 1, `${id} keeps ${n} incoming edges`);
        },
    },

    pending: [
        {
            step: 1,
            action: "Run the transmission-tree sampler and check convergence",
            reason: "computed-attributes (out of the app's analysis catalog)",
        },
        {
            step: 5,
            action: "Show infection-time uncertainty ranges",
            reason: "uncertainty-encoding (no uncertain date ranges)",
        },
    ],
    knownBugs: [],
};
