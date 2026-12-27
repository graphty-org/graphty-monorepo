/**
 * More prepared-state helpers several workflow tests share, beside prepare.mjs: a second file
 * added as a source, columns joined onto the nodes, data issues fixed, a layout applied and a
 * layer added. Each sets up its shared step the way common.json's prepared equivalent says,
 * through graphty-element's public API on the workspace element (p.session), never through the UI.
 * Walks never call these.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A data file by name, found as the runner finds one (fixtures/ first, then the design studio's
 * files). A test file may not import run.mjs: the runner imports the test while its own top-level
 * await is still running, so the import would never settle.
 * @param name the file
 * @returns its path
 */
export function fixturePath(name) {
    if (isAbsolute(name)) return name;
    const own = join(here, "fixtures", name);
    return existsSync(own) ? own : join(here, "../../../design/ui/studio/tool/files", name);
}

/**
 * A data file's name and text, to hand to the page.
 * @param name the file, as fixturePath finds it
 * @returns the file's name and its text
 */
const fileArg = (name) => ({ name: basename(name), text: fileText(name) });

/**
 * A data file's text, found as fixturePath finds it, to pass to a page function as its argument.
 * @param name the file
 * @returns its text
 */
export function fileText(name) {
    return readFileSync(fixturePath(name), "utf8");
}

/**
 * add-a-second-source: the file added as a separate source, the choice the join screen offers
 * when the source-steps experiment is off (session.data.import with mode "merge"). Nodes whose ids
 * match the open graph's are the same nodes.
 * @param p the prepared-state helpers
 * @param name the file
 * @param [mapping] the roles of its columns (a TableMapping), when the names are not guessed
 * @returns when the source is in
 */
export function addSource(p, name, mapping) {
    return p.session(
        async (s, f) => {
            await s.data.import(
                { config: { file: new File([f.text], f.name) }, name: f.name },
                { mode: "merge", ...(f.mapping ? { mapping: f.mapping } : {}) },
            );
        },
        { ...fileArg(name), mapping },
    );
}

/**
 * join-columns-onto-nodes: a table's columns joined onto the nodes whose id equals its key column,
 * as the join screen does (graphty/src/workspace/join/commands.ts finishJoin: the table prepared
 * onto the graph, then loaded with the join); rows whose key is not in the graph are left out.
 * @param p the prepared-state helpers
 * @param name the file
 * @param key the table's key column
 * @param columns the columns to join
 * @param [extra] more of the join screen's choices, such as unmatchedRows "add"
 * @returns the join report (matched and unmatched keys) the join screen shows
 */
export function joinOntoNodes(p, name, key, columns, extra = {}) {
    return p.session(
        async (s, o) => {
            const draft = await s.data.prepare(
                { config: { file: new File([o.text], o.name) }, name: o.name },
                { onto: "graph", guess: "values" },
            );
            // node-values, as the join screen passes it: a table whose other columns also name nodes
            // (a manager column) is otherwise guessed as a table of edges
            const join = { shape: "node-values", keys: [{ file: o.key, graph: "id" }], columns: o.columns, ...o.extra };
            const report = structuredClone(draft.joinReport(join));
            await draft.load({ join });
            return report;
        },
        { ...fileArg(name), key, columns, extra },
    );
}

/**
 * fix-a-data-issue: every open issue of a code fixed with the fix code it offers (or the fix its data
 * already shows, its `current`, which only marks it settled), or set aside.
 * @param p the prepared-state helpers
 * @param fixes issue code to a fix code, or to "ignore"
 * @returns the issue codes there were, before the fixes
 */
export function fixIssues(p, fixes) {
    return p.session(async (s, f) => {
        const issues = s.data.issues();
        for (const issue of issues) {
            const fix = f[issue.code];
            if (fix === "ignore") await s.data.ignoreIssue(issue);
            else if (fix) {
                if (issue.current !== fix && !(issue.fixes ?? []).some((x) => (x.code ?? x) === fix))
                    throw new Error(`issue ${issue.code} offers no fix ${fix}: ${JSON.stringify(issue.fixes)}`);
                await s.data.fix(issue, fix);
            }
        }
        return issues.map((issue) => issue.code);
    }, fixes);
}

/**
 * apply-a-layout: the layout set as the Layout dialog sets it, then settled.
 * @param p the prepared-state helpers
 * @param id the layout ("force", "circular", "hierarchical", ...)
 * @param choice { engine, options } as session.layout.set takes them
 * @returns when the layout has settled
 */
export function applyLayout(p, id, choice = {}) {
    return p.session(
        async (s, o) => {
            await s.layout.set(o.id, o.choice);
            await s.layout.settle();
        },
        { id, choice },
    );
}

const AXES = new Set(["x", "y", "z"]);

/**
 * load-tables-with-column-roles: the base open of the edge table through "Open a file", then the
 * edge table (and the node table, if any) read again as one load with the roles set, replacing the
 * base open's load, and the graph's direction set as the Fields controls set it.
 * @param p the prepared-state helpers
 * @param o the load
 * @param o.edges the edge table, the base open
 * @param [o.nodes] the node table, if any
 * @param [o.roles] { nodes, edges }: TableMapping fields over the guessed ones; `x`, `y` and `z` on
 *   the nodes name position columns, which are set as roles after the load
 * @param o.directed whether the graph is directed
 * @param [o.open] the file the base open opens, when it is not the edge table: an edge table whose
 *   ends the app cannot guess (bait and prey that name different proteins) opens on the Data place
 *   for its ends to be picked, with no Everything layer to wait on, so another file opens first
 */
export async function loadTables(p, { nodes, edges, roles = {}, directed, open = edges }) {
    await p.openFile(open);
    await p.session(
        async (s, o) => {
            const config = o.nodes
                ? { nodeFile: new File([o.nodes.text], o.nodes.name), edgeFile: new File([o.edges.text], o.edges.name) }
                : { file: new File([o.edges.text], o.edges.name) };
            const draft = await s.data.prepare({ config, name: o.edges.name }, { guess: "values" });
            const guessed = draft.mapping;
            const mapping = guessed.tables
                ? {
                      tables: Object.fromEntries(
                          Object.entries(guessed.tables).map(([table, m]) => [
                              table,
                              { ...m, ...o.roles[m.rowsAre === "nodes" ? "nodes" : "edges"] },
                          ]),
                      ),
                  }
                : { ...guessed, ...o.roles.edges };
            await draft.load({ mapping, directed: o.directed, mode: "replace" });
            await s.config.set({ data: { directed: o.directed } });
            // position columns are roles of their own (the Fields "+" menu's X, Y and Z), and a
            // graph with positions is drawn where they say (the Layout dialog's Keep positions)
            const axes = Object.entries(o.positions);
            for (const [axis, name] of axes) await s.data.setRole({ kind: "node", name }, axis);
            if (axes.length > 0) {
                await s.layout.set("fixed");
                await s.layout.settle();
            }
        },
        {
            nodes: nodes && fileArg(nodes),
            edges: fileArg(edges),
            roles: {
                ...roles,
                nodes: Object.fromEntries(Object.entries(roles.nodes ?? {}).filter(([k]) => !AXES.has(k))),
            },
            positions: Object.fromEntries(Object.entries(roles.nodes ?? {}).filter(([k]) => AXES.has(k))),
            directed,
        },
    );
}

/**
 * add-a-filter-card: a card in Data place > Filters, written as the card editor writes one: one
 * group that starts with All and keeps (or takes out) what each step's rule matches.
 * @param p the prepared-state helpers
 * @param o the card
 * @param o.name its name
 * @param o.side "nodes" or "edges"
 * @param o.steps [{ op: "keep" | "except", rule }]
 * @returns the card's condition id
 */
export function filterCard(p, { name, side, steps }) {
    return p.session(
        async (s, o) => {
            const run = await s.visibility.addCondition({
                effect: "keep",
                name: o.name,
                rule: {
                    kind: "union",
                    side: o.side,
                    within: "graph",
                    branches: [{ start: "all", steps: o.steps }],
                },
            });
            return run.id;
        },
        { name, side, steps },
    );
}

/**
 * run-an-algorithm: a run started with the style the app's Run passes
 * (graphty/src/workspace/analyze/run.ts): layers named for the algorithm, a folder of "Group N"
 * layers for a grouping, the categorical group palettes.
 * @param p the prepared-state helpers
 * @param key the algorithm ("louvain", "degree", ...)
 * @param name the app's name for it ("Louvain")
 * @param params its settings
 * @param [options] the run's other options, beside the style ({ seed: 1 })
 * @returns the run's id
 */
export function runAlgorithm(p, key, name, params = {}, options = {}) {
    return p.session(
        async (s, o) => {
            // a run is a thenable that settles with its result, so keep the run to read its id
            const run = s.runs.start(o.key, o.params, {
                ...o.options,
                style: {
                    name: o.name,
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
            });
            await run;
            return run.id;
        },
        { key, name, params, options },
    );
}

/**
 * bind-a-node-style-to-a-column and bind-an-edge-style-to-a-column: the binding written into the
 * Everything layer, as the Style panel writes it (graphty/src/workspace/style/row.ts), replacing
 * the layer's literal on that channel.
 * @param p the prepared-state helpers
 * @param channel the style channel ("node.color", "edge.width", ...)
 * @param by a data column's name, { column, values } for a column with its own colors per value, or
 *   { run, field } for a result
 * @param extra fields merged into the proposed binding ({ midpoint: 0 } for a scale centered on 0:
 *   a color binding then takes a diverging palette, unless extra names a palette)
 * @returns when the binding is written
 */
export function bindStyle(p, channel, by, extra = {}) {
    return p.session(
        async (s, o) => {
            const kind = o.channel.split(".")[0];
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === kind);
            const by = typeof o.by === "string" ? { column: o.by } : o.by;
            const spec = {
                ...by,
                ...(typeof by.column === "string" ? { column: { kind, name: by.column } } : {}),
                channel: o.channel,
            };
            const proposal = s.styles.proposeEncoding(spec);
            if (!proposal.ok)
                throw new Error(`no ${o.channel} binding for ${JSON.stringify(o.by)}: ${JSON.stringify(proposal)}`);
            const binding = { ...proposal.binding, ...o.extra };
            // A proposed number color names the default sequential palette, and the legend's kind is
            // the palette's kind, so a midpoint alone draws no diverging scale: name a diverging
            // palette with it, as the Style panel's palette picker does.
            if (o.extra.midpoint !== undefined && o.extra.palette === undefined && binding.palette !== undefined) {
                const palettes = s.catalog.palettes();
                if (palettes.find((each) => each.id === binding.palette)?.kind !== "diverging")
                    binding.palette = palettes.find((each) => each.kind === "diverging").id;
            }
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== o.channel));
            await s.styles.update(own.id, { set, encode: { ...own.encode, [o.channel]: binding } });
        },
        { channel, by, extra },
    );
}

/**
 * add-a-style-layer-with-a-condition: a layer added as the Style tree adds one.
 * @param p the prepared-state helpers
 * @param layer { name, target, selector, set }
 * @returns when the layer is added
 */
export function styleLayer(p, layer) {
    return p.session(async (s, l) => {
        await s.styles.add(l);
    }, layer);
}

/**
 * For checks: every node's or edge's drawn value of one style channel on the workspace element, by
 * id ("#RRGGBB" for a color), as graphty-element explains it. The dry run's g.nodeLook reads the
 * page's first graphty-element; this reads the workspace's.
 * @param g the readers
 * @param kind "node" or "edge"
 * @param channel the style channel
 * @param [scope] the data scope to read ("graph" for the hidden ones too); what is shown when absent
 * @returns id to drawn value
 */
export function look(g, kind, channel, scope) {
    return g.session(
        (s, o) => {
            const out = {};
            const options = o.scope === undefined ? undefined : { scope: o.scope };
            for (const rec of o.kind === "node" ? s.data.nodes(options) : s.data.edges(options)) {
                const v = s.styles.explain({ [o.kind]: rec.id }).merged[o.channel];
                out[rec.id] = v && typeof v === "object" && "hex" in v ? v.hex.toUpperCase() : (v ?? null);
            }
            return out;
        },
        { kind, channel, scope },
    );
}

/**
 * For checks: the Legend region is visible and graphty-element's legend has a block for each
 * channel asked, each by the field asked (a column name or a result key found in its path).
 * @param g the readers
 * @param want [[channel, field], ...]
 */
export async function legendShows(g, want) {
    if (!(await g.page.getByRole("region", { name: "Legend" }).isVisible()))
        throw new Error("the Legend region is hidden");
    const blocks = await g.session((s) =>
        s.styles.legend().map((b) => ({ channel: b.channel, field: JSON.stringify(b.field ?? b.layer ?? b) })),
    );
    for (const [channel, field] of want)
        if (!blocks.some((b) => b.channel === channel && b.field.includes(field)))
            throw new Error(`no legend block for ${channel} by ${field} in ${JSON.stringify(blocks)}`);
}

/**
 * For checks: every simple route from one node to another of at most `cap` edges, worked out here
 * from a fixture's edge list, to hold an Every route answer against.
 * @param edges [[source, target], ...]
 * @param from the first node
 * @param to the last node
 * @param cap the longest route, in edges
 * @param directed whether a route follows edges only from source to target
 * @returns each route as its node ids joined by spaces, sorted
 */
export function simpleRoutes(edges, from, to, cap, directed = false) {
    const next = new Map();
    const link = (a, b) => next.set(a, [...(next.get(a) ?? []), b]);
    for (const [a, b] of edges) {
        link(a, b);
        if (!directed) link(b, a);
    }
    const out = [];
    const walk = (path) => {
        const at = path.at(-1);
        if (at === to) {
            out.push(path.join(" "));
            return;
        }
        if (path.length > cap) return;
        for (const n of new Set(next.get(at) ?? [])) if (!path.includes(n)) walk([...path, n]);
    };
    walk([from]);
    return out.sort();
}

/**
 * For checks: a fixture CSV's rows as objects, numbers read as numbers.
 * @param name the file
 * @returns the rows
 */
export function csvRows(name) {
    const [head, ...lines] = readFileSync(fixturePath(name), "utf8").trim().split("\n");
    const keys = head.split(",");
    return lines.map((line) =>
        Object.fromEntries(
            line.split(",").map((v, i) => [keys[i], v !== "" && !Number.isNaN(Number(v)) ? Number(v) : v]),
        ),
    );
}

/**
 * For checks: a drawn channel never goes down as a value goes up, and does vary.
 * @param records the node or edge records
 * @param drawn id to drawn value
 * @param value the record's value
 * @param what what is checked, for the message
 */
export function rises(records, drawn, value, what) {
    const sorted = records.filter((r) => typeof value(r) === "number").sort((a, b) => value(a) - value(b));
    for (let i = 1; i < sorted.length; i++)
        if (drawn[sorted[i].id] < drawn[sorted[i - 1].id])
            throw new Error(`${what}: ${sorted[i].id} has more but is drawn smaller`);
    if (drawn[sorted.at(-1).id] <= drawn[sorted[0].id]) throw new Error(`${what} does not vary`);
}

/**
 * For checks: the latest Shortest path run, its nodes in path order (graphty-element marks each
 * node on the path with `onPath` and its `order`), whether it is out of date, and its settings.
 * @param g the readers
 * @param [scope] the nodes to read ("graph" for the hidden ones too); what is shown when absent
 * @returns the path's node ids, its stale note (null when current) and its settings
 */
export function latestPath(g, scope) {
    return g.session((s, scope) => {
        const run = s.runs.list().findLast((r) => r.algorithm === "shortest-path");
        const r = run && s.results.get(run.id);
        return {
            nodes: s.data
                .nodes(scope === undefined ? undefined : { scope })
                .filter((n) => r?.node(n.id)?.onPath)
                .sort((a, b) => r.node(a.id).order - r.node(b.id).order)
                .map((n) => String(n.id)),
            stale: run?.stale ?? null,
            params: run ? { ...run.params } : null,
        };
    }, scope);
}

/**
 * For checks: the latest Every route run, each route as its node ids joined by spaces (sorted),
 * which way it followed the edges, and whether it is out of date.
 * @param g the readers
 * @returns the routes, the run's direction and longest route, and its stale note (null when current)
 */
export function latestRoutes(g) {
    return g.session((s) => {
        const run = s.runs.list().findLast((r) => r.algorithm === "all-paths");
        const r = run && s.results.get(run.id);
        return {
            routes: (r?.graph?.paths ?? []).map((p) => p.nodes.map(String).join(" ")).sort(),
            direction: run?.params?.direction ?? null,
            maxLength: run?.params?.maxLength ?? null,
            stale: run?.stale ?? null,
        };
    });
}

/**
 * For checks: every note, its text, tags and what it is about (as JSON).
 * @param g the readers
 * @returns [{ text, tags, targets }]
 */
export function notes(g) {
    return g.session((s) =>
        s.notes.list().map((n) => ({ text: n.text, tags: [...(n.tags ?? [])], targets: JSON.stringify(n.targets) })),
    );
}

/**
 * For checks: there is exactly one note, about this node, with these tags (and this text, if given).
 * @param g the readers
 * @param node the node's id
 * @param tags its tags
 * @param [text] its text
 */
export async function oneNoteOn(g, node, tags, text) {
    const all = await notes(g);
    if (all.length !== 1) throw new Error(`one note, not ${all.length}: ${JSON.stringify(all)}`);
    const [note] = all;
    if (JSON.stringify(note.tags) !== JSON.stringify(tags)) throw new Error(`tags ${JSON.stringify(note.tags)}`);
    if (!note.targets.includes(JSON.stringify(node))) throw new Error(`about ${note.targets}, not ${node}`);
    if (text !== undefined && note.text !== text) throw new Error(`text "${note.text}"`);
}

/**
 * For checks: the first filter card's counts on one side, as the card reads them.
 * @param g the readers
 * @param side "nodes" or "edges"
 * @returns how many the card keeps and of how many
 */
export async function cardCount(g, side) {
    const counts = await g.session((s, k) => s.visibility.conditionCounts().find((c) => c[k])?.[k], side);
    return { shown: counts?.matched, total: counts?.total };
}

/**
 * add-a-filter-card, the "Except self-loops" card: a card that hides every edge from a node to itself.
 * @param p the prepared-state helpers
 * @param name the card's name
 * @returns the card's condition id
 */
export function hideSelfLoops(p, name) {
    return filterCard(p, { name, side: "edges", steps: [{ op: "except", rule: { kind: "self-loop" } }] });
}

/**
 * For checks: the layout's id and seed, as session.layout reports them.
 * @param g the readers
 * @returns the layout id and its seed
 */
export function layoutOf(g) {
    return g.session((s) => ({ id: s.layout.id, seed: s.layout.options?.seed }));
}

/**
 * For checks: the ids of the nodes shown now, sorted.
 * @param g the readers
 * @returns the ids, as strings
 */
export function shownIds(g) {
    return g.session((s) =>
        s.data
            .nodes({ scope: "visible" })
            .map((n) => String(n.id))
            .sort(),
    );
}

/**
 * For checks: what a score column holds (session.data.deriveScore): each term's values rescaled
 * to 0..1 by their smallest and largest number, times the term's weight, summed; an element
 * missing a number for any term scores null.
 * @param columns one array of values per term, aligned by element
 * @param weights each term's weight
 * @returns the score per element
 */
export function scoreOf(columns, weights) {
    const ranges = columns.map((values) => {
        const numbers = values.filter((v) => Number.isFinite(v));
        return [Math.min(...numbers), Math.max(...numbers)];
    });
    return columns[0].map((_, at) =>
        columns.reduce((sum, values, k) => {
            if (sum === null || !Number.isFinite(values[at])) return null;
            const [min, max] = ranges[k];
            return sum + (max > min ? ((values[at] - min) / (max - min)) * weights[k] : 0);
        }, 0),
    );
}

/**
 * The entries graphty-element's legend (session.styles.legend()) gives a reader to find in the
 * legend card: each listed block's values by the name it carries (a renamed group's name, "Group N"
 * for a ranked group, a category's own text) -- only the categorical blocks, the ones whose rows are
 * the data's own values. Ramps (sequential and diverging blocks) and Other rows are left out: the
 * card draws those as a bar and a count. A fixed value (literal or highlight) is left out too: the
 * card names its row by its layer or run, never by its color code. As the card does
 * (graphty/src/workspace/canvas/legendWords.ts keyBlocks), so are a block or a row a layer above
 * paints over, one that paints nothing, and a text channel's block (a label is its own key).
 * @param x the readers (g) or the prepared state's helpers (p)
 * @returns the entries, in the element's order
 */
export function legendEntries(x) {
    return x.session((s) =>
        s.styles
            .legend()
            .filter(
                (b) =>
                    b.kind === "categorical" &&
                    b.painted !== 0 &&
                    b.scope?.count !== 0 &&
                    !/^(node|edge)\.(label|xlabel|tooltip|arrow(Head|Tail)Text)/.test(b.channel) &&
                    !b.facts.some((f) => f.code === "legend.painted-over"),
            )
            .flatMap((b) =>
                b.swatches
                    .filter((w) => w.role !== "other" && w.hidden !== true && w.paintedOverBy === undefined)
                    .map((w) => w.name ?? (w.rank === undefined ? w.value : `Group ${w.rank}`))
                    .filter((name) => typeof name === "string" && name.length > 0),
            ),
    );
}

/**
 * For checks: the legend card is shown and lists every entry graphty-element's legend reports
 * (legendEntries), and at least one.
 * @param g the readers
 * @returns the entries
 */
export async function legendMatches(g) {
    const region = g.page.getByRole("region", { name: "Legend" });
    if (!(await region.isVisible())) throw new Error("the Legend region is hidden");
    const shown = await region.innerText();
    const want = await legendEntries(g);
    if (want.length === 0) throw new Error("graphty-element's legend lists no entry");
    const missing = want.filter((entry) => !shown.includes(entry));
    if (missing.length) throw new Error(`the legend card does not list ${missing.join(", ")}: ${shown}`);
    return want;
}

/**
 * graphty-element's histogram of a column over a scope in a condition card's 32 bins
 * (session.scope.histogram), which the card draws: what a walk waits for the card to show.
 * @param x the prepared state's helpers (p) or the readers (g)
 * @param path the column's path ("data.similarity")
 * @param within the scope the card counts over ("visible", "graph")
 * @returns the histogram
 */
export function cardHistogram(x, path, within) {
    return x.session((s, o) => s.scope.histogram(o.path, { bins: 32, within: o.within }), { path, within });
}

/**
 * For checks: how many of the workspace graph's nodes graphty-element draws outside its canvas (or
 * not at all), by each node's screen position (element.nodeScreenPosition), and how many nodes
 * there are.
 * @param g the readers
 * @returns the number of nodes (nodes) and of those drawn outside (outside)
 */
export function nodesOffCanvas(g) {
    return g.element((e) => {
        const box = e.getBoundingClientRect();
        const ids = e.session.data.nodes({ scope: "graph" }).map((n) => n.id);
        const outside = ids.filter((id) => {
            const at = e.nodeScreenPosition(id);
            return !at || at.x < 0 || at.y < 0 || at.x > box.width || at.y > box.height;
        }).length;
        return { nodes: ids.length, outside };
    });
}

/**
 * The large graph the scale steps open (design/ui/studio/tool/files/staff-50k.graphml, 50,000 nodes
 * and 100,000 edges). Git ignores it: `python3 design/ui/studio/tool/files/big-50k.py` writes it.
 * @returns its name, once it is known to be there
 */
export function largeGraph() {
    if (!existsSync(fixturePath("staff-50k.graphml")))
        throw new Error("staff-50k.graphml is missing: run python3 design/ui/studio/tool/files/big-50k.py first");
    return "staff-50k.graphml";
}
