/**
 * W275 Review Entity Resolution Clusters: a reviewer thresholds record-pair match probabilities at
 * 0.8, finds the cluster over-merged through one bridging record, and sends it to clerical review.
 * Data: fixtures/er-records.csv (12 records r01-r12) and fixtures/er-pairs.csv (14 scored pairs). At
 * 0.8 the pairs make a clean cluster r01-r03, an over-merged cluster r04-r08 held together only by
 * r06 (pairs r05-r06 0.82 and r06-r07 0.83), and a sparse pair r09-r10; six lower pairs (0.3-0.6) tie
 * in r11, r12 and cross-link the clusters. (The plan says four lower pairs and 14 rows, which do not
 * add up with its 8 pairs above 0.8; the fixture keeps the 14 rows.) Ranking clusters by density is
 * pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W275.
 */
import assert from "node:assert/strict";
import { bind, loadTables, run } from "../fixtures/prepared-state.mjs";

const MERGED = ["r04", "r05", "r06", "r07", "r08"];

/**
 * A record's row in the Table dock's Records table.
 * @param u the user's hands
 * @param id the record id
 * @returns the row
 */
const row = (u, id) => u.page.getByRole("grid", { name: "Nodes" }).getByRole("row", { name: new RegExp(`^${id} `) });

export default {
    id: "W275",
    name: "Review Entity Resolution Clusters",
    data: "fixtures/er-records.csv (Key: id) and fixtures/er-pairs.csv (From: left, To: right, Weight: probability), undirected",

    async prepare(p) {
        await p.openFile("er-records.csv");
        await loadTables(
            p,
            "er-records.csv",
            "er-pairs.csv",
            { key: "id", source: "left", target: "right", weight: "probability" },
            { directed: false },
        );
        // add-a-filter-card: keep the pairs at or above the threshold
        await p.session(async (s) => {
            const probability = "data.probability";
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "range", attribute: probability, min: 0.8 },
                name: "Above threshold",
            });
        });
        // run-an-algorithm: components (after the filter), betweenness and degree
        await run(p, "components", "Connected components");
        await run(p, "betweenness", "Betweenness");
        await run(p, "degree", "Degree");
        // simulate-removing-nodes: r06
        await p.session((s) => s.runs.start("removal-impact", { nodes: ["r06"] }));
        await bind(p, { channel: "edge.color", column: "probability" });
    },

    async walk(u) {
        await u.step("2. Select the over-merged cluster and read its records side by side", async () => {
            await u.key("Shift+T");
            await row(u, "r04").click();
            await row(u, "r08").click({ modifiers: ["Shift"] });
        });
        await u.step("3. Send the cluster to clerical review with a note", async () => {
            await u.key("n");
            await u.page.getByRole("textbox", { name: "Note" }).waitFor();
            await u.type("clerical review: split at r06");
            await u.page.getByRole("textbox", { name: "Tags" }).click();
            await u.type("review");
            await u.key("Enter");
            // the tags' suggestion list covers Save note until it closes
            await u.key("Escape");
            await u.click("Save note");
        });
    },

    checks: {
        "the selection is exactly r04-r08": async (g) =>
            assert.deepEqual(await g.session((s) => s.selection.nodes.map(String).sort()), MERGED),
        "the inspector's summary counts the 5 selected nodes": async (g) =>
            assert.ok(
                await g.page
                    .getByRole("complementary", { name: "Inspector" })
                    .getByText(/\b5 nodes\b/)
                    .first()
                    .isVisible(),
                "5 nodes shown",
            ),
        "one note tagged review names exactly r04-r08": async (g) => {
            const notes = await g.session((s) =>
                s.notes.list().map((n) => ({ text: n.text, tags: n.tags, targets: n.targets })),
            );
            assert.equal(notes.length, 1, JSON.stringify(notes));
            assert.deepEqual(notes[0].tags, ["review"]);
            assert.match(notes[0].text, /^clerical review: split at r06/);
            const ids = notes[0].targets.map((t) => String(t.node ?? t.id ?? t)).sort();
            assert.deepEqual(ids, MERGED, JSON.stringify(notes[0].targets));
        },
        "at 0.8 components finds the clusters of 3, 5 and 2 among r01-r10": async (g) => {
            const sizes = await g.session((s) => {
                const result = s.runs.list().find((r) => r.algorithm === "components").result;
                const by = {};
                for (let i = 1; i <= 10; i++) {
                    const id = `r${String(i).padStart(2, "0")}`;
                    const key = JSON.stringify(result.node(id)?.group);
                    by[key] ??= [];
                    by[key].push(id);
                }
                return Object.values(by).map((ids) => ids.join(","));
            });
            assert.deepEqual(sizes.sort(), ["r01,r02,r03", "r04,r05,r06,r07,r08", "r09,r10"]);
        },
        "removing r06 splits the 5-cluster into two pairs": async (g) => {
            const { cut, graph } = await g.session((s) => {
                const result = s.runs.list().find((r) => r.algorithm === "removal-impact").result;
                return { cut: result.memberIds().map(String).sort(), graph: result.graph };
            });
            assert.ok(
                JSON.stringify(cut) === '["r04","r05"]' || JSON.stringify(cut) === '["r07","r08"]',
                `one side of r06 is cut off: ${JSON.stringify(cut)} ${JSON.stringify(graph)}`,
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Rank clusters by density for their size",
            reason: "capability graph-collection-browser (missing): no per-cluster table of size and density to sort",
        },
    ],
    knownBugs: [],
};
