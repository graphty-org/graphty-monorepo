/**
 * @file `query`: read the graph's data, paged. "How many", "which" and "what values" are the
 * first questions of most workflows, and a large graph's answer must come back in pages.
 */

import { z } from "zod";

import type { RecordPageOptions, TransactionScope } from "../../../session/types";
import { effectTarget, foundEffects, wholeGraphRead } from "../effects";
import {
    attributeNames,
    guardSelector,
    idsOf,
    MAX_STRING,
    requireTarget,
    resolveNode,
    scopeOf,
    settleTarget,
    targetFields,
    text,
} from "../fields";
import { inputKind } from "../inputs";
import { compactRecord, limitOf, offsetOf, pageOf, toJson } from "../shape";
import { type ActionSpec, type JsonObject, type ToolDefinition, ToolRefusal } from "../types";
import { coded, ok } from "./common";

const fields = z.array(z.string().max(200)).max(12).optional().describe("Fields to return.");
const limit = z.number().int().min(0).max(50).optional().describe("Default 20.");
const cursor = z.string().max(200).optional().describe("From the previous page.");
const sort = inputKind(z.string().max(200), "column", "Sort by").optional().describe("Attribute; -name descends.");

/**
 * A page of node or edge records.
 * @param kind - Nodes or edges.
 * @returns The action.
 */
function recordsAction(kind: "node" | "edge"): ActionSpec {
    const page = kind === "node" ? "nodePage" : "edgePage";
    return {
        name: kind === "node" ? "nodes" : "edges",
        summary: "a target's, or all",
        fields: {
            ...targetFields,
            fields,
            sort,
            limit,
            cursor,
            ...(kind === "edge"
                ? { node: z.string().max(MAX_STRING).optional().describe("Only edges at this node.") }
                : {}),
        },
        effect: "read",
        reaches: [{ door: `SessionDataApi.${page}` }, ...(kind === "edge" ? [{ door: "SessionDataApi.edge" }] : [])],
        run: (context, args) => {
            const { tx } = context;
            const { target, notes } = settleTarget(tx, args, kind, false);
            const { revision } = tx.data.nodePage({ limit: 0 });
            const offset = offsetOf(args.cursor as string | undefined, revision);
            const size = limitOf(args.limit);
            const sortKey = args.sort as string | undefined;
            const options: RecordPageOptions & { touching?: string } = {
                offset,
                limit: size,
                ...(target?.kind === "where" ? { where: target.where } : {}),
                ...(target?.kind === "ids" && kind === "node" ? { scope: scopeOf(target) } : {}),
                ...(sortKey === undefined
                    ? {}
                    : {
                          sort: {
                              key: sortKey.replace(/^-/, "").replace(/^data\./, ""),
                              descending: sortKey.startsWith("-"),
                          },
                      }),
                ...(args.node === undefined ? {} : { touching: resolveNode(tx, text(args.node)) }),
            };
            if (target?.kind === "ids" && kind === "edge") {
                const records = target.ids.flatMap((id) => {
                    const edge = tx.data.edge(String(id));
                    return edge === undefined ? [] : [compactRecord(edge, args.fields as string[] | undefined)];
                });
                return Promise.resolve({
                    ...ok(records, notes),
                    effects: () => foundEffects("query", { edges: records.length }, effectTarget(target)),
                });
            }

            const result = guardSelector(target, () =>
                kind === "node" ? tx.data.nodePage(options) : tx.data.edgePage(options),
            );
            const records = result.records.map((record) => compactRecord(record, args.fields as string[] | undefined));
            return Promise.resolve({
                ...ok(records, notes),
                page: pageOf(result.total, offset, records.length, revision),
                // A read of everything points at nothing in particular.
                ...(target === undefined || target.kind === "all"
                    ? {}
                    : {
                          effects: () => foundEffects("query", { [`${kind}s`]: result.total }, effectTarget(target)),
                      }),
            });
        },
    };
}

/** How many fields an empty search names, and how many values of each. */
const EMPTY_FIELDS = 15;
const EMPTY_SAMPLES = 3;

/**
 * The node fields a search could have matched, each with a few of its values: a search for a word
 * the data does not hold ("school" on data with no such column or value) answers with what it
 * does hold, so the model names the nodes by a field or by id instead of reporting nothing.
 * @param tx - The session.
 * @returns The fields, as facts.
 */
function searchableFields(tx: TransactionScope): JsonObject[] {
    return tx.data
        .attributes()
        .filter((attribute) => attribute.kind === "node")
        .slice(0, EMPTY_FIELDS)
        .map((attribute) => ({
            path: attribute.path,
            samples: toJson(attribute.sampleValues.slice(0, EMPTY_SAMPLES)),
        }));
}

/** The `query` tool. */
export const queryTool: ToolDefinition = {
    name: "query",
    plainName: "Query data",
    core: true,
    description: "Reads the graph's data, paged. For capabilities use catalog.",
    example: { action: "nodes", where: "data.type == 'server'" },
    actions: [
        {
            name: "overview",
            summary: "counts, layout, selection, runs",
            fields: {},
            effect: "read",
            reaches: [
                { door: "GraphSession.status" },
                { door: "GraphSession.seededNodeCount" },
                { door: "SessionLayout.id" },
                { door: "SessionLayout.engine" },
                { door: "SessionLayout.dimension" },
                { door: "SessionLayout.options" },
                { door: "SelectionApi.size" },
                { door: "VisibilityApi.summary" },
                { door: "VisibilityApi.filter" },
                { door: "VisibilityApi.window" },
                { door: "RunsApi.list" },
                { door: "SessionDataApi.source" },
            ],
            run: ({ tx }) => {
                const { status } = tx;
                const { summary } = tx.visibility;
                return Promise.resolve({
                    ...ok({
                        nodes: status.counts.nodes,
                        edges: status.counts.edges,
                        visibleNodes: summary.visibleNodes,
                        visibleEdges: summary.visibleEdges,
                        // Nodes the data placed itself, which a layout would move.
                        seededNodes: tx.seededNodeCount,
                        directed: status.directed,
                        layout: tx.layout.id,
                        engine: tx.layout.engine,
                        layoutOptions: toJson(tx.layout.options),
                        dimension: tx.layout.dimension,
                        selected: tx.selection.size,
                        filtered: tx.visibility.filter !== null || tx.visibility.window !== null,
                        source: toJson(tx.data.source()?.name ?? null),
                        runs: tx.runs
                            .list()
                            .map((run) => ({ run: run.id, algorithm: run.algorithm, status: run.status })),
                    }),
                    effects: () => wholeGraphRead(status.counts.nodes, status.counts.edges),
                });
            },
        },
        recordsAction("node"),
        recordsAction("edge"),
        {
            name: "node",
            summary: "by id or label",
            fields: { ids: targetFields.ids, fields },
            effect: "read",
            reaches: [{ door: "SessionDataApi.node" }, { door: "SessionDataApi.name" }],
            run: ({ tx }, args) => {
                const ids = (args.ids as string[] | undefined) ?? [];
                if (ids.length === 0) {
                    throw new ToolRefusal("AI_ARG_INVALID", { path: "ids", expected: "a node id or label" });
                }

                const records = ids.slice(0, 10).map((name) => {
                    const id = resolveNode(tx, name);
                    const record = tx.data.node(id) ?? {};
                    return {
                        ...compactRecord(record, args.fields as string[] | undefined),
                        name: tx.data.name(id) ?? id,
                        neighbors: tx.data.neighbors(id, { limit: 0 }).total,
                    };
                });
                return Promise.resolve(ok(records));
            },
        },
        {
            name: "neighbors",
            summary: "of one node, hops 1-3",
            fields: {
                ids: targetFields.ids,
                hops: z.number().int().min(1).max(3).optional().describe("How many steps, 1 to 3."),
                limit,
                cursor,
            },
            effect: "read",
            reaches: [{ door: "SessionDataApi.neighbors" }],
            run: ({ tx }, args) => {
                const ids = (args.ids as string[] | undefined) ?? [];
                if (ids.length !== 1) {
                    throw new ToolRefusal("AI_ARG_INVALID", { path: "ids", expected: "exactly one node" });
                }

                const id = resolveNode(tx, ids[0]);
                const hops = (args.hops as number | undefined) ?? 1;
                const { revision } = tx.data.nodePage({ limit: 0 });
                const offset = offsetOf(args.cursor as string | undefined, revision);
                const size = limitOf(args.limit);
                if (hops === 1) {
                    const page = tx.data.neighbors(id, { offset, limit: size });
                    const records = page.records.map((neighbor) => ({
                        id: String(neighbor.node.id),
                        name: neighbor.name,
                        weight: neighbor.weight,
                        edges: neighbor.edgeCount,
                    }));
                    return Promise.resolve({
                        ...ok(records),
                        page: pageOf(page.total, offset, records.length, revision),
                    });
                }

                // Walk out ring by ring, each node once, up to the item bound.
                const seen = new Set([id]);
                let ring = [id];
                const found: { id: string; hops: number }[] = [];
                for (let step = 1; step <= hops && found.length < 500; step++) {
                    const next: string[] = [];
                    for (const at of ring) {
                        for (const neighbor of tx.data.neighbors(at, { limit: Infinity }).records) {
                            const other = String(neighbor.node.id);
                            if (!seen.has(other)) {
                                seen.add(other);
                                next.push(other);
                                found.push({ id: other, hops: step });
                            }
                        }
                    }

                    ring = next;
                }

                const window = found
                    .slice(offset, offset + size)
                    .map((row) => ({ ...row, name: tx.data.name(row.id) ?? row.id }));
                return Promise.resolve({ ...ok(window), page: pageOf(found.length, offset, window.length, revision) });
            },
        },
        {
            name: "find",
            summary: "text search",
            fields: { text: z.string().max(MAX_STRING).describe("Text to search for."), limit, cursor },
            effect: "read",
            reaches: [{ door: "GraphSession.find" }],
            run: ({ tx }, args) => {
                if (typeof args.text !== "string" || args.text === "") {
                    throw new ToolRefusal("AI_ARG_INVALID", { path: "text", expected: "text to find" });
                }

                const { revision } = tx.data.nodePage({ limit: 0 });
                const offset = offsetOf(args.cursor as string | undefined, revision);
                const result = tx.find(args.text, { limit: limitOf(args.limit), offset });
                const records = result.records.map((hit) => toJson(hit));
                const { text: searched } = args;
                return Promise.resolve({
                    ...ok(records, result.total === 0 ? { fields: searchableFields(tx) } : {}),
                    page: pageOf(result.total, offset, records.length, revision),
                    effects: () => foundEffects("query", { nodes: result.total }, { text: searched }),
                });
            },
        },
        {
            name: "attributes",
            summary: "names, types, ranges",
            fields: {},
            effect: "read",
            reaches: [
                { door: "SessionDataApi.attributes" },
                { door: "SessionDataApi.resultColumns" },
                { door: "GraphSession.status" },
            ],
            run: ({ tx }) => {
                const { counts } = tx.status;
                return Promise.resolve(
                    ok(
                        tx.data.attributes().map((attribute) => {
                            const out: JsonObject = {
                                path: attribute.path,
                                kind: attribute.kind,
                                type: attribute.type,
                            };
                            // How many elements carry no value. Without it a model asked "which attributes
                            // are missing values?" guessed from samples and ranges, and said none (#9000).
                            const total = attribute.kind === "node" ? counts.nodes : counts.edges;
                            const missing = Math.round((1 - attribute.completeness) * total);
                            if (missing > 0) {
                                out.missing = missing;
                            }

                            if (attribute.uniqueCount !== undefined) {
                                out.distinct = attribute.uniqueCount;
                            }

                            if (attribute.min !== undefined) {
                                out.min = attribute.min;
                                out.max = attribute.max ?? null;
                            }

                            out.samples = toJson(attribute.sampleValues.slice(0, 3));
                            return out;
                        }),
                        // The runs a selector or a sort can read a value of, by the path to write.
                        {
                            runColumns: tx.data
                                .resultColumns("node")
                                .slice(0, 10)
                                .map((column) => ({ run: column.run, path: column.path })),
                        },
                    ),
                );
            },
        },
        {
            name: "histogram",
            summary: "of an attribute",
            fields: {
                column: inputKind(z.string().max(200), "column", "Column").describe(
                    "Attribute name, e.g. type or data.weight.",
                ),
            },
            effect: "read",
            reaches: [{ door: "SessionDataApi.histogram" }],
            run: ({ tx }, args) => {
                const name = text(args.column).replace(/^data\./, "");
                const kind = (["node", "edge"] as const).find((each) => attributeNames(tx, each).includes(name));
                if (kind === undefined) {
                    throw new ToolRefusal("AI_UNKNOWN_COLUMN", {
                        name,
                        on: "node",
                        didYouMean: [...attributeNames(tx, "node"), ...attributeNames(tx, "edge")].slice(0, 15),
                    });
                }

                return Promise.resolve(ok(tx.data.histogram({ kind, name }), { on: kind }));
            },
        },
        {
            name: "statistics",
            // The component count answers "is it connected?" as a read: a model that saw only the
            // word "components" ran the components algorithm, a step the reader must undo (#8736).
            summary: "density, degrees, component count",
            fields: {},
            effect: "read",
            reaches: [{ door: "SessionDataApi.statistics" }],
            run: ({ tx }) => {
                const stats = tx.data.statistics();
                return Promise.resolve({
                    ...ok({
                        nodes: stats.nodeCount,
                        edges: stats.edgeCount,
                        density: stats.density,
                        directedness: stats.directedness,
                        // The catalog entry (as catalog describe takes it) that changes directedness:
                        // "analyze it as undirected" is a setting, not an algorithm option, and a model
                        // that read only this result ran the algorithms on the directed graph (#8520).
                        directednessSetting: { kind: "setting", name: "data" },
                        weighted: stats.weighted,
                        selfLoops: stats.selfLoopCount,
                        repeatedEdges: stats.repeatedEdgeCount,
                        degreeRange: toJson(stats.degreeRange),
                        meanDegree: stats.meanDegree,
                        components: stats.components.count,
                        largestComponent: stats.components.largestSize,
                        isolated: stats.components.isolatedCount,
                        ...(stats.transitivity === undefined ? {} : { transitivity: stats.transitivity }),
                    }),
                    effects: () => wholeGraphRead(stats.nodeCount, stats.edgeCount),
                });
            },
        },
        {
            name: "distances",
            summary: "diameter, radius, average path length",
            fields: {},
            effect: "read",
            reaches: [{ door: "SessionDataApi.distances" }],
            run: ({ tx }) => {
                const d = tx.data.distances();
                // NaN (an empty graph, or one with no edges) has no JSON spelling: send null.
                const figure = (value: number): number | null => (Number.isNaN(value) ? null : value);
                return Promise.resolve(
                    ok({
                        diameter: figure(d.diameter),
                        radius: figure(d.radius),
                        averagePathLength: figure(d.averagePathLength),
                        exact: d.exact,
                        sourcesSearched: d.sourcesSearched,
                    }),
                );
            },
        },
        {
            name: "count",
            summary: "",
            fields: targetFields,
            effect: "read",
            reaches: [{ door: "ScopeApi.count" }],
            run: async ({ tx }, args) => {
                const { target, notes } = requireTarget(tx, args, "node");

                const nodes = idsOf(tx, target, "node", 0).total;
                const edges = target.kind === "ids" ? 0 : idsOf(tx, target, "edge", 0).total;
                // The edges among those nodes: the subgraph a run or a layout scoped to them reads.
                const among = await coded(() => tx.scope.count(scopeOf(target)));
                return {
                    ...ok({ nodes, edges, edgesAmong: among.edges, exact: among.exact }, notes),
                    effects: () => foundEffects("query", { nodes, edges }, effectTarget(target)),
                };
            },
        },
    ],
};
