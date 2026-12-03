/**
 * W38 Community Detection That Survives Review: a seeded Leiden partition of College football's
 * giant component, re-executed to show it is reproducible, colored by group, with its profile read
 * in the inspector. The walk opens the Leiden result from Data > Calculated, opens its largest
 * group (its members, read in the walk), then goes back to the result, whose Summary and Sizes the
 * checks compare with graphty-element. Sweeps, stability, consensus, nulls, block models and
 * partition comparison are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W38.
 */
import assert from "node:assert/strict";

import { legend } from "../steps.mjs";

// the groups of the seeded Leiden run before it was re-executed, recorded by the prepare
let groupsBefore = null;

/**
 * Data place > Calculated, then the Leiden result's row: it opens in the inspector, on Values.
 * @param u the user's hands
 */
async function openLeiden(u) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Data", exact: true }).click();
    await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
    await u.page
        .getByRole("region", { name: "Data place" })
        .getByRole("button", { name: /^Leiden( |$)/ })
        .first()
        .click();
    await u.page
        .getByRole("complementary", { name: "Inspector" })
        .getByRole("tab", { name: "Values", exact: true })
        .click();
}

const inspector = (g) => g.page.getByRole("complementary", { name: "Inspector" });

/**
 * Runs in the page: the Leiden run's groups, count, sizes largest first and modularity.
 * @param s the session
 * @returns the facts
 */
function leiden(s) {
    const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "leiden");
    const result = s.results.get(run.id);
    const summary = result.summary();
    return {
        id: run.id,
        groupCount: summary.groupCount,
        sizes: summary.groups.map((x) => x.size),
        modularity: result.graph.modularity,
        groups: Object.fromEntries(s.data.nodes().map((n) => [n.id, result.node(n.id)?.group])),
        record: { algorithm: run.record.algorithm, params: run.record.params },
    };
}

export default {
    id: "W38",
    name: "Community Detection That Survives Review",
    data: "Sample: College football (115 nodes, 613 edges; node column value = conference)",

    async prepare(p) {
        await p.openSample("College football");
        groupsBefore = await p.session(async (s) => {
            // add-a-filter-card: the giant component
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "member", of: "largest-component" },
                name: "Giant component",
            });
            // run-an-algorithm: Leiden, resolution 1, seed 7, with the style the app's Run passes
            const run = s.runs.start(
                "leiden",
                { resolution: 1, randomSeed: 7 },
                {
                    style: {
                        name: "Leiden",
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
                    },
                },
            );
            await run;
            const before = Object.fromEntries(
                s.data.nodes().map((n) => [n.id, s.results.get(run.id).node(n.id)?.group]),
            );
            // the same settings re-executed, for the reproducibility check
            await s.runs.get(run.id).rerun();
            // bind-a-node-style-to-a-column: node color by the Leiden group, into the Everything node layer
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({ run: run.id, field: "group", channel: "node.color" });
            if (!proposal.ok) throw new Error(`no color binding for the Leiden groups: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
            return before;
        });
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
        await u.step("6. Profile the groups: Data, Calculated, Leiden, then its largest group", async () => {
            await openLeiden(u);
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("button", { name: /^Group 1 \d/ })
                .click();
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("tab", { name: "Values", exact: true })
                .click();
            const members = u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("group", { name: "Members" });
            await members.getByRole("button").first().waitFor();
            // the profile lists the group's first members: as many as its size, up to 10
            const inspector = u.page.getByRole("complementary", { name: "Inspector" });
            const size = Number(
                (
                    await inspector
                        .getByRole("group", { name: "Summary" })
                        .getByRole("button", { name: /^Size/ })
                        .innerText()
                )
                    .replace("Size", "")
                    .replaceAll(",", "")
                    .trim(),
            );
            assert.equal(await members.getByRole("button").count(), Math.min(10, size), "the members listed");
            // its Size row selects the group's members, so a check can compare them with the result
            await inspector.getByRole("group", { name: "Summary" }).getByRole("button", { name: /^Size/ }).click();
        });
        await u.step("back to the Leiden result's profile", () => openLeiden(u));
    },

    checks: {
        "the Summary shows the result's group count and modularity": async (g) => {
            const facts = await g.session(leiden);
            const summary = inspector(g).getByRole("group", { name: "Summary" });
            const read = async (name) =>
                (await summary.getByRole("group", { name, exact: true }).innerText()).replace(name, "").trim();
            assert.equal(await read("Groups"), String(facts.groupCount));
            const modularity = Number((await read("Modularity")).split(",")[0]);
            assert.ok(
                Math.abs(modularity - facts.modularity) < 5e-4,
                `modularity ${modularity} vs ${facts.modularity}`,
            );
        },
        "the Sizes histogram lists every group's size, largest first": async (g) => {
            const facts = await g.session(leiden);
            const counts = (
                await inspector(g).getByRole("table", { name: "Group sizes" }).getByRole("cell").allInnerTexts()
            ).map((t) => Number(t.replaceAll(",", "")));
            assert.deepEqual(counts, facts.sizes);
        },
        "the seeded Leiden groups are the same after it is re-executed": async (g) => {
            const facts = await g.session(leiden);
            assert.ok(Object.values(groupsBefore).some((v) => typeof v === "number"));
            assert.deepEqual(facts.groups, groupsBefore);
        },
        "6. the largest group's profile selects exactly that group's members": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "leiden");
                const result = s.results.get(run.id);
                const largest = result.summary().groups[0].group;
                return {
                    members: s.data
                        .nodes()
                        .filter((n) => result.node(n.id)?.group === largest)
                        .map((n) => n.id)
                        .sort(),
                    selected: [...s.selection.nodes].sort(),
                };
            });
            assert.ok(facts.members.length > 0);
            assert.deepEqual(facts.selected, facts.members);
        },
        "the run's record names Leiden, resolution 1 and seed 7": async (g) => {
            const { record } = await g.session(leiden);
            assert.equal(record.algorithm, "leiden");
            assert.equal(record.params.resolution, 1);
            assert.equal(record.params.randomSeed, 7);
        },
        "nodes are drawn in one color per group": async (g) => {
            const [colors, facts] = [await g.nodeLook("node.color"), await g.session(leiden)];
            const grouped = Object.keys(facts.groups).filter((id) => typeof facts.groups[id] === "number");
            assert.deepEqual(
                grouped.filter((id) => colors[id] === null),
                [],
                "every grouped node has a color",
            );
            const byGroup = {};
            for (const id of grouped) {
                byGroup[facts.groups[id]] ??= new Set();
                byGroup[facts.groups[id]].add(colors[id]);
            }
            for (const [group, set] of Object.entries(byGroup)) assert.equal(set.size, 1, `group ${group}`);
            assert.equal(new Set(Object.values(byGroup).map((set) => [...set][0])).size, Object.keys(byGroup).length);
        },
        "the legend lists the groups": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            assert.match(await region.innerText(), /Group 1/);
        },
    },

    pending: [
        {
            step: 9,
            action: "Sweep the resolution and chart group count and modularity",
            reason: "pending shared step check-result-stability (element-only: graphty-element has runs.sweep; no app control)",
        },
        {
            step: 10,
            action: "Run many seeds and measure partition stability",
            reason: "pending shared step check-result-stability (element-only: graphty-element session.runs.stability is not called by the app)",
        },
        {
            step: 11,
            action: "Build a consensus partition with per-node uncertainty",
            reason: "missing: no consensus partition or per-node co-assignment in the app or packages",
        },
        {
            step: 12,
            action: "Test modularity against a null model",
            reason: "pending shared step generate-a-null-ensemble (missing: no null of the loaded graph)",
        },
        {
            step: 13,
            action: "Fit a stochastic block model",
            reason: "missing: no stochastic block model in the app or packages",
        },
        {
            step: 14,
            action: "Compare two partitions",
            reason: "pending shared step compare-networks-side-by-side (missing: no result-vs-result comparison)",
        },
    ],
    knownBugs: [],
};
