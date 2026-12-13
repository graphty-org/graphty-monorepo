/**
 * W203 Ripple Effects Mapping: a youth garden program and the nine effects that rippled out from it,
 * coded by time horizon and Community Capital, drawn as rings around the program, with a note on an
 * unintended effect and a card for the financial ones. All of it is prepared through graphty-element;
 * the walk shows the legend. Importing an XMind ripple map is missing in the app.
 *
 * Differences from the plan, found in the source: pasting is a way in, not state, so the tree is opened
 * with "Open a file" and the codes are joined onto its nodes by effect.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W203.
 */
import assert from "node:assert/strict";

import { toggleLegend } from "../steps.mjs";
import { fileText, legendMatches } from "../prepare-data.mjs";

const ROOT = "Youth garden program";
const FIRST_RING = ["New friendships", "Fresh produce at home", "School attendance"];

export default {
    id: "W203",
    name: "Ripple Effects Mapping",
    data: "fixtures/ripple-tree.csv (the program and 9 effects) with fixtures/ripple-codes.csv joined onto its nodes",

    async prepare(p) {
        await p.openFile("ripple-tree.csv");
        await p.session(
            async (s, { codes, root }) => {
                await s.config.set({ data: { directed: true } });
                await s.layout.set("radial", { options: { root } });
                await s.layout.settle();
                const file = new File([codes], "ripple-codes.csv", { type: "text/csv" });
                await (
                    await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
                ).load({ join: { keys: [{ file: "effect", graph: "id" }], columns: ["horizon", "capital"] } });
                s.notes.add({
                    text: "Unplanned: market stall competes with a local shop",
                    tags: ["unintended"],
                    targets: [{ node: "Farmers market stall" }],
                });
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const proposal = s.styles.proposeEncoding({
                    column: { kind: "node", name: "capital" },
                    channel: "node.color",
                });
                if (!proposal.ok) throw new Error(`no color by capital: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
                await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
                await s.visibility.addCondition({
                    name: "Financial capital",
                    effect: "keep",
                    rule: { kind: "categories", attribute: "data.capital", values: ["financial"] },
                });
            },
            { codes: fileText("ripple-codes.csv"), root: ROOT },
        );
    },

    async walk(u) {
        await u.step("8. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
    },

    checks: {
        "the Legend region is shown, listing the capital of the effects shown": async (g) => {
            await legendMatches(g);
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.color" && b.path.includes("capital")),
                JSON.stringify(blocks),
            );
            // the Financial capital card hides every other effect, and the key lists only what is drawn
            const text = await region.innerText();
            assert.ok(text.includes("financial"), "the legend lists financial");
            for (const value of ["social", "human", "cultural", "political"])
                assert.ok(!text.includes(value), `the legend leaves out ${value}, whose effects are hidden`);
        },
        "10 nodes and 9 edges": async (g) =>
            assert.deepEqual(
                await g.session((s) => [
                    s.data.nodes({ scope: "graph" }).length,
                    s.data.edges({ scope: "graph" }).length,
                ]),
                [10, 9],
            ),
        "the program is at the center and its three direct effects on the first ring": async (g) => {
            // the rings are read on the effects the Financial capital card hides: they keep the places the
            // rings gave them, while Shown nodes only (on by default) lays the two shown effects out again
            const at = await g.session((s) =>
                Object.fromEntries(
                    s.data
                        .nodes({ scope: "graph" })
                        .filter((n) => !s.visibility.nodes.has(n.id))
                        .map((n) => [n.id, s.positions.get(n.id)]),
                ),
            );
            const from = (id) => Math.hypot(at[id].x - at[ROOT].x, at[id].y - at[ROOT].y, at[id].z - at[ROOT].z);
            const first = FIRST_RING.map((id) => from(id));
            assert.ok(
                first.every((r) => r > 0 && Math.abs(r - first[0]) < 1e-3 * Math.max(1, first[0])),
                `one ring: ${first}`,
            );
            const others = Object.keys(at).filter((id) => id !== ROOT && !FIRST_RING.includes(id));
            for (const id of others) assert.ok(from(id) > first[0], `${id} is on an outer ring`);
        },
        "the effects are drawn in 5 colors, one per capital": async (g) => {
            const byCapital = await g.session((s) => {
                const out = {};
                for (const n of s.data.nodes({ scope: "graph" })) {
                    if (!n.capital) continue;
                    out[n.capital] ??= new Set();
                    out[n.capital].add(JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]));
                }
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            assert.deepEqual(Object.keys(byCapital).sort(), ["cultural", "financial", "human", "political", "social"]);
            for (const colors of Object.values(byCapital)) assert.equal(colors.length, 1);
            assert.equal(new Set(Object.values(byCapital).map((c) => c[0])).size, 5);
        },
        "the Financial capital card keeps Farmers market stall and Small business income": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.visibility.nodes].sort()), [
                "Farmers market stall",
                "Small business income",
            ]),
        "the horizons are short 3, medium 4, long 2": async (g) =>
            assert.deepEqual(
                await g.session((s) => {
                    const out = {};
                    for (const n of s.data.nodes({ scope: "graph" }))
                        if (n.horizon) out[n.horizon] = (out[n.horizon] ?? 0) + 1;
                    return out;
                }),
                { short: 3, medium: 4, long: 2 },
            ),
        "the unintended-effect note is on Farmers market stall": async (g) =>
            assert.deepEqual(await g.session((s) => s.notes.list().map((n) => [n.tags, n.targets[0]?.node])), [
                [["unintended"], "Farmers market stall"],
            ]),
    },

    pending: [
        { step: 1, action: "Import the XMind ripple map", reason: "missing capability: no XMind or outline import" },
    ],
    knownBugs: [],
};
