/**
 * Prepared-state calls several workflow tests share (README.md, "Prepared state"): each is the
 * element-api equivalent of a shared step in design/user-research/app-coverage/acceptance/common.json,
 * made through `p.session`, so it runs only in a test's prepare.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A data file's path, found as the runner finds one (run.mjs fileOf; importing the runner from a
 * test's module would import it into itself): fixtures/ first, then design/ui/studio/tool/files/.
 * @param name the file
 * @returns its path
 */
export function fileOf(name) {
    const fixture = join(here, name);
    return existsSync(fixture) ? fixture : join(here, "../../../../design/ui/studio/tool/files", name);
}

/**
 * load-tables-with-column-roles: after the base open of the edge table, load a node table and an
 * edge table as one pair, as "Open a file" does when both files are chosen (graphty/src/workspace/start/open.ts),
 * replacing what the base open loaded.
 * @param p the prepared state's helpers
 * @param nodes the node table's file name (fixtures/ first, then design/ui/studio/tool/files/)
 * @param edges the edge table's file name
 * @param roles the columns' roles, as the Data page's column roles name them
 * @param roles.key the node table's key column
 * @param roles.source the edge table's From column
 * @param roles.target the edge table's To column
 * @param [roles.weight] the edge table's Weight column
 * @param choices the load's other choices (directed, unmatched)
 */
export async function loadTables(p, nodes, edges, roles, choices = {}) {
    await p.session(
        async (s, a) => {
            const type = (name) => (name.endsWith(".tsv") ? "text/tab-separated-values" : "text/csv");
            const nodeFile = new File([a.nodes.text], a.nodes.name, { type: type(a.nodes.name) });
            const edgeFile = new File([a.edges.text], a.edges.name, { type: type(a.edges.name) });
            const mapping = {
                nodes: { rowsAre: "nodes", key: a.roles.key },
                edges: {
                    rowsAre: "edges",
                    source: a.roles.source,
                    target: a.roles.target,
                    ...(a.roles.weight === undefined ? {} : { weight: a.roles.weight }),
                },
            };
            await s.data.import(
                { config: { nodeFile, edgeFile }, name: a.edges.name },
                { mode: "replace", mapping, ...a.choices },
            );
        },
        {
            roles,
            nodes: { name: nodes, text: readFileSync(fileOf(nodes), "utf8") },
            edges: { name: edges, text: readFileSync(fileOf(edges), "utf8") },
            choices,
        },
    );
}

/**
 * add-a-second-source and join-columns-onto-nodes: a file added beside the open graph (without the
 * source-steps experiment, the join screen's choice to add it), or, with a join choice, joined onto
 * the graph as the join screen joins it.
 * @param p the prepared state's helpers
 * @param name the file name
 * @param choices the load's choices (join, unmatched, ...)
 */
export async function addFile(p, name, choices = {}) {
    await p.session(
        async (s, a) => {
            const file = new File([a.text], a.name, { type: "text/csv" });
            if (a.choices.join === undefined) {
                await s.data.import({ config: { file }, name: a.name }, { mode: "merge", ...a.choices });
                return;
            }
            // a join goes through a draft prepared onto the graph, as the join screen loads it:
            // session.data.import drops a join choice (issue #11096)
            const draft = await s.data.prepare({ config: { file }, name: a.name }, { onto: "graph" });
            await draft.load(a.choices);
        },
        { name, text: readFileSync(fileOf(name), "utf8"), choices },
    );
}

/**
 * bind-a-node-style-to-a-column / bind-an-edge-style-to-a-column: the binding written into the
 * Everything layer of that kind, replacing the layer's literal on the channel, as the Style panel
 * does (graphty/src/workspace/style/row.ts).
 * @param p the prepared state's helpers
 * @param spec what to bind
 * @param spec.channel "node.color", "edge.width", ...
 * @param [spec.column] a data column's name
 * @param [spec.run] a run's id, with spec.field
 * @param [spec.field] the run's field
 * @param [spec.extra] fields written over the proposed binding (a midpoint, a palette)
 */
export async function bind(p, spec) {
    await p.session(async (s, a) => {
        const target = a.channel.split(".")[0];
        const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
        const proposal = s.styles.proposeEncoding(
            a.run === undefined
                ? { column: { kind: target, name: a.column }, channel: a.channel }
                : { run: a.run, field: a.field, channel: a.channel },
        );
        if (!proposal.ok) throw new Error(`no ${a.channel} binding: ${JSON.stringify(proposal)}`);
        const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([channel]) => channel !== a.channel));
        await s.styles.update(own.id, {
            set,
            encode: { ...own.encode, [a.channel]: { ...proposal.binding, ...a.extra } },
        });
    }, spec);
}

/**
 * run-an-algorithm: start a run with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
 * and wait for it.
 * @param p the prepared state's helpers
 * @param key the algorithm
 * @param name the app's name for it, the style layer's name
 * @param [params] the run's settings
 * @param [options] more start options (seed)
 * @returns the run's id
 */
export function run(p, key, name, params = {}, options = {}) {
    return p.session(
        async (s, a) => {
            const started = s.runs.start(a.key, a.params, {
                ...a.options,
                style: {
                    name: a.name,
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
            const done = await started;
            return done?.id ?? started.id;
        },
        { key, name, params, options },
    );
}

/**
 * load-from-a-network-source: a Neo4j load from the form's Load, against the stand-in server
 * fixtures/mock-neo4j.mjs answers, replacing what the base open loaded (graphty/src/workspace/server/ServerForm.tsx
 * passes the same input and options).
 * @param p the prepared state's helpers
 * @param load the load
 * @param load.endpoint the server's address
 * @param load.query the Cypher query the form holds
 * @param [load.limit] the form's Limit (maxNodes)
 * @param [load.expand] the form's "Expand on double-click" (depth, direction, limit), or none
 * @param [load.name] the source's name
 */
export async function loadNeo4j(p, { endpoint, query, limit, expand, name = "Neo4j bank.example" }) {
    await p.session(
        async (s, a) => {
            await s.data.import(
                { source: "neo4j", config: { query: a.query, database: "neo4j" }, name: a.name },
                {
                    mode: "replace",
                    endpoint: a.endpoint,
                    ...(a.limit === undefined ? {} : { limits: { maxNodes: a.limit, onLimit: "stop" } }),
                    ...(a.expand === undefined ? {} : { expand: { trigger: "double-click", ...a.expand } }),
                },
            );
        },
        { endpoint, query, limit, expand, name },
    );
}

/**
 * load-from-a-network-source: a SPARQL CONSTRUCT load from the form's Load, against the stand-in
 * endpoint fixtures/mock-sparql.mjs answers, replacing what the base open loaded.
 * @param p the prepared state's helpers
 * @param load the load
 * @param load.endpoint the endpoint's address
 * @param load.query the CONSTRUCT query the form holds
 * @param [load.limit] the form's Limit (maxNodes)
 * @param [load.expand] the form's "Expand on double-click" (depth, direction, limit), or none
 * @param [load.name] the source's name
 */
export async function loadSparql(p, { endpoint, query, limit, expand, name = "SPARQL sparql.example" }) {
    await p.session(
        async (s, a) => {
            await s.data.import(
                { source: "sparql", config: { query: a.query }, name: a.name },
                {
                    mode: "replace",
                    endpoint: a.endpoint,
                    ...(a.limit === undefined ? {} : { limits: { maxNodes: a.limit, onLimit: "stop" } }),
                    ...(a.expand === undefined ? {} : { expand: { trigger: "double-click", ...a.expand } }),
                },
            );
        },
        { endpoint, query, limit, expand, name },
    );
}

/**
 * Start hearing graphty-node-hover on the workspace element: each event's node and tooltip words
 * are kept in the page as `globalThis.heardHovers`, which a check reads with g.session.
 * @param p the prepared state's helpers
 */
export async function listenForHovers(p) {
    await p.element((element) => {
        globalThis.heardHovers = [];
        element.addEventListener("graphty-node-hover", (e) => {
            globalThis.heardHovers.push({ node: String(e.detail.nodeId), tooltip: e.detail.tooltip });
        });
    });
}

/**
 * Where a node is drawn on the page, in CSS pixels from the page's corner: where a walk moves the
 * real pointer to reach it (a walk cannot read the element, so the prepare reads this last). It
 * waits for a stable frame first and refuses a node that is not drawn on screen.
 * @param p the prepared state's helpers
 * @param id the node
 * @returns the point: its x and y
 */
export async function screenPoint(p, id) {
    // a node's place is only final once the drawing stops moving (the camera framing what a
    // filter kept, the layout settling): read it on a stable frame, as a person points only then
    await p.u.still();
    const at = await p.element((element, node) => {
        const box = element.getBoundingClientRect();
        const spot = element.nodeScreenPosition(node);
        return spot && { x: box.left + spot.x, y: box.top + spot.y, visible: spot.visible };
    }, id);
    if (!at?.visible) throw new Error(`node ${id} is not drawn on screen: ${JSON.stringify(at)}`);
    return { x: at.x, y: at.y };
}

/**
 * For a check: the distinct looks one channel takes per value of one column, read through
 * session.styles.explain: { "<value>": ["<look as JSON>", ...] }. "Each value has its own color"
 * is one look per value, every value's look different.
 * @param g the readers
 * @param spec what to read
 * @param spec.kind "node" or "edge"
 * @param spec.column the column whose values group the elements
 * @param spec.channel the channel ("node.color", "edge.style", ...)
 * @param [spec.scope] "graph" to read every element, filtered out or not; absent, the elements
 *     session.data.nodes() / edges() return by default (the working graph while the app keeps it on)
 * @param [spec.except] ids left out (the ones another layer paints over, such as a path's)
 * @returns the looks per value
 */
export function looksBy(g, spec) {
    return g.session((s, a) => {
        const out = {};
        const which = a.scope === undefined ? undefined : { scope: a.scope };
        for (const item of a.kind === "node" ? s.data.nodes(which) : s.data.edges(which)) {
            if (a.except?.includes(String(item.id))) continue;
            const value = String(item[a.column]);
            const look = JSON.stringify(s.styles.explain({ [a.kind]: item.id }).merged[a.channel]);
            out[value] = [...new Set([...(out[value] ?? []), look])];
        }
        return out;
    }, spec);
}

/**
 * Assert that each value of a column has one look on a channel, and every value its own.
 * @param g the readers
 * @param spec as looksBy's
 * @param [count] how many values there are
 */
export async function oneLookPerValue(g, spec, count) {
    const looks = await looksBy(g, spec);
    for (const [value, seen] of Object.entries(looks))
        assert.equal(seen.length, 1, `every ${value} looks alike: ${seen}`);
    const firsts = Object.values(looks).map((seen) => seen[0]);
    assert.equal(new Set(firsts).size, firsts.length, `each value looks different: ${JSON.stringify(looks)}`);
    if (count !== undefined) assert.equal(firsts.length, count, `${count} values: ${Object.keys(looks)}`);
}

/**
 * For a check: one labeled row of the Inspector's Summary of the selection, as it reads without
 * its label ("715 of 975 have a value").
 * @param g the readers
 * @param name the row's label (a column's plain name, "Nodes", ...)
 * @returns its text
 */
export async function summaryRow(g, name) {
    const text = await g.page
        .getByRole("complementary", { name: "Inspector" })
        .getByRole("group", { name: "Summary", exact: true })
        .getByRole("group", { name, exact: true })
        .innerText();
    return text.replace(name, "").replaceAll(/\s+/g, " ").trim();
}

/**
 * For a check: the selection's statistics for one column, and how many nodes are selected.
 * @param g the readers
 * @param name the column's plain name
 * @returns the column's statistics (stat) and the selected node count (nodes)
 */
export function selectionStat(g, name) {
    return g.session(async (s, column) => {
        const st = await s.selection.statistics();
        return { stat: structuredClone(st.attributes.find((a) => a.plainName === column)), nodes: st.nodes };
    }, name);
}

/**
 * A filter rule for the nodes within some hops of a reference along a direction: graphty-element's
 * hops leaf is a step, valid only inside a union, so it is wrapped in one group that starts empty
 * and adds the hops (the shape the app's Relative to steps write).
 * @param of the reference (a scope: { nodes: [...] }, "selection", ...)
 * @param direction "out", "in" or "all"
 * @param max the most hops
 * @returns the rule
 */
export function hopsRule(of, direction, max) {
    return {
        kind: "union",
        side: "nodes",
        within: "graph",
        branches: [{ start: "none", steps: [{ op: "add", rule: { kind: "hops", of, direction, max } }] }],
    };
}
