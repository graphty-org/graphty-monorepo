/**
 * W182 From a Wikidata or Linked-Data Query to a Network: a query result (people keyed by Q-id and
 * the ties between them) styled and annotated, then the query re-run and its new result put in
 * place of the old one, keeping the styles and the note. The two tables, the ignored blank row, the
 * force drawing, color by property, Degree with size by it and the note are prepared through
 * graphty-element; the walk replaces the ties with the re-run result through the Data place's
 * "Replace with file..." and reads the receipt. Known bug: graphty-element's replaceSource reads the
 * newer copy with fresh guesses, not the subject and object roles the ties were loaded with.
 *
 * Differences from the plan, found in the source: subject and object are not names graphty-element
 * reads as edge ends, so the ties are loaded again with their roles (session.data.prepare and
 * LoadDraft.load, subject as source and object as target), and the people table is joined onto the
 * nodes by qid.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W182.
 */
import assert from "node:assert/strict";
import { fileText } from "../prepare-data.mjs";

export default {
    id: "W182",
    name: "From a Wikidata or Linked-Data Query to a Network",
    data: "fixtures/wikidata-ties.csv (6 ties and a row with no object) with fixtures/wikidata-people.csv (7 people) joined onto its nodes; fixtures/wikidata-ties-v2.csv is the re-run result",

    async prepare(p) {
        await p.openFile("wikidata-ties.csv");
        await p.session(
            async (s, { ties, people }) => {
                const palettes = s.catalog
                    .palettes()
                    .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                    .map((palette) => palette.id);
                const bind = async (target, channel, spec) => {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const proposal = s.styles.proposeEncoding({ ...spec, channel });
                    if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                    await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
                };
                // load-tables-with-column-roles: each tie an edge from subject to object, directed
                const tieFile = new File([ties], "wikidata-ties.csv", { type: "text/csv" });
                const draft = await s.data.prepare(
                    { config: { file: tieFile }, name: tieFile.name },
                    { guess: "values" },
                );
                await draft.load({
                    mapping: { tables: { rows: { rowsAre: "edges", source: "subject", target: "object" } } },
                    directed: true,
                    mode: "replace",
                });
                const peopleFile = new File([people], "wikidata-people.csv", { type: "text/csv" });
                const onto = await s.data.prepare(
                    { config: { file: peopleFile }, name: peopleFile.name },
                    { onto: "graph" },
                );
                await onto.load({ join: { keys: [{ file: "qid", graph: "id" }], unmatchedRows: "add" } });
                // fix-a-data-issue: the tie with no object, set aside
                for (const issue of s.data.issues()) if (issue.code === "blank-id") await s.data.ignoreIssue(issue);
                await s.layout.set("force", { options: { seed: 1 } });
                await s.layout.settle();
                await bind("edge", "edge.color", { column: { kind: "edge", name: "property" } });
                const degree = await s.runs.start(
                    "degree",
                    {},
                    {
                        style: {
                            name: "Degree",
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
                await bind("node", "node.size", { run: degree.runId, field: "value" });
                s.notes.add({ text: "Adviser of three listed people", tags: ["checked"], targets: [{ node: "Q102" }] });
            },
            { ties: fileText("wikidata-ties.csv"), people: fileText("wikidata-people.csv") },
        );
        const facts = await p.session((s) => [s.data.nodes().length, s.data.edges().length]);
        assert.deepEqual(facts, [7, 6], "7 people and 6 ties before the re-run");
    },

    async walk(u) {
        await u.step(
            "11. Re-import the updated query result over the open source and keep styles and notes on existing Q-ids",
            async () => {
                await u.page
                    .getByRole("toolbar", { name: "Places" })
                    .getByRole("button", { name: "Data", exact: true })
                    .click();
                await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
                await u.click("wikidata-ties.csv menu");
                // the Sources row's Replace with file... replaces at once, with no Data page, and
                // reports in the status line (graphty/src/workspace/replace/commands.ts)
                await u.upload(
                    u.page.getByRole("menuitem", { name: "Replace with file...", exact: true }),
                    "wikidata-ties-v2.csv",
                );
                // the receipt: one tie more, no person more or less
                await u.page
                    .getByRole("status")
                    .filter({ hasText: /^Replaced wikidata-ties\.csv with wikidata-ties-v2\.csv: edges \+1(,|$)/ })
                    .waitFor();
            },
        );
    },

    checks: {
        "7 people and 7 ties, the new Q106 -> Q103 among them, every id a Q-id": async (g) => {
            const facts = await g.session((s) => ({
                ids: s.data.nodes().map((n) => String(n.id)),
                ties: s.data.edges().map((e) => `${e.source} -> ${e.target}`),
            }));
            assert.equal(facts.ids.length, 7);
            assert.ok(
                facts.ids.every((id) => /^Q\d+$/.test(id)),
                JSON.stringify(facts.ids),
            );
            assert.equal(facts.ties.length, 7);
            assert.ok(facts.ties.includes("Q106 -> Q103"), JSON.stringify(facts.ties));
        },
        "the note is still on Q102": async (g) =>
            assert.deepEqual(await g.session((s) => s.notes.list().map((n) => [n.text, n.targets[0]?.node])), [
                ["Adviser of three listed people", "Q102"],
            ]),
        "edge color still follows property: three colors for student of, influenced by and spouse": async (g) => {
            const facts = await g.session((s) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
                const out = {};
                for (const e of s.data.edges()) {
                    out[e.property] ??= new Set();
                    out[e.property].add(JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.color"]));
                }
                return {
                    bound: JSON.stringify(own.encode?.["edge.color"] ?? null),
                    colors: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]])),
                };
            });
            assert.match(facts.bound, /property/);
            assert.deepEqual(Object.keys(facts.colors).sort(), ["influenced by", "spouse", "student of"]);
            for (const colors of Object.values(facts.colors)) assert.equal(colors.length, 1);
            assert.equal(new Set(Object.values(facts.colors).map((c) => c[0])).size, 3);
        },
        "node size is still bound to the Degree result": async (g) => {
            const facts = await g.session((s) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                return { bound: JSON.stringify(own.encode?.["node.size"] ?? null), run: run && s.results.path(run.id) };
            });
            assert.ok(
                facts.run && facts.bound.includes(facts.run.split(".").slice(0, 2).join(".")),
                JSON.stringify(facts),
            );
        },
    },

    pending: [],
    knownBugs: [
        {
            step: "11. Re-import the updated query result over the open source and keep styles and notes on existing Q-ids",
            bug: 11421,
        },
    ],
};
