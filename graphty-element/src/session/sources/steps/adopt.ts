/**
 * @file The loads a project saved without the `source-steps` experiment lists, as sources and steps
 * (issue #11459): opened with the experiment on, its graph is records no step builds, so a draft
 * opened over it adopts each listed load as its own source and step under its saved key and name,
 * in one shared node space, and a joined table as its join's steps, so a staged file can be matched
 * and joined onto the graph.
 */

import type { EdgeId, NodeId } from "../../../catalog/types";
import type { GraphRecord } from "../../project/state";
import type { LoadedSource } from "../../types";
import type { Provenance } from "../provenance";
import { ownSpace } from "./build";
import { compileJoin } from "./compile";
import { RECORD_PATHS } from "./paths";
import {
    addSource,
    buildOf,
    type Copies,
    diffGraph,
    openedAsBuilt,
    projectBuild,
    type SourceSteps,
    type StepsSource,
} from "./project";
import type { Row } from "./types";

/** What adopting reads: the steps, the listed loads and what each supplied, and the graph. */
export interface AdoptInput {
    readonly value: SourceSteps;
    readonly copies: Copies;
    /** The loads `data.sources()` lists, as stored. */
    readonly listed: readonly LoadedSource[];
    readonly provenance: Provenance;
    readonly nodes: ReadonlyMap<NodeId, GraphRecord>;
    readonly edges: ReadonlyMap<EdgeId, GraphRecord>;
    /** Where a node record holds its id, and an edge record its ends. */
    readonly known: { readonly nodeIdPath: string; readonly source: string; readonly target: string };
}

/** The steps with the listed loads adopted. */
export interface Adopted {
    readonly value: SourceSteps;
    readonly copies: Copies;
    /** The keys of the loads made into sources. */
    readonly sources: ReadonlySet<string>;
}

/** The keys a record's columns are copied without: what the build writes itself, and the loads. */
const NOT_COPIED: ReadonlySet<string> = new Set([...RECORD_PATHS, "_source.loads"]);

/**
 * The copy id an adopted load's rows are held under: the same each time a draft adopts it, so a
 * draft autosave kept names the copies the draft that restores it adopts again.
 * @param key - The load's key.
 * @returns The copy id.
 */
const adoptedCopy = (key: string): string => `adopted-${key}`;

/**
 * A record as a row of its columns, without those named.
 * @param record - The record.
 * @param without - The columns left out.
 * @returns The row.
 */
function rowOf(record: GraphRecord, without: ReadonlySet<string>): Row {
    return Object.fromEntries(Object.entries(record).filter(([k]) => !NOT_COPIED.has(k) && !without.has(k))) as Row;
}

/**
 * What `data.sources()` lists of a load that its source keeps, so a commit that lists the source
 * from the steps loses none of it: its name, type and options, the token it is read again by (a
 * network load's resume and refresh), its size and when it was read.
 * @param load - The load as listed.
 * @returns The source's members.
 */
function listedFacts(load: LoadedSource): Pick<StepsSource, "label" | "type" | "config" | "input" | "read"> {
    const { input } = load as LoadedSource & { readonly input?: string };
    const read = {
        ...(load.size === undefined ? {} : { size: load.size }),
        ...(load.loadedAt === undefined ? {} : { at: load.loadedAt }),
    };
    return {
        label: load.name ?? null,
        ...(load.type === undefined ? {} : { type: load.type }),
        ...(load.config === undefined ? {} : { config: load.config }),
        ...(input === undefined ? {} : { input }),
        ...(Object.keys(read).length === 0 ? {} : { read }),
    };
}

/**
 * One plain load as a source: the node rows and edge rows it supplied, keyed into the shared space.
 * @param load - The load as listed.
 * @param key - Its key.
 * @param input - What adopting reads.
 * @param space - The shared node space.
 * @param joined - The columns a joined table brought, which its own step writes.
 * @returns The source and its copy's tables, or null when it supplied no rows.
 */
function loadSource(
    load: LoadedSource,
    key: string,
    input: AdoptInput,
    space: string,
    joined: ReadonlySet<string>,
): { source: StepsSource; tables: { nodes?: Row[]; edges?: Row[] } } | null {
    const supplied = input.provenance[key] as Provenance[string] | undefined;
    if (supplied === undefined) {
        return null;
    }
    // A node its edges only named, or one the graph held before it ran, is no row of its own.
    const notRows = new Set<NodeId>([...(supplied.named ?? []), ...(supplied.held ?? [])]);
    const nodes = supplied.nodes
        .filter((id) => !notRows.has(id))
        .flatMap((id) => {
            const record = input.nodes.get(id);
            return record === undefined ? [] : [rowOf(record, joined)];
        });
    const edges = supplied.edges.flatMap((id) => {
        const record = input.edges.get(id);
        return record === undefined ? [] : [rowOf(record, new Set(["id"]))];
    });
    if (nodes.length + edges.length === 0) {
        return null;
    }
    const { nodeIdPath, source, target } = input.known;
    const copy = adoptedCopy(key);
    return {
        tables: { ...(nodes.length > 0 ? { nodes } : {}), ...(edges.length > 0 ? { edges } : {}) },
        source: {
            id: key,
            origin: { copy },
            kind: load.kind === "join" ? "file" : load.kind,
            tables: load.tables,
            spacePicked: true,
            ...listedFacts(load),
            ...(load.tableRows === undefined ? {} : { tableRows: load.tableRows }),
            mapping: {
                ...(nodes.length > 0 ? { nodes: { key: nodeIdPath, space } } : {}),
                ...(edges.length > 0 ? { edges: { source, target, sourceSpace: space, targetSpace: space } } : {}),
            },
        },
    };
}

/**
 * The steps with each load the graph lists outside them adopted (issue #11459): a plain load as a
 * source holding the rows it supplied plus `join.add`, every one in the first load's space so their
 * ends meet; a joined table as its join's steps onto that space. Records no load supplied stay
 * outside every step. Null when no listed load is outside the steps, or when the adopted steps
 * would not build the graph as it is (a load's rows changed since, a join the steps do not express):
 * the draft then opens over the steps alone.
 * @param input - What adopting reads.
 * @returns The adopted steps, or null.
 */
export function adoptListed(input: AdoptInput): Adopted | null {
    const { value } = input;
    const outside = input.listed
        .map((load, at) => ({ load, key: load.key ?? `s${String(at + 1)}` }))
        .filter(({ key }) => value.sources[key] === undefined);
    if (outside.length === 0) {
        return null;
    }
    const joined = new Set(outside.flatMap(({ load }) => load.join?.columns ?? []));
    const space = ownSpace(outside.find(({ load }) => load.join === undefined)?.key ?? outside[0].key);
    let adopted: SourceSteps = { ...value, sources: {}, steps: [], types: [] };
    // A new object per copy added: a build reads each copies object once, and keeps what it read.
    let { copies } = input;
    const sources = new Set<string>();
    try {
        for (const { load, key } of outside) {
            const { join } = load;
            if (join === undefined) {
                const made = loadSource(load, key, input, space, joined);
                if (made !== null) {
                    copies = { ...copies, [made.source.origin.copy]: made.tables };
                    adopted = addSource(adopted, made.source, copies, "merge");
                    sources.add(key);
                }
                continue;
            }
            const copy = adoptedCopy(key);
            const rows = join.table.rows as readonly Row[];
            copies = { ...copies, [copy]: join.shape === "edges" ? { edges: rows } : { nodes: rows } };
            adopted = compileJoin(adopted, copies, {
                id: key,
                copy,
                rows,
                choices: join.choices,
                shape: join.shape,
                record: join,
            });
            const src = adopted.sources[key];
            adopted = {
                ...adopted,
                sources: { ...adopted.sources, [key]: { ...src, ...listedFacts(load), label: load.name ?? src.label } },
            };
            sources.add(key);
        }
    } catch {
        // A join the steps do not express yet (E_UNSUPPORTED): the loads stay outside every step.
        return null;
    }
    if (sources.size === 0) {
        return null;
    }
    const next: SourceSteps = {
        ...value,
        sources: { ...adopted.sources, ...value.sources },
        steps: [...adopted.steps, ...value.steps],
        types: [...adopted.types, ...value.types],
    };
    return buildsTheGraph(next, copies, input) ? { value: next, copies, sources } : null;
}

/**
 * Whether steps build the graph as it is: every element they build is one the graph holds, with
 * the same values but the paths the build writes itself.
 * @param value - The steps.
 * @param copies - Their rows as read.
 * @param input - What adopting reads.
 * @returns True when they do.
 */
function buildsTheGraph(value: SourceSteps, copies: Copies, input: AdoptInput): boolean {
    const after = projectBuild(buildOf(value, copies), value, input.known.nodeIdPath);
    const { before, edgeIds } = openedAsBuilt(after, input.nodes, input.edges);
    const diff = diffGraph(before, after, edgeIds);
    const onlyPaths = <K>(
        updates: readonly { readonly id: K; readonly values: GraphRecord }[],
        held: ReadonlyMap<K, GraphRecord>,
    ): boolean =>
        updates.every(({ id, values }) => {
            const was = held.get(id) ?? {};
            const keys = new Set([...Object.keys(was), ...Object.keys(values)].filter((k) => !NOT_COPIED.has(k)));
            return [...keys].every((k) => JSON.stringify(was[k]) === JSON.stringify(values[k]));
        });
    return (
        diff.removeNodes.length + diff.removeEdges.length + diff.addNodes.length + diff.addEdges.length === 0 &&
        onlyPaths(diff.updateNodes, input.nodes) &&
        onlyPaths(diff.updateEdges, input.edges)
    );
}
