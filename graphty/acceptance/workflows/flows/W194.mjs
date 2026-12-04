/**
 * W194 Personal Network Assessment in a Leadership Cohort: one participant's (Maya's) contacts,
 * drawn as rings around her, colored by function, with the clusters her contacts form once she is
 * left out. The contact attributes, the rings, the one-step neighborhood, the color, the Without
 * Maya card (switched off again after Connected components ran with it on) are prepared through
 * graphty-element; the walk shows the legend. Ego composition measures, maps for every participant
 * in one pass and the per-participant export guard are missing in the app.
 *
 * Differences from the plan, found in the source: the attribute table is joined onto the contact
 * list's nodes by id, and its repeated Hob row is settled by the join's own "first" rule (the plan's
 * keep-first fix of the repeated-id issue), since the join reduces repeated keys itself; the
 * Connected components run's group layers are turned off after it ran, since they paint over the
 * function colors the deliverable asks for.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W194.
 */
import assert from "node:assert/strict";

import { toggleLegend } from "../steps.mjs";
import { fileText, legendMatches } from "../prepare-data.mjs";

const CONTACTS = ["Ari", "Bea", "Cal", "Dee", "Eli", "Fen", "Gia", "Hob"];

export default {
    id: "W194",
    name: "Personal Network Assessment in a Leadership Cohort",
    data: "fixtures/ego-contacts.csv (14 ties) with fixtures/ego-attributes.csv joined onto its nodes",

    async prepare(p) {
        await p.openFile("ego-contacts.csv");
        await p.session(async (s, attributes) => {
            const palettes = s.catalog
                .palettes()
                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                .map((palette) => palette.id);
            await s.config.set({ data: { directed: false } });
            const file = new File([attributes], "ego-attributes.csv", { type: "text/csv" });
            await (
                await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
            ).load({ join: { keys: [{ file: "id", graph: "id" }], repeated: "first" } });
            // apply-a-layout: Rings around a node, Maya at the center
            await s.layout.set("radial", { options: { root: "Maya" } });
            await s.layout.settle();
            // filter-to-a-neighborhood: Maya and her contacts
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "neighborhood", seeds: ["Maya"], depth: 1 },
            });
            // bind-a-node-style-to-a-column: color by function
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "node", name: "function" },
                channel: "node.color",
            });
            if (!proposal.ok) throw new Error(`no color by function: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
            // add-a-filter-card: Without Maya; Connected components with it on; then the card off
            const { id } = await s.visibility.addCondition({
                name: "Without Maya",
                effect: "exclude",
                rule: { kind: "text", reads: "id", mode: "exact", text: "Maya" },
            });
            await s.runs.start(
                "components",
                {},
                {
                    style: {
                        name: "Connected components",
                        groups: "layers",
                        groupName: ({ rank, taken }) => {
                            let n = rank;
                            while (taken.includes(`Group ${n}`)) n += 1;
                            return `Group ${n}`;
                        },
                        groupPalettes: palettes,
                    },
                },
            );
            await s.visibility.updateCondition(id, { on: false });
            // the map is colored by function: the run's own group layers, above the Everything layer,
            // paint over the function colors on all eight contacts, so they are turned off (W187 does
            // the same); the run's result stays
            for (const layer of s.styles.list())
                if (layer.source?.by === "run" && layer.enabled !== false)
                    await s.styles.update(layer.id, { enabled: false });
        }, fileText("ego-attributes.csv"));
    },

    async walk(u) {
        await u.step("7. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
    },

    checks: {
        "the Legend region is shown, listing the functions": async (g) => {
            await legendMatches(g);
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.color" && b.path.includes("function")),
                JSON.stringify(blocks),
            );
            const text = await region.innerText();
            for (const value of ["Finance", "Sales", "Legal", "Product"])
                assert.ok(text.includes(value), `the legend lists ${value}`);
        },
        "Maya and her 8 contacts are shown; Ivo, two steps away, is not": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.visibility.nodes].sort()), ["Maya", ...CONTACTS].sort()),
        "the rings put Maya at the center and her contacts on one ring around her": async (g) => {
            // read for the shown nodes only: Ivo is hidden by the neighborhood card, and Shown nodes only
            // (on by default) lays out the shown nodes again, so Ivo keeps a place from an earlier layout
            const at = await g.session(
                (s, ids) => Object.fromEntries(ids.map((id) => [id, s.positions.get(id)])),
                ["Maya", ...CONTACTS],
            );
            const from = (id) => Math.hypot(at[id].x - at.Maya.x, at[id].y - at.Maya.y, at[id].z - at.Maya.z);
            const radii = CONTACTS.map((id) => from(id));
            assert.ok(
                radii.every((r) => r > 0),
                "every contact is away from Maya",
            );
            assert.ok(
                radii.every((r) => Math.abs(r - radii[0]) < 1e-3 * Math.max(1, radii[0])),
                `the contacts share one ring: ${radii}`,
            );
        },
        "the contacts are drawn in 4 colors, one per function": async (g) => {
            const byFunction = await g.session((s, ids) => {
                const out = {};
                for (const id of ids) {
                    const fn = s.data.node(id).function;
                    out[fn] ??= new Set();
                    out[fn].add(JSON.stringify(s.styles.explain({ node: id }).merged["node.color"]));
                }
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            }, CONTACTS);
            assert.deepEqual(Object.keys(byFunction).sort(), ["Finance", "Legal", "Product", "Sales"]);
            for (const colors of Object.values(byFunction)) assert.equal(colors.length, 1);
            assert.equal(new Set(Object.values(byFunction).map((c) => c[0])).size, 4);
        },
        "with Maya left out, Connected components found the four contact clusters": async (g) => {
            const groups = await g.session((s, ids) => {
                const run = s.runs.list().find((r) => r.algorithm === "components");
                const result = s.results.get(run.id);
                const by = {};
                for (const id of ids) {
                    const key = result.node(id)?.value;
                    by[key] ??= [];
                    by[key].push(id);
                }
                return Object.values(by)
                    .map((members) => members.sort().join(","))
                    .sort();
            }, CONTACTS);
            assert.deepEqual(groups, ["Ari,Bea,Cal", "Dee,Eli", "Fen,Gia", "Hob"]);
        },
        "Hob's repeated attribute row is read once": async (g) =>
            assert.deepEqual(await g.session((s) => [s.data.node("Hob")?.function, s.data.node("Hob")?.level]), [
                "Product",
                "peer",
            ]),
    },

    pending: [
        {
            step: 10,
            action: "Compute the share of contacts outside the participant's unit",
            reason: "missing capability: no ego composition measures",
        },
        {
            step: 11,
            action: "Produce maps for all 30 participants with one shared style in one pass",
            reason: "missing capability: no batch of ego maps",
        },
        {
            step: 12,
            action: "Export each participant's map separately and never together",
            reason: "missing capability: no per-participant export guard",
        },
    ],
    knownBugs: [],
};
