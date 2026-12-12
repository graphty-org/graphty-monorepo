/**
 * Prepared-state calls, walk steps and readers the symptom-network, origin-destination flow and
 * genetics workflow tests (flows W373 to W402) share. Each prepared call is the element-api
 * equivalent of a shared step in design/user-research/app-coverage/acceptance/common.json, made
 * through `p.session` or `p.element`, so it runs only in a test's prepare; the walk steps use the
 * user's hands only; the readers run in checks through `g`.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { canvasTool } from "../steps.mjs";
import { loadWithRoles } from "./process-map-state.mjs";

/**
 * open-a-csv-file, then load-tables-with-column-roles: "Open a file" of the edge table (the base
 * open), then the edge table and, if given, the node table loaded again as one load with the roles
 * set; edges whose end the node table does not hold are left out.
 * @param p the prepared state's helpers
 * @param o the load
 * @param o.edges the edge table's file
 * @param o.edge its roles ({ source, target, weight })
 * @param [o.nodes] the node table's file, keyed by its id column
 * @param o.directed whether the graph is directed
 * @returns the graph's counts after the load
 */
export async function openTables(p, { edges, edge, nodes, directed }) {
    await p.openFile(edges);
    return loadWithRoles(p, {
        edges,
        edge,
        nodes,
        node: { key: "id" },
        directed,
        ...(nodes ? { unmatched: "leave-out" } : {}),
    });
}

/**
 * The symptom network: fixtures/symptom-edges.csv (9 items, 12 signed partial correlations) with
 * Weight weight, undirected, and with `nodes` the item table fixtures/symptom-item-roles.csv in the
 * same load.
 * @param p the prepared state's helpers
 * @param [nodes] whether the item table comes in with the first load
 */
export async function openSymptoms(p, nodes = false) {
    const counts = await openTables(p, {
        edges: "symptom-edges.csv",
        edge: { source: "source", target: "target", weight: "weight" },
        nodes: nodes ? "symptom-item-roles.csv" : undefined,
        directed: false,
    });
    assert.deepEqual(counts, { nodes: 9, edges: 12 }, "the symptom network is 9 items and 12 edges");
}

/**
 * The flow table: fixtures/od-flows.csv (From from, To to, Weight trips) with the design studio's
 * pantries.csv as the node table, directed, the unknown end P13 left out: 12 places, 18 flows.
 * With `fix`, every data issue is then fixed with the first fix it offers (fix-a-data-issue: the
 * repeated P03 -> P10 row merged), leaving 17.
 * @param p the prepared state's helpers
 * @param [fix] whether to fix the data issues
 * @returns the issue codes there were before the fixes
 */
export async function openFlows(p, fix = true) {
    const counts = await openTables(p, {
        edges: "od-flows.csv",
        edge: { source: "from", target: "to", weight: "trips" },
        nodes: "pantries.csv",
        directed: true,
    });
    assert.deepEqual(counts, { nodes: 12, edges: 18 }, "12 places and 18 flows once P13 is left out");
    if (!fix) return [];
    const codes = await p.session(async (s) => {
        const seen = s.data.issues().map((i) => i.code);
        for (const issue of s.data.issues()) {
            const first = issue.fixes?.[0];
            if (first) await s.data.fix(issue, first.code ?? first);
        }
        return seen;
    });
    assert.equal(await p.session((s) => s.data.edges().length), 17, `the repeated row merged (${codes})`);
    return codes;
}

/**
 * apply-a-layout: the layout set with its options, then settled.
 * @param p the prepared state's helpers
 * @param id the layout ("force", "circular", "hierarchical", "radial", ...)
 * @param [options] its options
 * @returns once it has settled
 */
export function layout(p, id, options = {}) {
    return p.session(
        async (s, o) => {
            await s.layout.set(o.id, { options: o.options });
            await s.layout.settle();
        },
        { id, options },
    );
}

/**
 * select-nodes-on-the-canvas or find-a-node: the nodes selected as a user selects them.
 * @param p the prepared state's helpers
 * @param nodes their ids
 * @returns once they are selected
 */
export function select(p, nodes) {
    return p.session((s, ids) => s.selection.apply({ nodes: ids }, "replace", { cause: "user" }), nodes);
}

/**
 * pin-a-node: the nodes pinned where the layout drew them.
 * @param p the prepared state's helpers
 * @param nodes their ids
 * @returns once they are pinned
 */
export function pin(p, nodes) {
    return p.session((s, ids) => s.positions.pin(ids), nodes);
}

/**
 * The id of the edge from one node to another (either way round on an undirected graph).
 * @param p the prepared state's helpers (or the readers)
 * @param source the first end
 * @param target the second end
 * @returns the edge's id, as a string
 */
export async function edgeId(p, source, target) {
    const id = await p.session(
        (s, o) => {
            const directed = s.config.data?.directed === true;
            const e = s.data
                .edges()
                .find(
                    (x) =>
                        (String(x.source) === o.source && String(x.target) === o.target) ||
                        (!directed && String(x.source) === o.target && String(x.target) === o.source),
                );
            return e ? String(e.id) : null;
        },
        { source, target },
    );
    assert.ok(id, `an edge ${source} - ${target}`);
    return id;
}

/**
 * A real click at a point on the page: the pointer moved there, pressed and released.
 * @param u the user's hands
 * @param at the point
 */
export async function clickAt(u, at) {
    await u.page.mouse.move(at.x - 6, at.y - 6);
    await u.page.mouse.move(at.x, at.y);
    await u.page.mouse.down();
    await u.page.mouse.up();
}

/**
 * The real pointer brought to rest on a point.
 * @param u the user's hands
 * @param at the point
 */
export async function restAt(u, at) {
    await u.page.mouse.move(at.x - 6, at.y - 6);
    await u.page.mouse.move(at.x, at.y);
}

/**
 * The Table dock (the canvas toolbar's Table, Shift+T), open on its Nodes tab, and the row of one
 * node clicked.
 * @param u the user's hands
 * @param id the node's id, which starts its row
 */
export async function tableRow(u, id) {
    const region = u.page.getByRole("region", { name: "Table" });
    if (!(await region.isVisible())) await u.click(canvasTool(u, "Table"));
    const grid = region.getByRole("grid", { name: "Nodes" });
    await grid.getByRole("row", { name: new RegExp(String.raw`^${id}\b`) }).click();
}

/**
 * Where one test's downloads are kept.
 * @param id the test's id
 * @returns the folder
 */
const downloads = (id) =>
    join(fileURLToPath(new URL("../../../..", import.meta.url)), "tmp/workflow-acceptance/downloads", id);

/**
 * Export (Control+E), Styles, then Export: the style file caught as the browser's download and
 * kept under tmp/workflow-acceptance/downloads/<id>/.
 * @param u the user's hands
 * @param id the test's id
 */
export async function exportStyles(u, id) {
    await u.key("Control+e");
    const dialog = u.page.getByRole("dialog", { name: "Export" });
    await dialog.getByRole("grid", { name: "What to export" }).getByText("Styles", { exact: true }).click();
    rmSync(downloads(id), { recursive: true, force: true });
    const coming = u.page.waitForEvent("download");
    await u.click(dialog.getByRole("button", { name: "Export", exact: true }));
    const file = await coming;
    await file.saveAs(join(downloads(id), file.suggestedFilename()));
}

/**
 * For checks: the style file a test downloaded.
 * @param id the test's id
 * @returns its name and parsed contents
 */
export function styleDownload(id) {
    const [name] = readdirSync(downloads(id));
    return { name, style: JSON.parse(readFileSync(join(downloads(id), name), "utf8")) };
}

/**
 * For checks: the inspector shows each of these values.
 * @param g the readers
 * @param values the values, as text
 */
export async function inspectorShows(g, values) {
    const text = await g.page.getByRole("complementary", { name: "Inspector" }).innerText();
    for (const v of values) assert.ok(text.includes(v), `${v} in the inspector: ${text}`);
}

/**
 * For checks: the inspector shows each field with its value on one row (the row's name is the
 * field, its value reads the value), not only somewhere in its text.
 * @param g the readers
 * @param fields the values the rows must read, by field name, as text
 */
export async function inspectorRows(g, fields) {
    const rows = await g.page
        .getByRole("complementary", { name: "Inspector" })
        .getByTestId("data-row")
        .evaluateAll((all) =>
            all.map((r) => [
                r.querySelector("[data-testid=data-row-name]")?.textContent?.trim() ?? "",
                r.querySelector("[data-testid=data-row-value]")?.textContent?.trim() ?? "",
            ]),
        );
    for (const [field, value] of Object.entries(fields)) {
        const row = rows.find(([name]) => name === field);
        assert.ok(row, `a ${field} row in the inspector: ${JSON.stringify(rows)}`);
        assert.equal(row[1], value, `the inspector's ${field} row`);
    }
}

/**
 * Show the legend (L) as the plan walks it: the card starts shown whenever a layer paints from the
 * data, so L hides it and L again shows it, each change waited for; a hidden card is shown by one L.
 * @param u the user's hands
 */
export async function legendByKey(u) {
    const region = u.page.getByRole("region", { name: "Legend" });
    // L is pressed where the keyboard is: never "/" first, whose Find box takes focus a frame
    // later and types the L instead. L toggles the card, so a shown card is hidden and shown again.
    const shown = await region.isVisible();
    await u.key("l");
    await region.waitFor({ state: shown ? "hidden" : "visible" });
    if (shown) {
        await u.key("l");
        await region.waitFor();
    }
}

/**
 * For checks: the Legend region is visible, its text names each of these words (layer and result
 * names, as the card titles its sections), and graphty-element's legend has a block for each
 * channel asked, bound to the column asked where one is given, which the card shows: a list
 * block's every row (its value, name or group) in the card's text, a ramp block as a ramp of its
 * kind (color, or size) in the card.
 * @param g the readers
 * @param words what the legend's text names
 * @param [blocks] a channel, or [channel, column], per legend block that must be there
 */
export async function legendLists(g, words, blocks = []) {
    const region = g.page.getByRole("region", { name: "Legend" });
    assert.ok(await region.isVisible(), "the Legend region is shown");
    const text = await region.innerText();
    for (const w of words) assert.ok(text.includes(w), `the legend names ${w}: ${text}`);
    const have = await g.session((s) =>
        s.styles.legend().map((b) => ({
            channel: b.channel,
            kind: b.kind,
            field: JSON.stringify(b.field?.path ?? null),
            rows: b.swatches
                .filter((w) => w.role !== "other" && w.extent === undefined)
                .map((w) => w.name ?? (w.rank === undefined ? String(w.value) : `Group ${String(w.rank)}`)),
        })),
    );
    const ramps = await region.getByTestId("ramp-row").evaluateAll((rows) => rows.map((r) => r.dataset.variant));
    for (const want of blocks) {
        const [channel, column] = Array.isArray(want) ? want : [want, ""];
        const block = have.find((b) => b.channel === channel && b.field.includes(column) && b.kind !== "literal");
        assert.ok(block, `a legend block on ${channel} by ${column}: ${JSON.stringify(have)}`);
        if (block.kind === "sequential" || block.kind === "diverging") {
            const variant = /size|width/.test(channel) ? "size" : "color";
            assert.ok(
                ramps.includes(variant),
                `the card draws a ${variant} ramp for ${channel}: ${JSON.stringify(ramps)}`,
            );
        } else {
            for (const row of block.rows)
                assert.ok(text.includes(row), `the card lists ${row} for ${channel}: ${text}`);
        }
    }
}

/**
 * For checks: the binding one Everything layer holds on a channel.
 * @param g the readers
 * @param channel the channel ("edge.color", ...)
 * @returns the binding, or undefined
 */
export function binding(g, channel) {
    return g.session((s, c) => {
        const kind = c.split(".")[0];
        return s.styles.list().find((l) => l.name === "Everything" && l.target === kind)?.encode?.[c];
    }, channel);
}

/**
 * For checks: the legend block's kind ("diverging", ...) for a channel.
 * @param g the readers
 * @param channel the channel
 * @returns the kind, or undefined
 */
export function legendKind(g, channel) {
    return g.session((s, c) => s.styles.legend().find((b) => b.channel === c)?.kind, channel);
}

/**
 * For checks: the layout's id and options.
 * @param g the readers
 * @returns the layout id and its options
 */
export function layoutNow(g) {
    return g.session((s) => ({ id: s.layout.id, options: { ...s.layout.options } }));
}

/**
 * For checks: a run's main field per node, from the last run of an algorithm.
 * @param g the readers
 * @param algorithm the algorithm key
 * @returns the run's status, whether it is out of date, and id to value
 */
export function runValues(g, algorithm) {
    return g.session((s, key) => {
        const run = [...s.runs.list()].reverse().find((r) => r.algorithm === key);
        if (!run) return { status: null, values: {} };
        const path = s.results.path(run.id);
        const values = {};
        for (const n of s.data.nodes()) {
            const v = s.styles.valueAt({ node: n.id }, path);
            if (v !== undefined && v !== null) values[n.id] = v;
        }
        return { status: run.status, stale: run.stale ?? null, values };
    }, algorithm);
}

/**
 * For checks: the groups of a grouping run's main field, as sorted lists of node ids, sorted.
 * @param g the readers
 * @param algorithm the algorithm key
 * @returns the groups
 */
export async function groupsOf(g, algorithm) {
    const { values } = await runValues(g, algorithm);
    const by = {};
    for (const [id, v] of Object.entries(values)) {
        by[v] ??= [];
        by[v].push(id);
    }
    return Object.values(by)
        .map((m) => m.sort())
        .sort((a, b) => a[0].localeCompare(b[0]));
}

/**
 * For checks: the visible edges as "source>target" pairs, sorted.
 * @param g the readers
 * @returns the pairs
 */
export function shownPairs(g) {
    return g.session((s) =>
        s.data
            .edges({ scope: "visible" })
            .map((e) => `${e.source}>${e.target}`)
            .sort(),
    );
}

/**
 * For checks: every node has a drawn position, as graphty-element reports it.
 * @param g the readers
 * @returns the ids of nodes without one
 */
export function unplaced(g) {
    return g.session((s) =>
        s.data
            .nodes()
            .filter((n) => {
                const at = s.positions.get(n.id);
                return !at || !Number.isFinite(at.x) || !Number.isFinite(at.y);
            })
            .map((n) => String(n.id)),
    );
}

/**
 * The haplotype network: fixtures/hap-edges.csv (From source, To target) with
 * fixtures/hap-nodes.csv (Key id), undirected: 8 haplotypes, 8 edges.
 * @param p the prepared state's helpers
 */
export async function openHaplotypes(p) {
    const counts = await openTables(p, {
        edges: "hap-edges.csv",
        edge: { source: "source", target: "target" },
        nodes: "hap-nodes.csv",
        directed: false,
    });
    assert.deepEqual(counts, { nodes: 8, edges: 8 }, "8 haplotypes and 8 edges");
}

/**
 * The rooted tree: fixtures/tree-edges.csv (From parent, To child, Weight length), directed: 15
 * nodes, 14 branches.
 * @param p the prepared state's helpers
 */
export async function openTree(p) {
    const counts = await openTables(p, {
        edges: "tree-edges.csv",
        edge: { source: "parent", target: "child", weight: "length" },
        directed: true,
    });
    assert.deepEqual(counts, { nodes: 15, edges: 14 }, "15 nodes and 14 branches");
}
