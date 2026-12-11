/**
 * @file What the source load and expand code is handed by `session.data`: the ledger, the data
 * surface, and the session's dispatcher and events. Internal.
 */

import type { DuplicatePolicy } from "@graphty/graph-format";

import type { EdgeId, NodeId, SourceKey } from "../../catalog/types";
import type { HeldRows } from "../commands/data";
import type { DataImportSourceCommand } from "../commands/source-load";
import type { DefaultableLimits } from "../limits";
import type { SessionCommand } from "../planning";
import type { ReplacePlan } from "../replace";
import type { SessionEventMap, SourceLoaded } from "../types";
import type { SourceLedger } from "./ledger";
import type { ExpandOptions, SourceLoadRecord, SourceRefreshReport } from "./types";

/** One edge as the expand code reads it. */
export interface HostEdge {
    readonly id: EdgeId;
    readonly source: NodeId;
    readonly target: NodeId;
    readonly record: Readonly<Record<string, unknown>>;
}

/** Where a node is drawn, and whether a reader pinned it. */
interface HostPlacement {
    /** Scene units; null while no layout has placed it. */
    readonly at: { readonly x: number; readonly y: number; readonly z: number } | null;
    readonly pinned: boolean;
}

/** What a load stamps on its journal entries: `trigger: "load"` and the caller's key. */
export interface LoadStamp {
    readonly trigger: "load";
    readonly callerKey?: string;
}

/** The session pieces a source load or expansion works through. */
export interface SourceHost {
    /** The load records. */
    readonly ledger: SourceLedger;
    /** The keys of the records an opened project holds that have not run since it opened. */
    readonly pending: Set<string>;
    /** The data surface, which a credential store is attached to (see `credentialLookup`). */
    readonly owner: object;
    /** What expansions keep beside the graph: the ones running, and the rows each wrote. */
    readonly expansions: ExpansionState;
    /**
     * The ceilings a load is refused above, when the session's differ from the defaults.
     * @returns the ceilings, or undefined while the defaults stand
     */
    ceilings?(): Readonly<Pick<DefaultableLimits, "renderCeiling" | "edgesDrawn">> | undefined;
    /**
     * The load records the graph still holds rows of: `data.loads()`.
     * @returns the records, in load order
     */
    loads(): readonly SourceLoadRecord[];
    /**
     * The `data.sources()` entry that lists a load's rows.
     * @param load - the load's key
     * @returns the entry's key, or undefined when the graph lists none for it
     */
    sourceKeyOf(load: string): SourceKey | undefined;
    /**
     * The loads that would make each node on a fresh read of them, by `data.sources()` key: an
     * edge table read with unmatched ends left out makes none of the nodes it only named.
     * @returns the loads by node id, oldest first
     */
    nodeMakers(): ReadonlyMap<NodeId, readonly SourceKey[]>;
    /**
     * The credential slot an opened project's load filled, as its file named it.
     * @param load - the load's key
     * @returns the slot, or undefined when the file named none
     */
    credentialSlotOf(load: string): string | undefined;
    /**
     * Dispatch a command through the session's dispatcher, as one undoable step.
     * @param command - the command
     * @param stamp - for a load: what its journal entry carries
     * @returns what it settles with
     */
    dispatch(command: SessionCommand, stamp?: LoadStamp): Promise<unknown>;
    /**
     * Waits for every load asked for before this one to dispatch, for a load that holds a
     * place in line (`session.data.import`, `loadExample`); unset, or undefined, when none is ahead.
     * @returns the wait
     */
    waitTurn?(): Promise<void> | undefined;
    /**
     * Publish a session event.
     * @param event - its name
     * @param detail - what it carries
     */
    emit<K extends keyof SessionEventMap>(event: K, detail: SessionEventMap[K]): void;
    /**
     * The keys `data.sources()` stores now, read before a load door dispatches.
     * @returns the keys
     */
    sourceKeys?(): ReadonlySet<SourceKey>;
    /**
     * Publish `source:loaded` for each source a load door's load added, once it committed. Only a
     * load door calls it, never `runPendingSourceLoad`, a refresh or a next page.
     * @param before - the keys {@link SourceHost.sourceKeys} read before the dispatch
     * @param mode - whether the load replaced the graph or merged into it
     * @param facts - what the door knows beside the source list
     */
    loaded?(
        before: ReadonlySet<SourceKey>,
        mode: "replace" | "merge",
        facts: Pick<SourceLoaded, "sourceId" | "sample" | "callerKey">,
    ): void;
    /**
     * A node's record, its id as the graph holds it.
     * @param id - the id, an integer id either way
     * @returns the record, or undefined
     */
    node(id: NodeId): (Readonly<Record<string, unknown>> & { readonly id: NodeId }) | undefined;
    /**
     * Every node id the graph holds.
     * @returns the ids
     */
    nodeIds(): readonly NodeId[];
    /**
     * Every edge the graph holds.
     * @returns the edges
     */
    edges(): readonly HostEdge[];
    /**
     * A node's neighbors, either direction.
     * @param id - the node
     * @returns their ids
     */
    neighborIds(id: NodeId): ReadonlySet<NodeId>;
    /**
     * Where a node is drawn.
     * @param id - the node
     * @returns its placement
     */
    placement(id: NodeId): HostPlacement;
    /**
     * Whether the graph's edges are directed.
     * @returns true when they are
     */
    directed(): boolean;
    /**
     * The attribute a node's name is read from: `data.knownFields.nodeLabelPath`.
     * @returns the path, or null for none
     */
    labelPath(): string | null;
    /**
     * The rule a replacing load folds a repeated edge pair by: `data.knownFields.repeatedEdges`.
     * @returns the rule
     */
    repeatedEdges(): DuplicatePolicy;
    /**
     * Record units to scene units: `data.knownFields.positionScale`.
     * @returns the scale
     */
    positionScale(): number;
    /**
     * Under the source-steps experiment: swap a network load's rows in as its source's new copy,
     * in place of the difference a refresh applies otherwise. Absent with the experiment off; settles
     * with `undefined`, changing nothing, when no step reads the load. The import carries the rows
     * read, so a table the first read had no rows of is mapped as a load of these rows maps it.
     */
    readonly refreshSteps?: (
        load: string,
        command: DataImportSourceCommand,
    ) => Promise<SourceRefreshReport | undefined>;
    /**
     * The steps a refresh takes so the columns the load read and its newer copy lacks come off the
     * rows it keeps, and the load's record of its columns becomes the newer copy's (issue #11978),
     * as a replace takes them off; none for a load that kept no record of its columns.
     * @param load - the load's key, from `loads()`
     * @param nodes - the load's nodes now
     * @param edges - the load's edges now
     * @param held - the newer copy's rows
     * @param plan - the refresh's plan, for the rows it removes
     * @returns the steps, to run before the refresh's own updates
     */
    droppedColumns(
        load: string,
        nodes: LoadRows<NodeId>,
        edges: LoadRows<EdgeId>,
        held: HeldRows,
        plan: Pick<ReplacePlan, "removeNodes" | "removeEdges">,
    ): readonly SessionCommand[];
}

/** A load's nodes or edges as the graph holds them now, each with its record. */
export type LoadRows<I extends NodeId | EdgeId> = readonly {
    readonly id: I;
    readonly data: Readonly<Record<string, unknown>>;
}[];

/** An expansion running for some seeds, and the options it was asked with. */
export interface RunningExpansion {
    /** Settles with what it added. */
    readonly run: Promise<{ readonly nodes: number; readonly edges: number; readonly partial: boolean }>;
    /** What its caller asked. */
    readonly options: ExpandOptions;
}

/** What one session's expansions keep beside the graph. */
export class ExpansionState {
    /**
     * The expansion running for each seed, by `String(id)`, and the options it was asked with: a
     * second click asking the same joins it.
     */
    readonly running = new Map<string, RunningExpansion>();
    /** Each expansion's rows as it wrote them, by key then `String(node id)`: what tells an edit. */
    readonly written = new Map<string, Map<string, string>>();
}
