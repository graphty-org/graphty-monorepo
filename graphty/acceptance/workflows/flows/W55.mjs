/**
 * W55 Seed-based Literature Discovery, Snowballing and Citation Drill-down: a citation graph loaded
 * from OpenAlex around a seed work, its references expanded, then PageRank, link prediction and
 * Louvain, size by citations, a title tooltip, a card keeping the seed's neighborhood, the top three
 * predicted links' papers selected and a saved camera. The walk lays the papers out by year (x)
 * and citations (y) by declaring the X and Y fields in the Data place, then keeping positions.
 *
 * OpenAlex is answered in the prepare by Playwright's page.route with canned responses (allowed in a
 * prepare, never in a walk): the seed work W1 (which references W4-W11, at first only as stubs) and
 * the works W2 and W3, which cite W1. Expanding W1 should read its 8 references in full (year and
 * citations filled in), so the graph holds 3 + 8 works, plus W12, which W4 references: a stub two
 * steps from W1 that the "Near W1" card must hide. A one-step expansion of a work only reads the
 * work again, so its references stay stubs (bug #11399); the
 * checks that need their records are marked with it, and the layout and size checks read the works
 * that have a year and citations.
 *
 * Against the plan: graphty-element's OpenAlex source starts from one seed work (its "work" setting
 * takes one id), not three, so W2 and W3 come in as the works citing the seed; and it names the
 * fields title, year and citedBy (graph-io/src/sources/rest/openalex.ts), so the plan's
 * publication_year and cited_by_count are read as year and citedBy.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W55.
 */
import assert from "node:assert/strict";

import { canvasTool, legend } from "../steps.mjs";

const PREFIX = "https://openalex.org/";
/** The canned works, by id: year, citations and the works each one references. */
const WORKS = {
    W1: {
        title: "Collective dynamics of small-world networks",
        year: 2010,
        cited: 900,
        refs: ["W4", "W5", "W6", "W7", "W8", "W9", "W10", "W11"],
    },
    W2: { title: "Small worlds revisited", year: 2016, cited: 120, refs: ["W1"] },
    W3: { title: "Clustering in citation graphs", year: 2020, cited: 35, refs: ["W1"] },
    W4: { title: "Random graphs", year: 1960, cited: 5000, refs: ["W12"] },
    W5: { title: "Graph theory and social networks", year: 1973, cited: 4000, refs: [] },
    W6: { title: "The strength of weak ties", year: 1974, cited: 3500, refs: [] },
    W7: { title: "Network motifs", year: 1990, cited: 800, refs: [] },
    W8: { title: "Scale-free degree distributions", year: 1999, cited: 2500, refs: [] },
    W9: { title: "Community structure", year: 2002, cited: 1800, refs: [] },
    W10: { title: "Epidemics on networks", year: 2001, cited: 1200, refs: [] },
    W11: { title: "Navigable small worlds", year: 2000, cited: 600, refs: [] },
};

/** A work only W4 references: it comes in as a stub when W1's references are expanded. */
const TWO_STEPS = "W12";

/**
 * One canned work as OpenAlex answers it.
 * @param id the work's id ("W1")
 * @returns its record
 */
const record = (id) => ({
    id: PREFIX + id,
    display_name: WORKS[id].title,
    publication_year: WORKS[id].year,
    cited_by_count: WORKS[id].cited,
    updated_date: "2026-01-01T00:00:00",
    referenced_works: WORKS[id].refs.map((r) => PREFIX + r),
});

/**
 * The canned OpenAlex: /works?filter=openalex:<ids> returns those works, cites:<ids> the works
 * citing them.
 * @param route the intercepted request
 */
async function answer(route) {
    const url = new URL(route.request().url());
    const filter = url.searchParams.get("filter") ?? "";
    const [kind, list = ""] = filter.split(":");
    const ids = list.split("|").map((id) => id.replace(PREFIX, ""));
    let results = [];
    if (kind === "openalex") results = ids.filter((id) => WORKS[id]).map((id) => record(id));
    else if (kind === "cites")
        results = Object.keys(WORKS)
            .filter((w) => WORKS[w].refs.some((r) => ids.includes(r)))
            .map((id) => record(id));
    await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ meta: { count: results.length, next_cursor: null }, results }),
    });
}

export default {
    id: "W55",
    name: "Seed-based Literature Discovery, Snowballing and Citation Drill-down",
    data: "OpenAlex (REST), answered in the prepare with canned responses: seed work W1, the works W2 and W3 citing it, and its 8 references",

    async prepare(p) {
        await p.page.route("https://api.openalex.org/**", answer);
        // the base open: a sample, replaced by the network source as the Network data form does
        await p.openSample("Florentine families");
        await p.session(async (s) => {
            // load-from-a-network-source: OpenAlex around W1
            await s.data.import(
                { source: "openalex", config: { work: "W1" }, name: "OpenAlex W1" },
                { mode: "replace" },
            );
            // expand-a-node-from-a-network-source: W1, one step
            await s.data.expand(["W1"], { depth: 1 });
            // find-a-node: W2, selected
            await s.selection.apply({ nodes: ["W2"] }, "replace", { cause: "user" });
            // run-an-algorithm: PageRank, link prediction and Louvain (seeded), with the app's Run style
            const style = (name) => ({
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
            });
            await s.runs.start("pagerank", {}, { style: style("PageRank") });
            const links = s.runs.start("link-prediction", {}, { style: style("Link prediction") });
            await links;
            await s.runs.start("louvain", {}, { seed: 1, style: style("Louvain") });
            // bind-a-node-style-to-a-column: size by citations; add-a-tooltip: the title
            for (const [channel, name] of [
                ["node.size", "citedBy"],
                ["node.tooltip", "title"],
            ]) {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const proposal = s.styles.proposeEncoding({ column: { kind: "node", name }, channel });
                if (!proposal.ok) throw new Error(`no ${channel} binding for ${name}: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
            }
            // add-a-filter-card: within one hop of W1
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "neighborhood", seeds: ["W1"], depth: 1 },
                name: "Near W1",
            });
            // select-nodes-on-the-canvas: the papers of the three best-scoring predicted links
            const pairs = s.results.get(links.id).graph.pairs.slice(0, 3);
            await s.selection.apply({ nodes: [...new Set(pairs.flatMap((x) => [x.source, x.target]))] }, "replace", {
                cause: "user",
            });
            // save-and-open-a-camera-view: Collection
            await s.views.save([{ name: "Collection" }]);
        });
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
        await u.step(
            "9. Lay out by year (x) and citations (y): Data, node attributes +, X year, Y citedBy, Keep positions",
            async () => {
                await u.page
                    .getByRole("toolbar", { name: "Places" })
                    .getByRole("button", { name: "Data", exact: true })
                    .click();
                for (const [role, column] of [
                    ["X", "year"],
                    ["Y", "citedBy"],
                ]) {
                    await u.click("Add to node attributes");
                    await u.page.getByRole("menuitem", { name: role, exact: true }).hover();
                    await u.page.getByRole("menuitem", { name: column, exact: true }).click();
                }
                await u.click(canvasTool(u, "Layout"));
                await u.page
                    .getByRole("listbox", { name: "Layouts" })
                    .getByRole("option")
                    .filter({ has: u.page.getByText("Keep positions", { exact: true }) })
                    .click();
                await u.page
                    .getByRole("form", { name: "Keep positions" })
                    .getByRole("button", { name: "Apply" })
                    .click();
            },
        );
    },

    checks: {
        "expanding W1 reads its references in full: every work has a year and citations": async (g) => {
            const rows = await g.session(
                (s, ids) =>
                    s.data
                        .nodes({ scope: "graph" })
                        .filter((n) => ids.includes(n.id))
                        .map((n) => ({ id: n.id, year: n.year, cited: n.citedBy })),
                Object.keys(WORKS),
            );
            assert.equal(rows.length, Object.keys(WORKS).length);
            assert.deepEqual(
                rows.filter((r) => typeof r.year !== "number" || typeof r.cited !== "number").map((r) => r.id),
                [],
                "every work has a year and citations",
            );
        },
        "9. papers run left to right by year and bottom to top by citations": async (g) => {
            const rows = await g.session(
                (s, ids) =>
                    s.data
                        .nodes({ scope: "graph" })
                        .filter((n) => ids.includes(n.id))
                        .filter((n) => typeof n.year === "number" && typeof n.citedBy === "number")
                        .map((n) => ({ id: n.id, year: n.year, cited: n.citedBy, ...s.positions.get(n.id) })),
                Object.keys(WORKS),
            );
            // at least the seed and the two works citing it, whose years and citations all differ
            assert.ok(rows.length >= 3, JSON.stringify(rows));
            const byYear = [...rows].sort((a, b) => a.year - b.year);
            for (let i = 1; i < byYear.length; i++)
                if (byYear[i].year > byYear[i - 1].year)
                    assert.ok(byYear[i].x > byYear[i - 1].x, `${byYear[i].id} is right of ${byYear[i - 1].id}`);
            const byCited = [...rows].sort((a, b) => a.cited - b.cited);
            for (let i = 1; i < byCited.length; i++)
                if (byCited[i].cited > byCited[i - 1].cited)
                    assert.ok(byCited[i].y > byCited[i - 1].y, `${byCited[i].id} is above ${byCited[i - 1].id}`);
        },
        "the graph holds the 3 loaded works, the 8 expanded references and W4's reference": async (g) =>
            assert.deepEqual(
                (await g.session((s) => s.data.nodes({ scope: "graph" }).map((n) => n.id))).sort(),
                [...Object.keys(WORKS), TWO_STEPS].sort(),
            ),
        "every work has a PageRank value and a Louvain group": async (g) => {
            const missing = await g.session((s) => {
                const run = (a) => s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === a).id;
                const [pr, lv] = [run("pagerank"), run("louvain")];
                return s.data
                    .nodes()
                    .filter(
                        (n) =>
                            typeof s.results.get(pr).node(n.id)?.value !== "number" ||
                            typeof s.results.get(lv).node(n.id)?.group !== "number",
                    )
                    .map((n) => n.id);
            });
            assert.deepEqual(missing, []);
        },
        "the link prediction lists pairs, and the selection is the papers of its top three": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "link-prediction");
                const pairs = s.results.get(run.id).graph.pairs;
                return {
                    pairs: pairs.length,
                    top: pairs.slice(0, 3).flatMap((x) => [x.source, x.target]),
                    selected: [...s.selection.nodes],
                };
            });
            assert.ok(facts.pairs > 0, "pairs are listed");
            assert.deepEqual([...new Set(facts.top)].sort(), [...facts.selected].sort());
        },
        "size grows with citations": async (g) => {
            const rows = await g.session(
                (s, ids) =>
                    s.data
                        .nodes({ scope: "graph" })
                        .filter((n) => ids.includes(n.id) && typeof n.citedBy === "number")
                        .map((n) => ({
                            id: n.id,
                            cited: n.citedBy,
                            size: s.styles.explain({ node: n.id }).merged["node.size"] ?? null,
                        })),
                Object.keys(WORKS),
            );
            assert.ok(rows.length >= 3, JSON.stringify(rows));
            assert.deepEqual(
                rows.filter((r) => r.size === null).map((r) => r.id),
                [],
            );
            const sorted = rows.sort((a, b) => a.cited - b.cited);
            for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].size >= sorted[i - 1].size, sorted[i].id);
        },
        "the Near W1 card keeps W1 and its neighbors, not W12, and the Collection camera is saved": async (g) => {
            // W12 comes in only with W4's record; whether it is in the graph is the check above
            const facts = await g.session((s) => ({
                shown: s.data
                    .nodes({ scope: "visible" })
                    .map((n) => n.id)
                    .sort(),
                view: s.views.has("Collection"),
            }));
            assert.deepEqual(facts.shown, Object.keys(WORKS).sort(), "W1 and the works one step from it, not W12");
            assert.ok(facts.view, "the Collection camera is saved");
        },
    },

    pending: [
        {
            step: 15,
            action: "Record include/exclude screening decisions per candidate",
            reason: "missing: no screening log for include/exclude decisions per candidate",
        },
        { step: 16, action: "Import seeds from BibTeX / Zotero", reason: "missing: no BibTeX or Zotero reader" },
    ],
    knownBugs: [
        {
            check: "expanding W1 reads its references in full: every work has a year and citations",
            bug: 11399,
        },
        {
            check: "the graph holds the 3 loaded works, the 8 expanded references and W4's reference",
            bug: 11399,
        },
    ],
};
