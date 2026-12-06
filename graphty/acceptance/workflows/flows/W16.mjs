/**
 * W16 Qualitative Review of a Graph Recommender's Output: a user-item rating graph with the
 * recommender's scores joined on, only confident nodes kept, colored by score, one user's two-hop
 * neighborhood selected, a path to a recommended item, a link prediction run and a note questioning
 * one recommendation. Every step is a shared step, so the walk is empty and the checks read the
 * combined state.
 *
 * Data: fixtures/ratings.csv (user,item; users u01 to u08, items i01 to i10, 24 rows) and
 * fixtures/predictions.csv (id,kind,score, one row per user and item). The scores keep u01, i04, u03
 * and i10 at 0.5 or more, so the path from u01 to i10 runs through confident nodes.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W16.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

export default {
    id: "W16",
    name: "Qualitative Review of a Graph Recommender's Output",
    data: "fixtures/ratings.csv (user,item; 8 users, 10 items, 24 rows) and fixtures/predictions.csv (id,kind,score)",

    async prepare(p) {
        await p.openFile("ratings.csv");
        await p.session(
            async (s, [ratings, predictions]) => {
                const table = new File([ratings], "ratings.csv", { type: "text/csv" });
                const draft = await s.data.prepare({ config: { file: table }, name: table.name }, { guess: "values" });
                await draft.load({ mapping: { source: "user", target: "item" }, mode: "replace" });
                const file = new File([predictions], "predictions.csv", { type: "text/csv" });
                // joined through a draft onto the graph: session.data.import drops a join choice
                // (issue #11096)
                const joined = await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" });
                await joined.load({ join: { keys: [{ file: "id", graph: "id" }], columns: ["kind", "score"] } });
                // declare-a-field-role: kind is the nodes' Kind
                await s.data.setRole({ kind: "node", name: "kind" }, "kind");
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "range", attribute: "data.score", min: 0.5 },
                    name: "Confident",
                });
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const color = s.styles.proposeEncoding({
                    column: { kind: "node", name: "score" },
                    channel: "node.color",
                });
                if (!color.ok) throw new Error(`no color binding: ${JSON.stringify(color)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
                await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": color.binding } });
                await s.selection.apply({ neighborsOf: ["u01"], depth: 2 }, "replace", { cause: "user" });
                await s.runs.start(
                    "shortest-path",
                    { source: "u01", target: "i10" },
                    { style: { name: "Shortest path" } },
                );
                await s.runs.start("link-prediction", {}, { style: { name: "Link prediction", groups: "layers" } });
                s.notes.add({
                    text: "Questionable: recommended item has no shared neighbors",
                    targets: [{ node: "i10" }],
                });
            },
            [textOf("ratings.csv"), textOf("predictions.csv")],
        );
    },

    // every step of this workflow is a shared step, proven in its own test
    async walk() {},

    checks: {
        "every node has kind and score": async (g) => {
            // the whole graph: with the Confident filter on, data.nodes() alone gives only what is shown
            const facts = await g.session((s) =>
                s.data.nodes({ scope: "graph" }).map((n) => [n.id, n.kind, typeof n.score]),
            );
            assert.equal(facts.length, 18);
            for (const [id, kind, score] of facts) {
                assert.equal(kind, id.startsWith("u") ? "user" : "item", id);
                assert.equal(score, "number", id);
            }
        },
        "only nodes scored 0.5 or more show, carrying their ids and scores": async (g) => {
            const shown = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => [n.id, n.score])
                    .sort(),
            );
            assert.deepEqual(
                shown.map(([id]) => id),
                ["i02", "i04", "i05", "i07", "i08", "i10", "u01", "u03", "u04", "u06", "u08"],
            );
            for (const [id, score] of shown) assert.ok(score >= 0.5, `${id} ${score}`);
        },
        "the path from u01 to i10 and the Link prediction run finished": async (g) => {
            const facts = await g.session((s) =>
                ["shortest-path", "link-prediction"].map(
                    (key) => s.runs.list().find((r) => r.algorithm === key)?.status,
                ),
            );
            assert.deepEqual(facts, ["succeeded", "succeeded"]);
        },
        "the note on i10 exists": async (g) =>
            assert.ok(
                await g.session((s) =>
                    s.notes
                        .list()
                        .some((n) => n.text.startsWith("Questionable") && n.targets.some((t) => t.node === "i10")),
                ),
            ),
    },

    pending: [],
    knownBugs: [],
};
