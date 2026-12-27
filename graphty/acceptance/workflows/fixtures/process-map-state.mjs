/**
 * Prepared-state calls and readers the process-map, legal-review and psychological-network
 * workflow tests (flows W332 to W372) share. Each prepared call is the element-api equivalent of a
 * shared step in design/user-research/app-coverage/acceptance/common.json, made through `p.session`
 * or `p.element`, so it runs only in a test's prepare; the readers run in checks through `g`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { fixturePath } from "../prepare-data.mjs";

/**
 * A data file's name and text, to hand to the page.
 * @param name the file, as the runner finds it (fixtures/ first, then the design studio's files)
 * @returns its name and text
 */
export const fileArg = (name) => ({ name, text: readFileSync(fixturePath(name), "utf8") });

/**
 * load-tables-with-column-roles: after the base open, one load of a node table and an edge table
 * (or one table) with the roles set, replacing what the base open loaded, as the Data page's Load
 * does with both files chosen. X and Y name position columns: they are set as roles after the load
 * and the graph is drawn where they say (the Layout dialog's Keep positions).
 * @param p the prepared state's helpers
 * @param o the load
 * @param [o.nodes] the node table's file
 * @param [o.edges] the edge table's file
 * @param [o.node] TableMapping fields of the node table (key, label, time, ...)
 * @param [o.edge] TableMapping fields of the edge table (source, target, weight, kind, ...)
 * @param [o.directed] whether the graph is directed
 * @param [o.unmatched] "add" or "leave-out": edges whose end the node table does not hold
 * @param [o.positions] { x, y }: node columns to draw at
 * @returns the load's report counts
 */
export function loadWithRoles(p, { nodes, edges, node = {}, edge = {}, directed, unmatched, positions }) {
    return p.session(
        async (s, o) => {
            const file = (f) => new File([f.text], f.name, { type: "text/csv" });
            let config;
            let mapping;
            if (o.nodes && o.edges) {
                config = { nodeFile: file(o.nodes), edgeFile: file(o.edges) };
                mapping = {
                    tables: {
                        nodes: { rowsAre: "nodes", ...o.node },
                        edges: { rowsAre: "edges", ...o.edge },
                    },
                };
            } else {
                const only = o.nodes ?? o.edges;
                config = { file: file(only) };
                mapping = o.nodes ? { rowsAre: "nodes", ...o.node } : { rowsAre: "edges", ...o.edge };
            }
            await s.data.import(
                { config, name: (o.edges ?? o.nodes).name },
                {
                    mode: "replace",
                    mapping,
                    ...(o.directed === undefined ? {} : { directed: o.directed }),
                    ...(o.unmatched ? { unmatched: o.unmatched } : {}),
                },
            );
            if (o.directed !== undefined) await s.config.set({ data: { directed: o.directed } });
            if (o.positions) {
                await s.data.setRole({ kind: "node", name: o.positions.x }, "x");
                await s.data.setRole({ kind: "node", name: o.positions.y }, "y");
                await s.layout.set("fixed");
                await s.layout.settle();
            }
            return s.data.count();
        },
        {
            nodes: nodes && fileArg(nodes),
            edges: edges && fileArg(edges),
            node,
            edge,
            directed,
            unmatched,
            positions,
        },
    );
}

/**
 * The directly-follows graph fixtures/process-dfg.csv loaded with From, To and Weight (count),
 * directed: the base open "Open a file" of it, then the load with its roles.
 * @param p the prepared state's helpers
 */
export async function loadProcessMap(p) {
    await p.openFile("process-dfg.csv");
    await loadWithRoles(p, {
        edges: "process-dfg.csv",
        edge: { source: "from", target: "to", weight: "count" },
        directed: true,
    });
    assert.deepEqual(
        await p.session((s) => s.data.count()),
        { nodes: 12, edges: 22 },
        "the map is 12 activities, 22 edges",
    );
}

/**
 * apply-a-layout, the Tree layout's Layered engine: Graphviz dot with a rank direction, settled.
 * @param p the prepared state's helpers
 * @param rankdir "TB", "LR", ...
 * @returns once it is done
 */
export function layered(p, rankdir) {
    return p.session(async (s, r) => {
        await s.layout.set("graphviz-dot", { options: { rankdir: r } });
        await s.layout.settle();
    }, rankdir);
}

/**
 * add-a-style-layer-with-a-condition: a layer that paints what an expression matches.
 * @param p the prepared state's helpers
 * @param name the layer's name
 * @param target "node" or "edge"
 * @param where the expression (JMESPath over the record, as "data.method == 'llm'")
 * @param set the channels it paints
 * @returns once it is done
 */
export function conditionLayer(p, name, target, where, set) {
    return p.session(
        async (s, o) => {
            await s.styles.add({
                name: o.name,
                target: o.target,
                selector: { match: "expression", where: o.where },
                set: o.set,
            });
        },
        { name, target, where, set },
    );
}

/**
 * add-a-filter-card: a named card in Data place > Filters that starts with All and keeps (or takes
 * out) what each step's rule matches, as the card editor writes one.
 * @param p the prepared state's helpers
 * @param name the card's name
 * @param side "nodes" or "edges"
 * @param steps [{ op: "keep" | "except", rule }]
 * @param [on] false for a card made but switched off
 * @returns once it is done
 */
export function card(p, name, side, steps, on = true) {
    return p.session(
        async (s, o) => {
            const c = await s.visibility.addCondition({
                effect: "keep",
                name: o.name,
                rule: { kind: "union", side: o.side, within: "graph", branches: [{ start: "all", steps: o.steps }] },
            });
            if (!o.on) await s.visibility.updateCondition(c.id, { on: false });
        },
        { name, side, steps, on },
    );
}

/**
 * add-a-tooltip: the tooltip channel of the Everything layer of one kind written as a template of
 * one line per column ("team: {data.team}"), or per run result ({ run: "degree", as: "degree" }),
 * as the Style panel's Text + > Tooltip writes one (graphty/src/workspace/style/row.ts).
 * @param p the prepared state's helpers
 * @param kind "node" or "edge"
 * @param parts column names, or { run: algorithm key, as: the line's name }
 * @returns once it is done
 */
export function tooltip(p, kind, parts) {
    return p.session(
        async (s, o) => {
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === o.kind);
            const channel = `${o.kind}.tooltip`;
            const template = o.parts.map((part) => {
                if (typeof part === "string") return `${part}: {data.${part}}`;
                const run = [...s.runs.list()].reverse().find((r) => r.algorithm === part.run);
                return `${part.as}: {${s.results.path(run.id)}}`;
            });
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
            await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: { template } } });
        },
        { kind, parts },
    );
}

/**
 * Start hearing graphty-node-hover and graphty-edge-hover on the workspace element: each event's
 * node or edge and its tooltip are kept in the page as `globalThis.heardHovers`, which a check
 * reads with g.session.
 * @param p the prepared state's helpers
 */
export async function listenForHovers(p) {
    await p.element((element) => {
        globalThis.heardHovers = [];
        for (const kind of ["node", "edge"])
            element.addEventListener(`graphty-${kind}-hover`, (e) => {
                const id = kind === "node" ? e.detail.nodeId : e.detail.edgeId;
                globalThis.heardHovers.push({ kind, id: String(id), tooltip: e.detail.tooltip });
            });
    });
}

/**
 * Where a node is drawn on the page, in CSS pixels from the page's corner: where a walk moves the
 * real pointer to reach it, once the layout has settled (a walk cannot read the element, so the
 * prepare reads this last).
 * @param p the prepared state's helpers
 * @param id the node
 * @returns its x and y
 */
export function nodePoint(p, id) {
    return p.element(async (element, node) => {
        await element.session.layout.settle();
        const box = element.getBoundingClientRect();
        const at = element.nodeScreenPosition(node);
        return { x: box.left + at.x, y: box.top + at.y };
    }, id);
}

/**
 * The middle of an edge a pointer can reach: its two drawn ends apart, the element finding that
 * edge at the middle and nothing of the page over it (as graphty/acceptance/canvas-uat.mjs
 * pointableEdge finds one), among the edges `which` names.
 * @param p the prepared state's helpers
 * @param [which] edge ids to choose from; every edge when absent
 * @returns the edge's id and the point, or null
 */
export function edgePoint(p, which) {
    return p.element(async (el, ids) => {
        await el.session.layout.settle();
        const r = el.getBoundingClientRect();
        const allowed = ids ? new Set(ids.map(String)) : null;
        for (const e of el.session.data.edges({ scope: "visible" })) {
            if (allowed && !allowed.has(String(e.id))) continue;
            const [a, b] = [el.nodeScreenPosition(e.source), el.nodeScreenPosition(e.target)];
            if (!a?.visible || !b?.visible || Math.hypot(a.x - b.x, a.y - b.y) < a.radius + b.radius + 40) continue;
            const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
            const hit = el.elementAt(mid);
            const top = document.elementFromPoint(r.left + mid.x, r.top + mid.y);
            if (hit?.kind === "edge" && String(hit.id) === String(e.id) && (top === el || el.contains(top)))
                return { id: String(e.id), x: r.left + mid.x, y: r.top + mid.y };
        }
        return null;
    }, which ?? null);
}

/**
 * For checks: the looks one channel takes, by id ("#RRGGBB" for a color), on nodes or edges.
 * @param g the readers
 * @param kind "node" or "edge"
 * @param channel the channel
 * @param [scope] "graph" or "visible"
 * @returns id to the look
 */
export function looks(g, kind, channel, scope = "graph") {
    return g.session(
        (s, o) => {
            const out = {};
            for (const rec of o.kind === "node" ? s.data.nodes({ scope: o.scope }) : s.data.edges({ scope: o.scope })) {
                const v = s.styles.explain({ [o.kind]: rec.id }).merged[o.channel];
                out[rec.id] = v && typeof v === "object" && "hex" in v ? v.hex.toUpperCase() : (v ?? null);
            }
            return out;
        },
        { kind, channel, scope },
    );
}

/**
 * For checks: a drawn number never falls as a record's value rises, and does vary.
 * @param pairs [[value, drawn], ...]
 * @param what what is checked, for the message
 */
export function neverFalls(pairs, what) {
    const sorted = pairs.filter(([v, d]) => typeof v === "number" && typeof d === "number").sort((a, b) => a[0] - b[0]);
    assert.ok(sorted.length > 1, `${what}: nothing to compare`);
    for (let i = 1; i < sorted.length; i++)
        if (sorted[i][0] > sorted[i - 1][0])
            assert.ok(
                sorted[i][1] >= sorted[i - 1][1],
                `${what}: ${sorted[i][0]} is drawn ${sorted[i][1]}, under ${sorted[i - 1][1]}`,
            );
    assert.ok(sorted.at(-1)[1] > sorted[0][1], `${what} does not vary`);
}

/**
 * For checks: the ids shown now, sorted.
 * @param g the readers
 * @param [kind] "node" or "edge"
 * @returns the ids, as strings
 */
export function shown(g, kind = "node") {
    return g.session(
        (s, k) =>
            (k === "node" ? s.data.nodes({ scope: "visible" }) : s.data.edges({ scope: "visible" }))
                .map((r) => String(r.id))
                .sort(),
        kind,
    );
}

/**
 * For checks: how many nodes or edges a layer paints, as graphty-element counts them.
 * @param g the readers
 * @param name the layer's name
 * @param [scope] "graph" or "visible"
 * @returns the count
 */
export function layerCount(g, name, scope = "graph") {
    return g.session(
        (s, o) => {
            const layer = s.styles.list().find((l) => l.name === o.name);
            if (!layer) throw new Error(`no layer ${o.name}`);
            return s.styles.counts(layer.id, { scope: o.scope }).matched;
        },
        { name, scope },
    );
}

/**
 * For checks: the rows of a fixture CSV with no quoted cells, as objects of strings.
 * @param name the file
 * @returns the rows
 */
export function rowsOf(name) {
    const [head, ...lines] = readFileSync(fixturePath(name), "utf8").trim().split("\n");
    const keys = head.split(",");
    return lines.map((line) => Object.fromEntries(line.split(",").map((v, i) => [keys[i], v])));
}

/**
 * A plan step that waits for event-log import, with the reason the plan gives.
 * @param step the step's number
 * @param action the step
 * @param shared the pending shared step it needs ("import-an-event-log", "derive-a-process-map", ...)
 * @returns the pending entry
 */
export function waitsForEventLog(step, action, shared) {
    const because = shared ? "shared step " + shared + " is pending: " : "";
    return {
        step,
        action,
        reason: `${because}event-log import and process-map derivation are missing in both the app and graphty-element (capabilities event-log-import, process-map-derivation)`,
    };
}
