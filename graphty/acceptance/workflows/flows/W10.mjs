/**
 * W10 Influencer Identification: a follower network with creator facts joined on, four rankings,
 * an Influence score combining PageRank and Betweenness, likely fakes hidden, size by PageRank and
 * color by community, and the legend. The test prepares the state and walks the legend; audience
 * overlap among the shortlist is pending.
 *
 * Data: design/ui/studio/tool/files/friends.csv (20 people, 41 edges) and fixtures/creators.csv
 * (account,type,followers,fake_score, one row per person; Kofi 0.91 and Pia 0.86 are the two above
 * 0.8).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W10.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { canvasTool } from "../steps.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A data file's text, found as u.file finds it: fixtures/ first, then the design studio's files.
 * (The test cannot import the runner's own fileOf: the runner imports this file.)
 * @param name the file's name
 * @returns its text
 */
const textOf = (name) => {
    const own = join(here, "../fixtures", name);
    return readFileSync(existsSync(own) ? own : join(here, "../../../../design/ui/studio/tool/files", name), "utf8");
};

/**
 * run-an-algorithm's prepared form, in the page: the algorithm started as the app's Analyze Run
 * starts it (graphty/src/workspace/analyze/run.ts), its layers named for it.
 * @param s the workspace element's session
 * @param run the algorithm's key, the app's name for it and its seed
 * @returns the run's id
 */
async function runAs(s, run) {
    const { key, name, seed } = run;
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
    return (await s.runs.start(key, {}, seed === undefined ? { style } : { seed, style })).runId;
}

export default {
    id: "W10",
    name: "Influencer Identification",
    data: "friends.csv (source,target,weight; 20 people, 41 edges) and fixtures/creators.csv (account,type,followers,fake_score)",

    async prepare(p) {
        await p.openFile("friends.csv");
        await p.session(
            async (s, [friends, creators]) => {
                const table = new File([friends], "friends.csv", { type: "text/csv" });
                const draft = await s.data.prepare({ config: { file: table }, name: table.name }, { guess: "values" });
                await draft.load({
                    mapping: { source: "source", target: "target", weight: "weight" },
                    mode: "replace",
                });
                const file = new File([creators], "creators.csv", { type: "text/csv" });
                // joined through a draft onto the graph: session.data.import drops a join choice
                // (issue #11096)
                const joined = await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" });
                await joined.load({
                    join: {
                        keys: [{ file: "account", graph: "id" }],
                        columns: ["type", "followers", "fake_score"],
                    },
                });
            },
            [textOf("friends.csv"), textOf("creators.csv")],
        );
        await p.session(runAs, { key: "degree", name: "Degree" });
        await p.session(runAs, { key: "betweenness", name: "Betweenness" });
        await p.session(runAs, { key: "pagerank", name: "PageRank" });
        await p.session(runAs, { key: "louvain", name: "Louvain", seed: 1 });
        await p.session(async (s) => {
            const idOf = (key) => s.runs.list().find((r) => r.algorithm === key).id;
            // combine-results-into-a-score
            await s.data.deriveScore(
                "Influence",
                [
                    { path: s.results.path(idOf("pagerank"), "value"), weight: 1 },
                    { path: s.results.path(idOf("betweenness"), "value"), weight: 1 },
                ],
                { kind: "node" },
            );
            await s.visibility.addCondition({
                effect: "exclude",
                rule: { kind: "range", attribute: "data.fake_score", min: 0.8 },
                name: "Likely fake",
            });
            // bind-a-node-style-to-a-column, twice, on the Everything node layer
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const size = s.styles.proposeEncoding({ run: idOf("pagerank"), field: "value", channel: "node.size" });
            const color = s.styles.proposeEncoding({ run: idOf("louvain"), field: "group", channel: "node.color" });
            if (!size.ok || !color.ok) throw new Error(`no binding: ${JSON.stringify([size, color])}`);
            const set = Object.fromEntries(
                Object.entries(own.set ?? {}).filter(([c]) => c !== "node.size" && c !== "node.color"),
            );
            await s.styles.update(own.id, {
                set,
                encode: { ...own.encode, "node.size": size.binding, "node.color": color.binding },
            });
        });
    },

    async walk(u) {
        await u.step("11. Show the legend", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    checks: {
        "the Legend region shows the Louvain group colors and the PageRank size": async (g) => {
            // the region itself names what it keys, each section titled "<Property>: <name>"
            const legend = await g.page.getByRole("region", { name: "Legend" }).innerText();
            for (const name of ["Louvain", "PageRank"])
                assert.ok(legend.includes(`: ${name}`), `the Legend lists ${name}: ${legend}`);
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b.field?.path ?? null)}`),
            );
            assert.ok(
                blocks.some((b) => b.startsWith("node.color") && b.includes("louvain")),
                blocks.join("; "),
            );
            assert.ok(
                blocks.some((b) => b.startsWith("node.size") && b.includes("pagerank")),
                blocks.join("; "),
            );
        },
        "the Influence score is on every node": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes()
                        .filter((n) => typeof n.Influence !== "number")
                        .map((n) => n.id),
                ),
                [],
            ),
        "the two likely fakes, Kofi and Pia, are left out; the others carry type and fake_score": async (g) => {
            const shown = await g.session((s) =>
                s.data.nodes({ scope: "visible" }).map((n) => ({ id: n.id, type: n.type, fake: n.fake_score })),
            );
            assert.equal(shown.length, 18);
            assert.ok(!shown.some((n) => n.id === "Kofi" || n.id === "Pia"));
            for (const n of shown)
                assert.ok(typeof n.type === "string" && typeof n.fake === "number", JSON.stringify(n));
        },
        "the four runs finished with a value on every visible node": async (g) => {
            const missing = await g.session((s) => {
                const out = [];
                for (const key of ["degree", "betweenness", "pagerank", "louvain"]) {
                    const run = s.runs.list().find((r) => r.algorithm === key);
                    const result = s.results.get(run.id);
                    for (const n of s.data.nodes({ scope: "visible" }))
                        if (!result.node(n.id)) out.push(`${key} ${n.id}`);
                }
                return out;
            });
            assert.deepEqual(missing, []);
        },
        "node size follows PageRank and color follows the Louvain group": async (g) => {
            const look = await g.session((s) => {
                const idOf = (key) => s.runs.list().find((r) => r.algorithm === key).id;
                const pagerank = s.results.get(idOf("pagerank"));
                const louvain = s.results.get(idOf("louvain"));
                const rows = s.data.nodes().map((n) => {
                    const merged = s.styles.explain({ node: n.id }).merged;
                    return {
                        rank: pagerank.node(n.id).value,
                        size: merged["node.size"],
                        group: String(louvain.node(n.id).group),
                        color: JSON.stringify(merged["node.color"]),
                    };
                });
                rows.sort((a, b) => a.rank - b.rank);
                return rows;
            });
            assert.ok(look.at(-1).size > look[0].size, "the highest PageRank is drawn larger than the lowest");
            const colorOf = {};
            for (const row of look) {
                colorOf[row.group] ??= row.color;
                assert.equal(row.color, colorOf[row.group], `group ${row.group} has one color`);
            }
        },
    },

    pending: [
        {
            step: 12,
            action: "Compare audience overlap among shortlisted creators",
            reason: "capability audience-overlap-matrix is missing in the app: no follower-set comparison",
        },
    ],
    knownBugs: [],
};
