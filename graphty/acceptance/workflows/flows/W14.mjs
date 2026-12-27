/**
 * W14 First-Time User Onboarding: a newcomer arrives, opens the karate club, and learns who is
 * central and what groups there are from a drawing sized by Degree and colored by Louvain group,
 * reading what an analysis measures and the legend.
 *
 * Step 1 happens on the start page, before any data is open, and the runner makes the prepare's
 * base open before the walk; so step 1 is walked (as a named step, through the user's hands) at the
 * start of the prepare, before the base open. The start page's hero buttons act on the demo graph
 * only, so they are checked for presence, not used.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W14.
 */
import assert from "node:assert/strict";

import { canvasTool } from "../steps.mjs";

/** What the Analyze popover says Betweenness measures (graphty/src/workspace/analyze/words.ts). */
const BETWEENNESS_WORDS = "Which nodes sit on the most shortest paths between others.";

/**
 * run-an-algorithm and bind-a-node-style-to-a-column, prepared in the page: the algorithm started
 * as the app's Analyze Run starts it (graphty/src/workspace/analyze/run.ts), then one channel of the
 * Everything node layer bound to its result as the Style panel writes it
 * (graphty/src/workspace/style/row.ts).
 * @param s the workspace element's session
 * @param run the algorithm, the app's name for it, its seed, and the channel and field to bind
 * @returns the run's id
 */
async function runAndBind(s, run) {
    const { key, name, seed, channel, field } = run;
    const style = {
        name,
        groups: "layers",
        groupName: ({ rank, taken }) => {
            let n = rank;
            while (taken.includes(`Group ${n}`)) n += 1;
            return `Group ${n}`;
        },
        groupPalettes: s.catalog
            .palettes()
            .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
            .map((palette) => palette.id),
    };
    const { runId } = await s.runs.start(key, {}, seed === undefined ? { style } : { seed, style });
    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
    const proposal = s.styles.proposeEncoding({ run: runId, field, channel });
    if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
    await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
    return runId;
}

export default {
    id: "W14",
    name: "First-Time User Onboarding",
    data: 'Sample "Zachary\'s karate club" (34 nodes, 78 edges)',

    async prepare(p) {
        const { u } = p;
        await u.step("1. Arrive on the start page and see what to do", async () => {
            await u.page.getByRole("button", { name: /^Open a file/ }).waitFor();
            await u.button("Samples").waitFor();
            for (const name of ["Communities", "Key players", "Shortest path"])
                await u.page.getByRole("button", { name, exact: true }).waitFor();
            assert.equal(
                await u.page.locator('graphty-element[aria-label="Graph drawing"]').count(),
                0,
                "no workspace graph yet",
            );
        });
        await p.openSample("Zachary's karate club");
        await p.session(async (s) => {
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
        });
        await p.session(runAndBind, { key: "degree", name: "Degree", channel: "node.size", field: "value" });
        await p.session(runAndBind, {
            key: "louvain",
            name: "Louvain",
            seed: 1,
            channel: "node.color",
            field: "group",
        });
        // undo-and-redo: the onboarding state must look like a fresh project (the runner also clears it)
        await p.session((s) => s.history.clear({ pending: "keep" }));
    },

    async walk(u) {
        await u.step("14. Read the plain description of what an analysis measures", async () => {
            await u.click(canvasTool(u, "Analyze"));
            const row = u.page
                .getByRole("listbox", { name: "Analyses" })
                .getByRole("option", { name: "Betweenness", exact: true });
            // the row's description (its aria-description) shows as its tooltip on hover
            await row.hover();
            await u.page.getByRole("tooltip").filter({ hasText: BETWEENNESS_WORDS }).waitFor();
            await u.key("Escape");
        });
        await u.step("15. Show the legend", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    checks: {
        "the Legend region is shown with the Louvain group colors and the Degree size": async (g) => {
            // the region itself names what it keys, each section titled "<Property>: <name>"
            const legend = await g.page.getByRole("region", { name: "Legend" }).innerText();
            for (const name of ["Louvain", "Degree"])
                assert.ok(legend.includes(`: ${name}`), `the Legend lists ${name}: ${legend}`);
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b.field?.path ?? null)}`),
            );
            assert.ok(
                blocks.some((b) => b.startsWith("node.color") && b.includes("louvain")),
                blocks.join("; "),
            );
            assert.ok(
                blocks.some((b) => b.startsWith("node.size") && b.includes("degree")),
                blocks.join("; "),
            );
        },
        "the karate graph has 34 nodes and 78 edges, laid out by force with ForceAtlas2": async (g) =>
            assert.deepEqual(
                await g.session((s) => [s.data.nodes().length, s.data.edges().length, s.layout.id, s.layout.engine]),
                [34, 78, "force", "forceatlas2"],
            ),
        "node size follows Degree": async (g) => {
            const [high, low] = await g.session((s) => {
                const result = s.results.get("degree");
                const ranked = s.data
                    .nodes()
                    .map((n) => ({ id: n.id, value: result.node(n.id).value }))
                    .sort((x, y) => y.value - x.value);
                const size = (id) => s.styles.explain({ node: id }).merged["node.size"];
                return [size(ranked[0].id), size(ranked.at(-1).id)];
            });
            assert.ok(high > low, `${high} > ${low}`);
        },
        "the Louvain run finished with at least 2 groups and node color follows the group": async (g) => {
            const facts = await g.session((s) => {
                const result = s.results.get("louvain");
                const colorOf = {};
                let consistent = true;
                for (const n of s.data.nodes()) {
                    const group = String(result.node(n.id).group);
                    const color = JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]);
                    colorOf[group] ??= color;
                    consistent &&= colorOf[group] === color;
                }
                return {
                    status: s.runs.get("louvain").status,
                    groups: Object.keys(colorOf).length,
                    colors: new Set(Object.values(colorOf)).size,
                    consistent,
                };
            });
            assert.equal(facts.status, "succeeded");
            assert.ok(facts.groups >= 2);
            assert.ok(facts.consistent, "one color per group");
            assert.equal(facts.colors, facts.groups, "each group its own color");
        },
    },

    pending: [],
    knownBugs: [],
};
