/**
 * @file The `view` section codec, version 1 (spec/README.md 4.7, 5 and 8.2): the session a file is
 * opened to -- camera, saved views, selection, pinned positions, every set, the visibility in force,
 * the layer order and the layers that name elements or a dataset, every run record in the order
 * made, and the layout record.
 *
 * Opening restores the session: sets, visibility, layers and runs come back under their saved
 * ids, and each run is rerun or restored from saved results. What the session holds no state for
 * (the live camera) and what does not bind (references to elements the data lacks, runs neither
 * rerun nor restored) is kept from the open and written back on the next save. A member the
 * session gives back unchanged is written exactly as it was read.
 */

import { withStateMode } from "../../../camera/mode";
import { isCameraViewName } from "../../../camera/names";
import type { CameraState } from "../../../camera/types";
import type { AlgorithmKey, LayerSpec, NodeId, RuleTree, ScopeInput } from "../../../catalog/types";
import { isGraphtyError } from "../../../errors/GraphtyError";
import { dispatcherOf, sessionRunsOf } from "../../dispatchers";
import { expandedGraph, type GroupValue, type SavedCollapse } from "../../groups";
import type { Run } from "../../runs/types";
import { floorLayerIds } from "../../styles/defaultLook";
import type { Layer } from "../../styles/Layer";
import type { StyleRow } from "../../styles/tree";
import type { GraphSession, SavedView, SavedViewInput, ScoreTerm, TransactionScope } from "../../types";
import type { TimeWindow } from "../../visibility/filter";
import type { SessionVisibilityApi } from "../../visibility/VisibilityApi";
import { markUpgraded, upgradeRun, wasUpgraded } from "../algorithmNames";
import { canonicalText as canonical } from "../framing";
import { layoutRecordJson, layoutRequest } from "../layoutRecord";
import type {
    DocumentProblem,
    ElementRefs,
    JsonObject,
    ReadContext,
    ReadSection,
    SectionCodec,
    WriteContext,
} from "../types";
import { addedValues } from "./data";
import { addedColumns, edgeRefOf, elementRefsOf, READER, rememberReaderEdge, savedEdgeId, typedIds } from "./dataRefs";
import { layerNamesElements } from "./elementNaming";
import { reportEngineChanges } from "./engine";
import { filterRule, refusedIn, unansweredPath } from "./recipeCommands";
import {
    engineInForce,
    layoutEngineInForce,
    markRecipeRun,
    putBack,
    recipeRunName,
    restoredPositions,
} from "./results";
import { DERIVED_COLUMNS, VERSION_1_SOURCES } from "./settings";
import { heldTypeSelector } from "./style";
import {
    cameraJson,
    cameraOf,
    fileIdsOf,
    fileLayerId,
    isObject,
    mapRefs,
    memoryOf,
    type RefMapper,
    rerunsOnOpen,
    resetMemory,
    resolvedLayoutOptions,
    type ViewMemory,
    writeMapper,
} from "./viewParts";

/** The section name, as every report names it. */
const SECTION = "view";

/** The members that name algorithms, which an open may read under former names (spec 10.1). */
const UPGRADABLE = new Set(["runs", "layers"]);

/**
 * The body members, in the order they are written, each with whether it is read from the live
 * session where it has them (a renderer's camera, the timeline's playhead) and otherwise kept from
 * the open and written back: a session that draws nothing has no camera, and one with no time
 * window has no playhead. Keys, not strings, so a member named like a graduated feature id is not
 * taken for that id.
 */
const MEMBER_HELD_ONLY = {
    camera: true,
    views: false,
    tours: false,
    selection: false,
    pinned: false,
    groups: false,
    sets: false,
    visibility: false,
    timeline: true,
    viewRotation: false,
    framing: false,
    hiddenColumns: false,
    order: false,
    layers: false,
    runs: false,
    layout: false,
} as const;

/** The body members, in the order they are written. */
const MEMBERS = Object.keys(MEMBER_HELD_ONLY) as (keyof typeof MEMBER_HELD_ONLY)[];

/** The members read from the live session where it has them. */
const HELD_ONLY = new Set<string>(MEMBERS.filter((name) => MEMBER_HELD_ONLY[name]));

/** The option types whose values name nodes. */
const NODE_OPTION_TYPES = new Set(["node-id", "node-set"]);

/** A run id as the schema spells it. */
const RUN_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

/** The scope strings a reader replays. */
const SCOPE_STRINGS = new Set(["graph", "largest-component"]);

/** The scope object forms a reader replays as they are; `{ types }` is replayed as its nodes. */
const SCOPE_FORMS = new Set(["set", "where", "nodes", "define"]);

/** What writing the body reads. */
interface Writer {
    readonly session: GraphSession;
    readonly refs: ElementRefs;
    readonly mapper: RefMapper;
    readonly problems: DocumentProblem[];
    /** Whether graphty-element minted a run's id (`derived: true`, spec 4.7 rule 5). */
    readonly isDerived: (id: string) => boolean;
}

// ---------------------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------------------

/**
 * The names of an algorithm's options that name nodes, with their type.
 * @param session - The session, for the catalog.
 * @param algorithm - The algorithm.
 * @returns Option name to type.
 */
function nodeOptions(session: TransactionScope, algorithm: AlgorithmKey): Map<string, string> {
    const descriptor = session.catalog.algorithms().find((entry) => entry.key === algorithm);
    return new Map(
        (descriptor?.options ?? [])
            .filter((option) => NODE_OPTION_TYPES.has(option.type))
            .map((option) => [option.name, option.type]),
    );
}

/**
 * A run's params with the node-naming options mapped, for writing or reading. An option whose
 * node does not map is left out.
 * @param session - The session.
 * @param algorithm - The algorithm.
 * @param params - The params.
 * @param mapper - How a node is mapped.
 * @param pointer - Where the params are.
 * @returns The mapped params, and whether every node mapped.
 */
function mapParams(
    session: TransactionScope,
    algorithm: AlgorithmKey,
    params: Readonly<Record<string, unknown>>,
    mapper: RefMapper,
    pointer: string,
): { readonly params: JsonObject; readonly bound: boolean } {
    const options = nodeOptions(session, algorithm);
    const out: JsonObject = {};
    let bound = true;
    for (const [name, value] of Object.entries(params)) {
        const at = `${pointer}/${name}`;
        const type = options.get(name);
        if (type === "node-set" && Array.isArray(value)) {
            const mapped = value.map((node, n) => mapper.node(node, `${at}/${n}`));
            bound &&= !mapped.includes(undefined);
            out[name] = mapped.filter((node) => node !== undefined);
        } else if (type === "node-id" && value !== undefined && value !== null) {
            const mapped = mapper.node(value, at);
            bound &&= mapped !== undefined;
            if (mapped !== undefined) {
                out[name] = mapped;
            }
        } else if (value !== undefined) {
            out[name] = value;
        }
    }

    return { params: out, bound };
}

/**
 * Whether anything narrows the visible graph now: a filter, a keep or exclude condition, a time
 * window or hidden nodes.
 * @param session - The session.
 * @returns True when it is narrowed.
 */
function visibleNarrowed(session: TransactionScope): boolean {
    const { visibility } = session;
    return (
        visibility.filter !== null ||
        visibility.window !== null ||
        session.hidden.ids.size > 0 ||
        visibility.conditions.some((condition) => condition.on && condition.effect !== "select")
    );
}

/**
 * A run's own scope as a view run record writes it (spec 4.7 rule 5): the selection resolved to
 * its nodes, the visible graph as the whole graph (the narrowing is recorded by `replayable`).
 * @param w - The writer.
 * @param run - The run.
 * @returns The scope.
 */
function scopeJson(w: Writer, run: Run): unknown {
    const { spec } = run.record.scope;
    if (spec === "selection") {
        return mapRefs({ nodes: [...run.scope.nodes] }, w.mapper, "");
    }

    if (spec === "visible") {
        return "graph";
    }

    return typeof spec === "string" ? spec : mapRefs(spec, w.mapper, "");
}

/**
 * Whether the visible graph narrowed a run: a filter, a time window, or a visible scope while
 * anything narrows it (spec 4.7 rule 5).
 * @param w - The writer.
 * @param run - The run.
 * @returns True when it did.
 */
function narrowedRun(w: Writer, run: Run): boolean {
    const { caveats, scope } = run.record;
    return (
        caveats.filterScope === true ||
        caveats.windowScope === true ||
        (scope.spec === "visible" && visibleNarrowed(w.session))
    );
}

/**
 * The `runs` member: every finished run, in the order made.
 * @param w - The writer.
 * @returns The run records.
 */
function runsJson(w: Writer): JsonObject[] {
    const out: JsonObject[] = [];
    for (const run of w.session.runs.list()) {
        if (run.status !== "succeeded") {
            continue;
        }

        const pointer = `/runs/${out.length}`;
        if (!RUN_ID.test(run.id)) {
            w.problems.push({ code: "W_MEMBER_LEFT_OUT", params: { section: SECTION, pointer } });
            continue;
        }

        out.push(runJson(w, run, pointer));
    }

    return out;
}

/**
 * One finished run's record (spec 4.7 rule 5), reporting what it leaves out.
 * @param w - The writer.
 * @param run - The run.
 * @param pointer - Where it is written.
 * @returns The record.
 */
function runJson(w: Writer, run: Run, pointer: string): JsonObject {
    const { name, seed } = run.record;
    const { params, bound } = mapParams(w.session, run.algorithm, run.params, w.mapper, "");
    if (!bound) {
        w.problems.push({
            code: "W_ELEMENT_NAMING_LEFT_OUT",
            params: { section: SECTION, pointer: `${pointer}/params` },
        });
    }

    const narrowed = narrowedRun(w, run);
    if (narrowed) {
        // No scope form holds a run's own scope and the narrowing together (spec 4.7 rule 5).
        w.problems.push({ code: "W_MEMBER_LEFT_OUT", params: { section: SECTION, pointer: `${pointer}/scope` } });
    }

    return {
        id: run.id,
        ...recipeRunName(w.session, run.id),
        ...(name === null ? {} : { name }),
        algorithm: run.algorithm,
        ...(Object.keys(params).length === 0 ? {} : { params }),
        // A seed reproduces a result only under the code it was given to (spec 4.5 rule 6).
        ...(Number.isInteger(seed) && (seed ?? -1) >= 0 ? { seed, engine: engineInForce(w, run) } : {}),
        scope: scopeJson(w, run),
        ...(w.isDerived(run.id) ? { derived: true } : {}),
        ...(narrowed ? { replayable: false } : {}),
    };
}

/**
 * Whether a layer belongs in view (spec 5 rule 5): it names elements.
 * @param layer - The layer.
 * @param session - The session.
 * @returns True when it does.
 */
function inView(layer: Layer, session: GraphSession): boolean {
    if (heldTypeSelector(session, layer.id, layer.selector) !== undefined) {
        return false;
    }

    return layerNamesElements(layer, session);
}

/**
 * A view layer's `source` member: a run's with its params mapped, none for a layer the reader made
 * (an absent `source` means reader-made), any other written as it is.
 * @param w - The writer.
 * @param source - The layer's source.
 * @returns The member, or nothing.
 */
function layerSourceJson(w: Writer, source: LayerSpec["source"]): JsonObject {
    if (source === undefined || source.by === "user") {
        return {};
    }
    if (source.by !== "run") {
        return { source };
    }
    const { params } = mapParams(w.session, source.algorithm, source.params, w.mapper, "");
    return {
        source: {
            by: "run",
            runId: source.runId,
            algorithm: source.algorithm,
            params,
            ...(source.exclusive === true ? { exclusive: true } : {}),
        },
    };
}

/**
 * The `layers` member: every layer that belongs in view, bottom first.
 * @param w - The writer.
 * @returns The layers.
 */
function layersJson(w: Writer): JsonObject[] {
    return w.session.styles
        .list()
        .filter((layer) => !layer.locked && inView(layer, w.session))
        .map((layer) => {
            const { source } = layer;
            return {
                id: fileLayerId(w.session, layer.id),
                name: layer.name,
                target: layer.target,
                selector: mapRefs(layer.selector, w.mapper, ""),
                ...(layer.set === undefined ? {} : { set: layer.set }),
                ...(layer.encode === undefined ? {} : { encode: mapRefs(layer.encode, w.mapper, "") }),
                ...layerSourceJson(w, source),
                ...(layer.enabled ? {} : { enabled: false }),
                // The eye: the style tree names only the style section's layers (#9307).
                ...(layer.hidden === true ? { hidden: true } : {}),
                ...(layer.userData === undefined ? {} : { userData: layer.userData }),
                // The part of a row it is, so the row's parts open as one row (#9307).
                ...(layer.row === undefined ? {} : { row: fileLayerId(w.session, layer.row) }),
            };
        });
}

/**
 * A time window as a view section writes it: each bound an instant, as a `toISOString` string
 * (spec 4.7 rule 4).
 * @param window - The window.
 * @returns Its members.
 */
function windowJson(window: TimeWindow): JsonObject {
    const bound = (value: number | string): number | string =>
        typeof value === "number" ? new Date(value).toISOString() : value;
    return Object.fromEntries(
        Object.entries({ ...window, from: bound(window.from), to: bound(window.to) }).filter(
            ([, value]) => value !== undefined,
        ),
    );
}

/**
 * The `camera` member: the renderer's camera now (spec 4.7 rule 2), or undefined with no renderer.
 * @param session - The session.
 * @returns The camera.
 */
function liveCamera(session: GraphSession): JsonObject | undefined {
    const state = dispatcherOf(session).services.camera?.state?.();
    return state === undefined ? undefined : cameraJson(state);
}

/**
 * The timeline member: the playhead, where a seek would put the window in force -- its start
 * when sliding, its end when cumulative -- or undefined with no window.
 * @param session - The session.
 * @returns The member.
 */
function timelineJson(session: GraphSession): JsonObject | undefined {
    const window = session.time.committed;
    if (window === null) {
        return undefined;
    }

    const at = (window.mode ?? session.time.settings.mode) === "cumulative" ? window.to : window.from;
    return { at: typeof at === "number" ? new Date(at).toISOString() : at };
}

/**
 * The filter in force (spec 4.7 rule 4): one expression leaf on nodes or edges as graph.filter's
 * `{ on, where }`; any other filter as its rule tree, in the shape a rule set's definition holds
 * it, element-naming leaves as element references.
 * @param w - The writer.
 * @param filter - The filter in force.
 * @returns The filter, or null.
 */
function filterJson(w: Writer, filter: RuleTree | null): JsonObject | null {
    if (filter === null) {
        return null;
    }

    if (filter.kind === "expression" || filter.kind === "edges") {
        return { on: filter.kind === "edges" ? "edges" : "nodes", where: filter.where };
    }

    return mapRefs(filter, w.mapper, "") as JsonObject;
}

/**
 * The `visibility` member, or undefined when nothing is filtered, windowed, conditioned or hidden.
 * @param w - The writer.
 * @returns The member.
 */
function visibilityJson(w: Writer): JsonObject | undefined {
    const { visibility } = w.session;
    const { hidden } = mapRefs({ hidden: [...w.session.hidden.ids] }, w.mapper, "") as { hidden: unknown[] };
    const { filter, window, showContext, conditions } = visibility;
    if (filter === null && window === null && !showContext && conditions.length === 0 && hidden.length === 0) {
        return undefined;
    }

    // No filter in force is left out (spec 4.7 rule 4).
    return {
        ...(filter === null ? {} : { filter: filterJson(w, filter) }),
        ...(window === null ? {} : { window: windowJson(window) }),
        showContext,
        conditions: mapRefs(conditions, w.mapper, "") as unknown[],
        hidden,
    };
}

/**
 * The `pinned` member: the pinned nodes and where they stand.
 * @param w - The writer.
 * @returns The entries.
 */
function pinnedJson(w: Writer): JsonObject[] {
    // With a group collapsed the data holds its members: their pins, kept for the expand, are saved.
    const expanded = expandedGraph(w.session);
    const where = new Map(expanded?.positions.map((entry) => [entry.id, entry]));
    const at = (id: NodeId): { x: number; y: number; z?: number } | undefined =>
        expanded === null ? w.session.positions.get(id) : where.get(id);
    return [...(expanded?.pinned ?? w.session.positions.pinned)].flatMap((id) => {
        const node = w.refs.nodeRef(id);
        const point = at(id);
        return node === undefined || point === undefined
            ? []
            : [{ node, position: { x: point.x, y: point.y, z: point.z ?? 0 } }];
    });
}

/**
 * The `groups` member (rule 8): the collapses, in the order an open makes them again, each with
 * the edges added to a node standing in for a group that are added again right after it. An end
 * standing in for a group is named by its collapse; an edge whose other end names no element of
 * the data is left out and reported.
 * @param w - The writer.
 * @returns The collapses.
 */
function groupsJson(w: Writer): JsonObject[] {
    const expanded = expandedGraph(w.session);
    if (expanded === null) {
        return [];
    }

    const { collapsed, standIns } = expanded;
    const end = (id: NodeId): unknown => {
        const at = standIns.get(id);
        return at === undefined ? w.refs.nodeRef(id) : { groupBy: collapsed[at].groupBy, group: collapsed[at].group };
    };
    const edges = collapsed.map((): JsonObject[] => []);
    for (const { id, record, after } of expanded.added) {
        const { source, target, ...columns } = record;
        const from = end(source as NodeId);
        const to = end(target as NodeId);
        if (from === undefined || to === undefined) {
            w.problems.push({
                code: "W_MEMBER_LEFT_OUT",
                params: { section: SECTION, pointer: `/groups/${String(after)}/edges` },
            });
            continue;
        }

        edges[after].push({ edge: w.refs.edgeRef(id), from, to, ...addedColumns(columns) });
    }

    return collapsed.map((collapse, at) => ({ ...collapse, ...(edges[at].length === 0 ? {} : { edges: edges[at] }) }));
}

/**
 * The `layout` member: the layout in force, and the engine that drew the positions in force.
 * @param session - The session.
 * @returns The record.
 */
function layoutJson(session: GraphSession): JsonObject {
    return {
        ...layoutRecordJson(session, session.layout),
        dimension: session.layout.dimension === "2d" ? 2 : 3,
        engine: layoutEngineInForce({ session }),
    };
}

/**
 * The saved views as the file holds them, in project order. One pose reader serves them all, so
 * the drawing is measured once, not once a following view (#10314).
 * @param w - The writer.
 * @returns The entries.
 */
function savedViewsJson(w: Writer): JsonObject[] {
    const poseOf = dispatcherOf(w.session).services.camera?.poser?.();
    return [...w.session.views].flatMap(([name, view]) => savedViewJson(w, name, view, poseOf));
}

/**
 * One saved view as the file holds it: its name, its camera, and every part it keeps. A following
 * view is written with the pose it gives now as well, so a reader that does not know `follows`
 * still opens it at a camera. Node ids are written as element references; a node that names no
 * element is left out, with its position.
 * @param w - The writer.
 * @param name - The view's name.
 * @param view - The view.
 * @param poseOf - Gives a followed view's pose now; absent headless.
 * @returns The entry, or none when it has neither a camera nor a followed view.
 */
function savedViewJson(
    w: Writer,
    name: string,
    view: SavedView,
    poseOf: ((follows: string) => CameraState | undefined) | undefined,
): JsonObject[] {
    const state = view.follows === undefined ? view.camera : poseOf?.(view.follows);
    const camera = state === undefined ? undefined : cameraJson(state);
    if (camera === undefined && view.follows === undefined) {
        return [];
    }

    const mapped = mapRefs(
        { hidden: view.hidden, filters: view.filters, layers: view.layers },
        w.mapper,
        "",
    ) as JsonObject;
    const positions = view.positions === undefined ? undefined : positionsJson(w, view.positions);
    return [
        {
            name,
            ...(camera === undefined ? {} : { camera }),
            ...(view.follows === undefined ? {} : { follows: view.follows }),
            ...(view.key === undefined ? {} : { key: view.key }),
            ...mapped,
            ...(positions === undefined ? {} : { positions }),
            ...(view.legend === undefined ? {} : { legend: view.legend }),
        },
    ];
}

/**
 * A saved view's positions as the file holds them: element references and x, y, z per node, null
 * for a node nothing had placed (JSON holds no NaN).
 * @param w - The writer.
 * @param positions - The positions.
 * @returns The member.
 */
function positionsJson(w: Writer, positions: NonNullable<SavedView["positions"]>): JsonObject {
    const order: unknown[] = [];
    const xyz: (number | null)[] = [];
    positions.order.forEach((id, n) => {
        const node = w.refs.nodeRef(id);
        if (node !== undefined) {
            order.push(node);
            xyz.push(...positions.xyz.slice(n * 3, n * 3 + 3).map((value) => (Number.isFinite(value) ? value : null)));
        }
    });
    return { order, xyz };
}

/**
 * Drop the members with nothing to say.
 * @param body - The members.
 * @returns The members that hold something.
 */
function compact(body: JsonObject): JsonObject {
    return Object.fromEntries(
        Object.entries(body).filter(
            ([, value]) =>
                value !== undefined &&
                !(Array.isArray(value) && value.length === 0) &&
                !(isObject(value) && Object.keys(value).length === 0),
        ),
    );
}

/**
 * The body as the session holds it now, before what an open kept is put back.
 * @param w - The writer.
 * @returns The members.
 */
function freshBody(w: Writer): JsonObject {
    const { session, mapper } = w;
    const selection = mapRefs({ nodes: [...session.selection.nodes], edges: [...session.selection.edges] }, mapper, "");
    const { viewRotation, framing } = session.config;
    const layers = layersJson(w);
    return compact({
        camera: liveCamera(session),
        views: savedViewsJson(w),
        tours: [...session.tours].map(([name, tour]) => ({ name, ...tour })),
        selection: compact(selection as JsonObject),
        pinned: pinnedJson(w),
        groups: groupsJson(w),
        sets: session.sets.list().map((set) => ({
            id: mapper.set(set.id),
            name: set.name,
            definition: mapRefs(set.definition, mapper, ""),
        })),
        visibility: visibilityJson(w),
        timeline: timelineJson(session),
        viewRotation,
        framing,
        hiddenColumns: session.data.hiddenColumns().map(({ kind, name }) => ({ kind, name })),
        order: session.styles
            .list()
            .filter((layer) => !layer.locked)
            .map((layer) => fileLayerId(session, layer.id)),
        layers,
        runs: runsJson(w),
        layout: layoutJson(session),
    });
}

/**
 * The runs member with the run records an open could not start put back in their places.
 * @param runs - The run records the session holds.
 * @param memory - The view memory.
 * @returns The runs to write.
 */
function withNotRun(runs: unknown, memory: ViewMemory): unknown[] | undefined {
    const live = new Map((Array.isArray(runs) ? (runs as JsonObject[]) : []).map((record) => [record.id, record]));
    const merged: unknown[] = [];
    for (const id of memory.runOrder) {
        const record = live.get(id) ?? memory.notRun.get(id);
        live.delete(id);
        if (record !== undefined) {
            merged.push(record);
        }
    }

    merged.push(...live.values());
    return merged.length === 0 ? undefined : merged;
}

/**
 * The layers member with the view layers an open kept put back, each after the layer it followed.
 * @param layers - The layers the session holds.
 * @param memory - The view memory.
 * @returns The layers to write.
 */
function withKeptLayers(layers: unknown, memory: ViewMemory): unknown[] | undefined {
    const merged: unknown[] = Array.isArray(layers) ? [...(layers as unknown[])] : [];
    for (const { layer, after } of memory.keptLayers) {
        const at = merged.findIndex((each) => isObject(each) && each.id === after);
        merged.splice(at + 1, 0, layer);
    }

    return merged.length === 0 ? undefined : merged;
}

/**
 * A member as the session holds it, with what the open kept rather than applied put back.
 * @param name - The member.
 * @param fresh - The fresh body.
 * @param memory - The view memory.
 * @returns The member.
 */
function withHeld(name: string, fresh: JsonObject, memory: ViewMemory): unknown {
    if (name === "runs") {
        return withNotRun(fresh.runs, memory);
    }

    return name === "layers" ? withKeptLayers(fresh.layers, memory) : fresh[name];
}

/**
 * The body to write: the fresh body, with each member the session gave back unchanged written as
 * the open read it, and the camera and playhead the session has none of now written back as read.
 * @param fresh - The fresh body.
 * @param memory - The view memory.
 * @returns The body, in member order.
 */
function keptBody(fresh: JsonObject, memory: ViewMemory): JsonObject {
    const out: JsonObject = {};
    for (const name of MEMBERS) {
        const now = withHeld(name, fresh, memory);
        const kept = memory.kept.get(name);
        let value = kept?.applied === canonical(now) ? kept.original : now;
        if (value === undefined && HELD_ONLY.has(name)) {
            value = memory.heldOnly.get(name);
        }

        if (value !== undefined) {
            out[name] = value;
        }
    }

    return out;
}

/**
 * The writer over a session.
 * @param session - The session.
 * @param refs - The element references.
 * @param problems - Where the save reports.
 * @param isDerived - Whether graphty-element minted a run's id.
 * @returns The writer.
 */
function writerOf(
    session: GraphSession,
    refs: ElementRefs,
    problems: DocumentProblem[],
    isDerived: (id: string) => boolean,
): Writer {
    return { session, refs, mapper: writeMapper(session, refs), problems, isDerived };
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

/** What reading the body uses. */
interface Reader {
    readonly section: ReadSection;
    readonly context: ReadContext;
    readonly memory: ViewMemory;
    /** File set id to session set id. */
    readonly sets: Map<string, string>;
    /** The element references, built again once the edges a collapse lists are added. */
    refs: ElementRefs;
    mapper: RefMapper;
    /** The runs restored as minted by graphty-element. */
    readonly derived: Set<string>;
}

/**
 * Report a part the file holds that could not be applied.
 * @param r - The reader.
 * @param error - Why.
 * @param member - The member.
 */
function refused(r: Reader, error: unknown, member: string): void {
    if (!isGraphtyError(error)) {
        throw error;
    }

    r.context.problems.push({
        code: "E_BAD_DOCUMENT",
        params: { section: SECTION, pointer: `${r.section.pointer}/${member}` },
    });
}

/**
 * Run one part of the read, reporting a refusal and going on.
 * @param r - The reader.
 * @param member - The member it reads.
 * @param part - The part.
 */
async function attempt(r: Reader, member: string, part: () => Promise<unknown>): Promise<void> {
    try {
        await part();
    } catch (error) {
        refused(r, error, member);
    }
}

/**
 * The mapper an open reads with: element references to session ids, reporting the ones that bind
 * nowhere.
 * @param context - The read context.
 * @param sets - File set id to session set id.
 * @param refs - The element references.
 * @returns The mapper.
 */
function readMapper(context: ReadContext, sets: ReadonlyMap<string, string>, refs: ElementRefs): RefMapper {
    const unbound = (ref: unknown, pointer: string): void => {
        context.problems.push({
            code: "W_REFERENCE_UNBOUND",
            params: { section: SECTION, pointer, ref: canonical(ref) },
        });
    };
    const bind =
        (find: (ref: unknown) => unknown) =>
        (value: unknown, pointer: string): unknown => {
            const id = find(value);
            if (id === undefined) {
                unbound(value, pointer);
            }

            return id;
        };
    return {
        node: bind((ref) => refs.node(ref)),
        edge: bind((ref) => refs.edge(ref)),
        set: (id) => sets.get(id) ?? id,
    };
}

/**
 * Create one saved set, remembering its file id.
 * @param r - The reader.
 * @param set - The set as the file holds it.
 * @param at - Its index in `sets`.
 */
function createSet(r: Reader, set: JsonObject, at: number): void {
    const { id, name, definition } = set;
    const input = mapRefs(definition, r.mapper, `${r.section.pointer}/sets/${at}/definition`);
    const created = r.context.tx.sets.create(input as never, typeof name === "string" ? { name } : {});
    if (typeof id === "string") {
        r.sets.set(id, created);
        fileIdsOf(r.context.session).sets.set(created, id);
    }

    r.context.restored.add("sets");
}

/**
 * Whether every node and edge a saved set names is in the graph now; an edge added to a collapse
 * is not until the collapse is made again.
 * @param r - The reader.
 * @param set - The set as the file holds it.
 * @returns True when all bind.
 */
function bindsNow(r: Reader, set: JsonObject): boolean {
    let all = true;
    const check =
        (find: (ref: unknown) => unknown) =>
        (value: unknown): unknown => {
            const id = find(value);
            all &&= id !== undefined;
            return id;
        };
    mapRefs(
        set.definition,
        { node: check((ref) => r.refs.node(ref)), edge: check((ref) => r.refs.edge(ref)), set: (id) => id },
        "",
    );
    return all;
}

/**
 * Create the saved sets; a set that cannot be made yet (it reads a run or a later set, or names
 * an element not in the graph yet) waits.
 * @param r - The reader.
 * @param sets - The sets, with their index.
 * @returns The ones that wait.
 */
function createSets(r: Reader, sets: readonly (readonly [JsonObject, number])[]): (readonly [JsonObject, number])[] {
    return sets.filter(([set, at]) => {
        if (!bindsNow(r, set)) {
            return true;
        }

        try {
            createSet(r, set, at);
            return false;
        } catch (error) {
            if (!isGraphtyError(error)) {
                throw error;
            }

            return true;
        }
    });
}

/**
 * Apply the selection, once the groups are collapsed again so an edge added to one is selected.
 * @param r - The reader.
 * @param body - The body.
 */
async function readSelection(r: Reader, body: Readonly<JsonObject>): Promise<void> {
    if (isObject(body.selection)) {
        const pointer = `${r.section.pointer}/selection`;
        const selection = mapRefs(body.selection, r.mapper, pointer) as { nodes?: never[]; edges?: never[] };
        await attempt(r, "selection", () =>
            r.context.tx.selection.apply({ nodes: selection.nodes ?? [], edges: selection.edges ?? [] }),
        );
    }
}

/**
 * Apply the pinned nodes, before the groups are collapsed again, which keep their members' pins.
 * @param r - The reader.
 * @param body - The body.
 */
async function readPinned(r: Reader, body: Readonly<JsonObject>): Promise<void> {
    const { tx } = r.context;
    const at = r.section.pointer;
    if (Array.isArray(body.pinned)) {
        const entries = body.pinned.flatMap((entry: unknown, n) => {
            const id = isObject(entry) ? r.mapper.node(entry.node, `${at}/pinned/${n}/node`) : undefined;
            const p = isObject(entry) && isObject(entry.position) ? entry.position : undefined;
            return id === undefined || p === undefined
                ? []
                : [{ id: id as never, x: Number(p.x), y: Number(p.y), z: Number(p.z) }];
        });
        await attempt(r, "pinned", async () => {
            await tx.positions.set(entries);
            await tx.positions.pin(entries.map((entry) => entry.id));
            r.context.restored.add("pins");
            r.context.restored.add("arrangement");
        });
    }
}

/**
 * The filter a file holds, as the rule the session holds. The two forms are told apart by
 * structure: a rule tree has a `kind`, graph.filter's `{ on, where }` has none.
 * @param filter - The filter, its element references already mapped to ids.
 * @returns The rule, or null.
 */
function filterIn(filter: unknown): RuleTree | null {
    if (isObject(filter) && typeof filter.kind === "string") {
        return filter as unknown as RuleTree;
    }

    if (!isObject(filter) || typeof filter.where !== "string") {
        return null;
    }

    return filterRule(filter.where, filter.on === "edges" ? "edges" : "nodes");
}

/**
 * Whether a holder (a filter, a condition, a window, a set, a layer, a run) can be applied: one
 * reading a readable path this release does not compute, or the reserved `graphty.types` (spec 4.2
 * rule 4), or holding an expression or a rule tree leaf this release refuses (spec 4.8.2 rule 6), is
 * not applied, and is reported `W_UNKNOWN_MEMBER`; the open writes it back as read.
 * @param r - The reader.
 * @param value - The holder.
 * @param pointer - Its pointer.
 * @returns True when it can be applied.
 */
function keepsHolder(r: Reader, value: unknown, pointer: string): boolean {
    if (unansweredPath(value) !== undefined) {
        r.context.problems.push({
            code: "W_UNKNOWN_MEMBER",
            params: { section: SECTION, pointer, reason: "E_UNKNOWN_ATTRIBUTE" },
        });
        return false;
    }

    return !refusedHolder(r, value, pointer);
}

/**
 * Whether a holder holds an expression or a rule tree leaf this release refuses (spec 4.8.2 rule
 * 6), reported `W_UNKNOWN_MEMBER` with the pointer of what is refused.
 * @param r - The reader.
 * @param value - The holder.
 * @param pointer - Its pointer.
 * @returns True when it is refused.
 */
function refusedHolder(r: Reader, value: unknown, pointer: string): boolean {
    const refused = refusedIn(value, pointer);
    if (refused !== undefined) {
        r.context.problems.push({
            code: "W_UNKNOWN_MEMBER",
            params: { section: SECTION, pointer: refused, reason: "E_BAD_SELECTOR" },
        });
    }

    return refused !== undefined;
}

/**
 * Apply the visibility member.
 * @param r - The reader.
 * @param visibility - The member.
 */
async function readVisibility(r: Reader, visibility: JsonObject): Promise<void> {
    const { tx } = r.context;
    const api = tx.visibility as SessionVisibilityApi;
    // A filter, window or condition reading a readable path this release does not compute, or the
    // reserved `graphty.types`, is not applied (spec 4.7 rule 4); the rest of the member is. The
    // member is written back as read while the session holds what was applied (rememberRead).
    const at = `${r.section.pointer}/visibility`;
    const answered = (value: unknown, pointer: string): boolean => keepsHolder(r, value, pointer);
    const read = mapRefs(visibility, r.mapper, at) as JsonObject;
    const conditions = Array.isArray(read.conditions)
        ? read.conditions.filter((condition, n) => isObject(condition) && answered(condition, `${at}/conditions/${n}`))
        : undefined;
    const filter = "filter" in read && answered(visibility.filter, `${at}/filter`);
    const window = isObject(read.window) && answered(visibility.window, `${at}/window`);
    await attempt(r, "visibility", async () => {
        if (filter) {
            await tx.visibility.set(filterIn(read.filter));
        }

        if (window) {
            await api.restoreWindow(read.window as TimeWindow);
        }

        if (conditions !== undefined) {
            await api.restoreConditions(conditions);
        }

        if (typeof read.showContext === "boolean") {
            // Awaited, so the open's step holds it (the property setter dispatches without waiting).
            await tx.execute({ op: "visibility.context", show: read.showContext });
        }

        if (Array.isArray(read.hidden)) {
            await tx.hidden.add(read.hidden as never[]);
        }

        r.context.restored.add("visibility");
    });
}

/**
 * A camera as read, reporting an unknown controller.
 * @param r - The reader.
 * @param camera - The camera.
 * @returns The state to apply, or undefined.
 */
function cameraRead(r: Reader, camera: unknown): CameraState | undefined {
    const read = cameraOf(camera);
    if (read !== undefined && !read.known) {
        r.context.problems.push({
            code: "W_CAMERA_CONTROLLER_UNKNOWN",
            params: { section: SECTION, controller: read.controller },
        });
    }

    return read?.state;
}

/**
 * The camera a saved view opens at: a migrated version 1 view's camera state as that file saved it
 * (spec 4.7 rule 2), else its pose.
 * @param r - The reader.
 * @param view - The entry.
 * @returns The state, or undefined when it has none.
 */
function savedCameraOf(r: Reader, view: JsonObject): CameraState | undefined {
    return isObject(view.cameraState) ? withStateMode(view.cameraState) : cameraRead(r, view.camera);
}

/**
 * One saved view a file holds, as `views.save` takes it. A file from before a view kept more than
 * its camera has only the name and the camera; a `follows` this release knows no camera view for
 * opens at the camera written beside it.
 * @param r - The reader.
 * @param view - The entry.
 * @param pointer - Where it is.
 * @returns The view, or none when it has no name or nothing to open at.
 */
function savedViewIn(r: Reader, view: JsonObject, pointer: string): SavedViewInput[] {
    if (typeof view.name !== "string") {
        return [];
    }

    const follows = typeof view.follows === "string" && isCameraViewName(view.follows) ? view.follows : undefined;
    const camera = follows === undefined ? savedCameraOf(r, view) : undefined;
    if (follows === undefined && camera === undefined) {
        return [];
    }

    const { hidden, filters, layers } = mapRefs(
        { hidden: view.hidden, filters: view.filters, layers: view.layers },
        r.mapper,
        pointer,
    ) as JsonObject;
    const positions = isObject(view.positions) ? positionsIn(r, view.positions, `${pointer}/positions`) : undefined;
    return [
        {
            name: view.name,
            ...(follows === undefined ? { camera } : { follows }),
            ...(typeof view.key === "string" && view.key !== "" ? { key: view.key } : {}),
            ...(Array.isArray(filters) ? { filters: filters as never } : {}),
            ...(isObject(layers) ? { layers: layers as never } : {}),
            ...(Array.isArray(hidden) ? { hidden: hidden as NodeId[] } : {}),
            ...(positions === undefined ? {} : { positions }),
            ...(typeof view.legend === "boolean" ? { legend: view.legend } : {}),
        },
    ];
}

/**
 * A saved view's positions as the session holds them: node ids and x, y, z per id, NaN for a node
 * nothing had placed. A reference that binds nowhere is reported and left out, with its position.
 * @param r - The reader.
 * @param positions - The member.
 * @param pointer - Where it is.
 * @returns The positions, or undefined when the member is malformed.
 */
function positionsIn(r: Reader, positions: JsonObject, pointer: string): SavedView["positions"] {
    const { order, xyz } = positions;
    if (!Array.isArray(order) || !Array.isArray(xyz)) {
        return undefined;
    }

    const ids: NodeId[] = [];
    const at: number[] = [];
    order.forEach((ref: unknown, n) => {
        const id = r.mapper.node(ref, `${pointer}/order/${n}`);
        if (id !== undefined) {
            ids.push(id as NodeId);
            at.push(...(xyz.slice(n * 3, n * 3 + 3) as unknown[]).map((v) => (typeof v === "number" ? v : Number.NaN)));
        }
    });
    return { order: ids, xyz: at };
}

/**
 * Save the file's views one at a time, so a view the session refuses is reported alone and the
 * others open.
 * @param r - The reader.
 * @param views - The `views` member.
 */
async function readViews(r: Reader, views: readonly unknown[]): Promise<void> {
    for (const [n, view] of views.entries()) {
        for (const saved of isObject(view) ? savedViewIn(r, view, `${r.section.pointer}/views/${n}`) : []) {
            await attempt(r, `views/${n}`, async () => {
                await r.context.tx.views.save([saved]);
                r.context.restored.add("views");
            });
        }
    }
}

/**
 * Apply the camera, the saved views and the view settings.
 * @param r - The reader.
 * @param body - The body.
 */
async function readCameraAndSettings(r: Reader, body: Readonly<JsonObject>): Promise<void> {
    const { tx } = r.context;
    if (Array.isArray(body.views)) {
        await readViews(r, body.views);
    }

    // After the views their stops name.
    if (Array.isArray(body.tours)) {
        const tours = body.tours.flatMap((entry: unknown) => {
            if (!isObject(entry) || typeof entry.name !== "string") {
                return [];
            }

            const { name, ...tour } = entry;
            return [{ name, tour: tour as never }];
        });
        if (tours.length > 0) {
            await attempt(r, "tours", async () => {
                await tx.tours.save(tours);
                r.context.restored.add("tours");
            });
        }
    }

    const { viewRotation, framing } = body;
    if (typeof viewRotation === "number" || isObject(framing)) {
        await attempt(r, "framing", () =>
            tx.config.set({
                ...(typeof viewRotation === "number" ? { viewRotation } : {}),
                ...(isObject(framing) ? { framing: framing as never } : {}),
            }),
        );
    }

    // After viewRotation: in 2D the camera's own turn is the one the file opens at (spec 4.7 rule 2).
    const live = body.camera === undefined ? undefined : cameraRead(r, body.camera);
    if (live !== undefined) {
        try {
            await tx.execute({ op: "view.camera", camera: live });
        } catch (error) {
            // A session that draws nothing has no camera to move; the camera is kept for the next save.
            if (!isGraphtyError(error) || error.code !== "E_UNSUPPORTED") {
                refused(r, error, "camera");
            }
        }
    }

    if (Array.isArray(body.hiddenColumns)) {
        const columns = body.hiddenColumns.filter(isObject) as never[];
        await attempt(r, "hiddenColumns", () => tx.data.setHidden(columns, true));
    }
}

/**
 * Apply the layout record, then put back the positions a results section restored, which choosing
 * the layout would otherwise move, and leave the layout at rest on them.
 * @param r - The reader.
 * @param layout - The record.
 */
async function readLayout(r: Reader, layout: JsonObject): Promise<void> {
    const { tx } = r.context;
    const now = tx.layout;
    const dimension = layout.dimension === 2 ? "2d" : "3d";
    const request = layoutRequest(layout, (code, params) => {
        r.context.problems.push({ code, params: { section: SECTION, ...params } });
    });
    // Compared resolved, so a file that spells out the defaults in force adds no layout step; a
    // session that has chosen no layout yet takes the file's all the same, so it is the file's
    // choice, not the session default, that a later save writes.
    const same =
        dispatcherOf(r.context.session).state.layout !== null &&
        now.id === request?.id &&
        (request.engine === undefined || now.engine === request.engine) &&
        canonical(resolvedLayoutOptions(r.context.session, now)) ===
            canonical(
                resolvedLayoutOptions(r.context.session, {
                    id: request.id,
                    engine: request.engine ?? now.engine,
                    options: request.options,
                }),
            );
    try {
        if (!same && request !== undefined) {
            await tx.layout.set(request.id, {
                ...(request.engine === undefined ? {} : { engine: request.engine }),
                options: request.options,
            });
        }

        if (now.dimension !== dimension) {
            await tx.layout.setDimension(dimension);
        }

        r.context.restored.add("layout");
    } catch (error) {
        // A session that draws nothing has no layout to set; the record is kept for the next save.
        if (!isGraphtyError(error) || error.code !== "E_UNSUPPORTED") {
            refused(r, error, "layout");
        }
    }

    const placed = restoredPositions(r.context.session);
    if (placed !== undefined) {
        await attempt(r, "layout", () => putBack(tx, placed));
    } else {
        compareLayoutEngine(r, layout);
    }
}

/**
 * Report `W_ENGINE_CHANGED` for a seeded layout that runs again rather than being put back, for
 * each way the code that draws it differs from the code its record names: a seed draws the same
 * only under the same engine (spec 8.2 rule 3). It is compared as it starts, before any hardware
 * is known, so the accelerator is not compared.
 * @param r - The reader.
 * @param layout - The record.
 */
function compareLayoutEngine(r: Reader, layout: JsonObject): void {
    const { tx } = r.context;
    const seed = isObject(layout.options) ? layout.options.seed : undefined;
    if (!isObject(layout.engine) || !Number.isInteger(seed)) {
        return;
    }

    const drawnBy = isObject(layout.drawnBy) ? layout.drawnBy.engine : undefined;
    reportEngineChanges(r.context, "layout", layout.engine, tx.layout.provenance, {
        accelerator: false,
        named: { ...(typeof drawnBy === "string" ? { was: drawnBy } : {}), now: tx.layout.engine },
    });
}

/**
 * Report `W_ENGINE_CHANGED` once a seeded run the view reruns has ended, for each way the code
 * that reran it differs from the code its record names (spec 8.2 rule 3).
 * @param r - The reader.
 * @param id - The run.
 * @param record - The run record.
 * @param reruns - Whether the view reruns it; a restored run is not compared.
 * @returns A function that stops waiting, for a run that never starts, or undefined when there is
 *     nothing to compare: the run is not rerun, or its record holds no seed or no engine.
 */
function compareEngineWhenEnded(r: Reader, id: string, record: JsonObject, reruns: boolean): (() => void) | undefined {
    const { context } = r;
    if (!reruns || !Number.isInteger(record.seed) || !isObject(record.engine)) {
        return undefined;
    }

    const results = context.other("results")?.body.runs;
    const entry = isObject(results) ? results[id] : undefined;
    const saved = isObject(entry) && isObject(entry.caveats) ? entry.caveats.method : undefined;
    const stop = context.session.on("run:changed", ({ run, phase }) => {
        const ended = context.session.runs.get(id);
        if (run.id !== id || phase !== "end" || ended === undefined) {
            return;
        }

        stop();
        const now = ended.record.caveats.method;
        reportEngineChanges(context, id, record.engine, ended.record.engine, {
            accelerator: true,
            // A view record holds no caveats: the method it names is the results entry's, if any.
            named: { was: typeof saved === "string" ? saved : now, now },
        });
    });
    return stop;
}

/**
 * A run record's scope as the runs API takes it, or undefined for a form this reader does not
 * replay (spec 4.7 rule 5: that run's replay stops, the record is kept).
 * @param r - The reader.
 * @param scope - The scope.
 * @param pointer - Where it is.
 * @returns The scope.
 */
function scopeIn(r: Reader, scope: unknown, pointer: string): ScopeInput | undefined {
    if (typeof scope === "string") {
        return SCOPE_STRINGS.has(scope) ? (scope as ScopeInput) : undefined;
    }

    const keys = isObject(scope) ? Object.keys(scope) : [];
    if (keys.length === 1 && keys[0] === "types") {
        // graphty-element has no type scope: the nodes of those types, as the data stands now.
        const { types } = scope as JsonObject;
        return Array.isArray(types) && types.every((type): type is string => typeof type === "string")
            ? { nodes: typedIds(r.context.session, types).nodes }
            : undefined;
    }

    if (keys.length !== 1 || !SCOPE_FORMS.has(keys[0])) {
        return undefined;
    }

    return mapRefs(scope, r.mapper, pointer) as ScopeInput;
}

/**
 * Whether a run record reads only paths this release answers (spec 4.7 rule 5) and holds no scope
 * it refuses (spec 4.8.2 rule 6), reporting the refused one.
 * @param r - The reader.
 * @param record - The run record.
 * @param pointer - Its pointer.
 * @returns True when it can run.
 */
function runAnswered(r: Reader, record: JsonObject, pointer: string): boolean {
    return (
        unansweredPath({ params: record.params, scope: record.scope }) === undefined &&
        !refusedHolder(r, { scope: record.scope }, pointer)
    );
}

/**
 * A run record under its current algorithm key and option names (spec 10.1 rule 2), each upgrade
 * reported: the record is kept, and written back, under them.
 * @param r - The reader.
 * @param record - The run record.
 * @param pointer - Its pointer.
 * @returns The record, as read when its algorithm is one this reader does not know.
 */
function currentRecord(r: Reader, record: unknown, pointer: string): unknown {
    if (!isObject(record) || typeof record.algorithm !== "string") {
        return record;
    }

    const { context } = r;
    const upgraded = upgradeRun(
        context.tx.catalog.algorithms(),
        record.algorithm,
        record.params,
        pointer,
        SECTION,
        context.problems,
    );
    if (upgraded === undefined) {
        return record;
    }

    if (upgraded.renamed) {
        markUpgraded(r.section.body);
    }

    const { params } = upgraded;
    const writesParams = record.params !== undefined || Object.keys(params).length > 0;
    return { ...record, algorithm: upgraded.key, ...(writesParams ? { params } : {}) };
}

/**
 * The bare live keyword a migrated version 1 run was started over (`live.scope`), which its
 * record's `scope` cannot hold: the run starts over it again, under its `live`.
 * @param record - The run record.
 * @returns `"selection"` or `"visible"`, or undefined.
 */
function liveScopeOf(record: JsonObject): ScopeInput | undefined {
    const scope = isObject(record.live) ? record.live.scope : undefined;
    return scope === "selection" || scope === "visible" ? scope : undefined;
}

/**
 * The options a view run starts again with: its id, its scope, unless it was started with none
 * (`defaultScope`, spec 4.7 rule 5), which leaves the session's default, and its seed.
 * @param id - The run id.
 * @param record - The run record.
 * @param scope - Its scope as read.
 * @returns The options.
 */
function startOptionsOf(
    id: string,
    record: JsonObject,
    scope: ScopeInput,
): Parameters<TransactionScope["runs"]["start"]>[2] {
    return {
        as: id,
        style: false,
        ...(record.defaultScope === true ? {} : { scope: liveScopeOf(record) ?? scope }),
        ...(typeof record.seed === "number" ? { seed: record.seed } : {}),
    };
}

/**
 * Rerun or restore one view run, or report it not run and keep it.
 * @param r - The reader.
 * @param record - The run record.
 * @param at - Its index in `runs`.
 */
async function readRun(r: Reader, record: unknown, at: number): Promise<void> {
    const { context } = r;
    const pointer = `${r.section.pointer}/runs/${at}`;
    const id = isObject(record) && typeof record.id === "string" ? record.id : undefined;
    if (id === undefined) {
        return;
    }

    r.memory.runOrder.push(id);
    if (isObject(record) && typeof record.namespace === "string") {
        markRecipeRun(context.session, id);
    }

    const current = currentRecord(r, record, pointer);
    const notRun = (): void => {
        context.problems.push({ code: "W_RUN_NOT_RUN", params: { run: id } });
        r.memory.notRun.set(id, current);
    };
    if (!isObject(current) || typeof current.algorithm !== "string") {
        notRun();
        return;
    }

    const { params, bound } = mapParams(
        context.tx,
        current.algorithm,
        isObject(current.params) ? current.params : {},
        r.mapper,
        `${pointer}/params`,
    );
    const scope = scopeIn(r, current.scope, `${pointer}/scope`);
    const reruns = rerunsOnOpen(context, id, current);
    // A run reading a path this release cannot answer is kept, not run (spec 4.7 rule 5).
    const answered = runAnswered(r, current, pointer);
    if (!bound || !answered || scope === undefined || (!reruns && !context.canned.has(id))) {
        notRun();
        return;
    }

    const stop = compareEngineWhenEnded(r, id, current, reruns);
    try {
        await context.tx.runs.start(current.algorithm, params, startOptionsOf(id, current, scope));
        if (typeof current.name === "string") {
            await context.tx.runs.rename(id, current.name);
        }

        if (current.derived === true) {
            context.restoreDerived(id);
            r.derived.add(id);
        }

        context.restored.add("runs");
    } catch (error) {
        if (!isGraphtyError(error)) {
            throw error;
        }

        stop?.();
        notRun();
    }
}

/**
 * One end of an edge added to a collapse, as the session id: a group's end names a collapse made
 * already, a node's end a node in the graph. Reports why when it names neither.
 * @param r - The reader.
 * @param made - The node standing in for each collapse made, by its canonical `{ groupBy, group }`.
 * @param entry - The edge as the file holds it.
 * @param role - `from` or `to`.
 * @param pointer - The edge's pointer.
 * @returns The id, or undefined.
 */
function groupEdgeEnd(
    r: Reader,
    made: ReadonlyMap<string, NodeId>,
    entry: Readonly<JsonObject>,
    role: "from" | "to",
    pointer: string,
): NodeId | undefined {
    const value = entry[role];
    const isGroup = isObject(value) && "groupBy" in value;
    const id = isGroup
        ? made.get(canonical({ groupBy: value.groupBy, group: value.group }))
        : (r.mapper.node(value, `${pointer}/${role}`) as NodeId | undefined);
    // A group's end names a collapse made already; a node's end, one an earlier collapse left in
    // the graph (one bound nowhere is reported unbound by the mapper).
    const bad = isGroup ? id === undefined : id !== undefined && r.context.tx.data.node(id) === undefined;
    if (bad) {
        r.context.problems.push({ code: "E_BAD_DOCUMENT", params: { section: SECTION, pointer } });
        return undefined;
    }

    return id;
}

/**
 * Add again the edges a collapse lists, right after it is made, each under the key it was saved
 * with so the next save writes the same one.
 * @param r - The reader.
 * @param made - The node standing in for each collapse made, by its canonical `{ groupBy, group }`.
 * @param edges - The collapse's `edges`.
 * @param at - The collapse's pointer.
 * @param seen - The keys of the edges the collapses read so far list.
 * @returns Whether any edge was added.
 */
async function readGroupEdges(
    r: Reader,
    made: ReadonlyMap<string, NodeId>,
    edges: readonly unknown[],
    at: string,
    seen: Set<string>,
): Promise<boolean> {
    const { tx, session } = r.context;
    const keys: string[] = [];
    const records: JsonObject[] = [];
    for (const [n, entry] of edges.entries()) {
        const pointer = `${at}/edges/${String(n)}`;
        const ref = isObject(entry) ? edgeRefOf(entry.edge) : undefined;
        const dtypes = isObject(entry) && isObject(entry.dtypes) ? entry.dtypes : {};
        const columns = isObject(entry) && entry.columns !== undefined ? entry.columns : {};
        if (
            !isObject(entry) ||
            ref?.load !== READER ||
            !isObject(columns) ||
            Object.keys(columns).some((name) => typeof dtypes[name] !== "string") ||
            // Its key names no other reader edge, in the data or in any collapse.
            seen.has(ref.key) ||
            r.refs.edge(entry.edge) !== undefined
        ) {
            r.context.problems.push({ code: "E_BAD_DOCUMENT", params: { section: SECTION, pointer } });
            continue;
        }

        const source = groupEdgeEnd(r, made, entry, "from", pointer);
        const target = groupEdgeEnd(r, made, entry, "to", pointer);
        seen.add(ref.key);
        if (source !== undefined && target !== undefined) {
            keys.push(ref.key);
            records.push({ ...addedValues({ columns, dtypes }), source, target });
        }
    }

    if (records.length === 0) {
        return false;
    }

    const before = tx.data.edges({ scope: "graph" }).length;
    await tx.execute({
        op: "data.apply",
        mutation: {
            kind: "add-edges",
            records,
            source: "source",
            target: "target",
            // Each takes the id it was saved with, as the data section's edges do.
            ids: keys.map((key) => savedEdgeId(session, { load: READER, key })),
        },
    });
    tx.data
        .edges({ scope: "graph" })
        .slice(before)
        .forEach((edge, n) => {
            rememberReaderEdge(session, edge.id, keys[n]);
        });
    return true;
}

/**
 * Collapse the saved groups again, in order, once the runs they may group by are back, putting
 * each node standing in for one where it stood, with its pin, and adding again the edges added to
 * it (rule 8).
 * @param r - The reader.
 * @param groups - The member.
 */
async function readGroups(r: Reader, groups: readonly unknown[]): Promise<void> {
    const { tx } = r.context;
    const made = new Map<string, NodeId>();
    const seen = new Set<string>();
    let added = false;
    for (const [at, entry] of groups.entries()) {
        const { groupBy, group, position, pinned } = (isObject(entry) ? entry : {}) as Partial<SavedCollapse>;
        const pointer = `${r.section.pointer}/groups/${at}`;
        if (typeof groupBy !== "string" || !["string", "number", "boolean"].includes(typeof group)) {
            r.context.problems.push({ code: "E_BAD_DOCUMENT", params: { section: SECTION, pointer } });
            continue;
        }

        await attempt(r, `groups/${at}`, async () => {
            const node = await tx.groups.collapse({ groupBy, group: group as GroupValue });
            made.set(canonical({ groupBy, group }), node);
            if (isObject(position)) {
                await tx.positions.set([{ id: node, x: position.x, y: position.y, z: position.z }]);
            }

            if (pinned === true) {
                await tx.positions.pin([node]);
            }
        });

        const edges = isObject(entry) && Array.isArray(entry.edges) ? entry.edges : [];
        if (edges.length > 0) {
            added = (await readGroupEdges(r, made, edges, pointer, seen)) || added;
        }
    }

    // The edges added again are named only now: what reads after this binds them.
    if (added) {
        r.refs = elementRefsOf(r.context.session);
        r.mapper = readMapper(r.context, r.sets, r.refs);
    }
}

/**
 * Keep a view layer that reads a readable path this release does not compute, or the reserved
 * `graphty.types` (it would paint nothing, spec 4.2 rule 4), or whose selector this release refuses
 * (spec 4.8.2 rule 6): it is kept as read and written back in its place, reported `W_UNKNOWN_MEMBER`.
 * @param r - The reader.
 * @param layers - The layers, bottom first.
 * @param n - The layer's place.
 * @param pointer - The layer's pointer.
 * @returns True when the layer is kept rather than applied.
 */
function keptLayer(r: Reader, layers: readonly unknown[], n: number, pointer: string): boolean {
    const entry = layers[n];
    if (!isObject(entry)) {
        return false;
    }

    if (unansweredPath({ selector: entry.selector, encode: entry.encode }) !== undefined) {
        r.context.problems.push({
            code: "W_UNKNOWN_MEMBER",
            params: { section: SECTION, pointer, reason: "E_UNKNOWN_ATTRIBUTE" },
        });
    } else if (!refusedHolder(r, entry.selector, `${pointer}/selector`)) {
        return false;
    }

    const previous = n === 0 ? undefined : layers[n - 1];
    r.memory.keptLayers.push({
        layer: entry,
        after: isObject(previous) && typeof previous.id === "string" ? previous.id : null,
    });
    return true;
}

/** A view layer read and ready to add. */
interface ReadLayer {
    /** Its place in the file's `layers`. */
    readonly n: number;
    /** Its file id. */
    readonly id: unknown;
    /** Whether its row is hidden. */
    readonly hidden: boolean;
    /** The row it is a part of, as the file names it. */
    readonly row: string | undefined;
    /** The layer, its references bound. */
    readonly spec: LayerSpec;
}

/**
 * Add the view layers on top of the stack, remembering their file ids. The parts of one row (a
 * layer that paints nodes and edges) come back as one row (#9307).
 * @param r - The reader.
 * @param layers - The layers, bottom first.
 * @returns The session ids of the layers added.
 */
async function readLayers(r: Reader, layers: readonly unknown[]): Promise<string[]> {
    const read = layers.flatMap((entry, n) => readLayer(r, layers, n));
    const added: string[] = [];
    const done = new Set<string>();
    for (const one of read) {
        if (one.row !== undefined && done.has(one.row)) {
            continue;
        }

        const parts = one.row === undefined ? [one] : read.filter((each) => each.row === one.row);
        if (one.row !== undefined) {
            done.add(one.row);
        }

        await attempt(r, `layers/${String(one.n)}`, async () => {
            added.push(...(await addParts(r, parts)));
            r.context.restored.add("styles");
        });
    }

    return added;
}

/**
 * One view layer as read, or none when it is not an object or is kept as read.
 * @param r - The reader.
 * @param layers - The layers, bottom first.
 * @param n - The layer's place.
 * @returns The layer, or nothing.
 */
function readLayer(r: Reader, layers: readonly unknown[], n: number): ReadLayer[] {
    const entry = layers[n];
    const pointer = `${r.section.pointer}/layers/${String(n)}`;
    if (!isObject(entry) || keptLayer(r, layers, n, pointer)) {
        return [];
    }

    const { id, source, hidden, row, place: _place, ...rest } = entry;
    const spec = mapRefs(rest, r.mapper, pointer) as LayerSpec;
    const upgraded =
        isObject(source) && source.by === "run" && typeof source.algorithm === "string"
            ? upgradeRun(
                  r.context.tx.catalog.algorithms(),
                  source.algorithm,
                  source.params,
                  `${pointer}/source`,
                  SECTION,
                  r.context.problems,
              )
            : undefined;
    if (upgraded?.renamed === true) {
        markUpgraded(r.section.body);
    }

    const readSource =
        isObject(source) && source.by === "run" && typeof source.algorithm === "string"
            ? {
                  ...source,
                  algorithm: upgraded?.key ?? source.algorithm,
                  params: mapParams(
                      r.context.tx,
                      upgraded?.key ?? source.algorithm,
                      upgraded?.params ?? (isObject(source.params) ? source.params : {}),
                      r.mapper,
                      `${pointer}/source/params`,
                  ).params,
              }
            : source;
    return [
        {
            n,
            id,
            hidden: hidden === true,
            row: typeof row === "string" ? row : undefined,
            spec: { ...spec, ...(readSource === undefined ? {} : { source: readSource as never }) },
        },
    ];
}

/**
 * Add one row's layers: a layer of its own, or the parts of a row, which join it again through
 * the style document's `row`, as a style section's do.
 * @param r - The reader.
 * @param parts - The row's layers, bottom first.
 * @returns The session ids of the layers added, bottom first.
 */
async function addParts(r: Reader, parts: readonly ReadLayer[]): Promise<string[]> {
    const { tx, session } = r.context;
    let ids: string[];
    if (parts.length === 1 && parts[0].row === undefined) {
        ids = [(await tx.styles.add(parts[0].spec)).id];
    } else {
        const before = new Set(tx.styles.list().map((layer) => layer.id));
        // As it was left, on or off, as `styles.add` gives a layer of its own back (#10843).
        await tx.styles.applyTemplate(
            { version: 1, layers: parts.map((part) => ({ ...part.spec, row: part.row })) },
            { keepEnabled: true },
        );
        ids = tx.styles
            .list()
            .filter((layer) => !before.has(layer.id))
            .map((layer) => layer.id);
    }

    ids.forEach((layerId, at) => {
        const fileId = parts[at]?.id;
        if (typeof fileId === "string") {
            fileIdsOf(session).layers.set(layerId, fileId);
        }
    });
    if (parts.some((part) => part.hidden)) {
        // A row is known by its key (its node part's id), never by its edge part's.
        const row = tx.styles.list().find((layer) => layer.id === ids[0])?.row ?? ids[0];
        await tx.styles.hideRow(row, true);
    }

    return ids;
}

/**
 * Put each view layer a migrated version 1 file placed in its style tree back in its row's place
 * (`place`, spec 4.7): into the folder the style section restored, at its place there, then its
 * pin and its lock, as the version 1 open restored the whole tree. Rows go in by their place, lowest
 * first, so each lands where the file had it.
 * @param r - The reader.
 * @param layers - The layers as the file holds them.
 */
async function readPlaces(r: Reader, layers: readonly unknown[]): Promise<void> {
    const { tx, session } = r.context;
    const folders = new Set<string>();
    const walk = (rows: readonly StyleRow[]): void => {
        for (const row of rows) {
            if (row.kind === "folder") {
                folders.add(row.id);
                walk(row.children);
            }
        }
    };
    walk(tx.styles.tree());
    const placed = layers
        .flatMap((entry, n) => (isObject(entry) && isObject(entry.place) ? [{ entry, place: entry.place, n }] : []))
        .sort((a, b) => Number(a.place.index ?? 0) - Number(b.place.index ?? 0));
    for (const { entry, place, n } of placed) {
        const layer = tx.styles.list().find((each) => fileLayerId(session, each.id) === entry.id);
        if (layer === undefined) {
            continue;
        }

        const row = layer.row ?? layer.id;
        await attempt(r, `layers/${String(n)}/place`, async () => {
            // In a folder the style section restored, or at the top level, at its place there.
            const parent = typeof place.folder === "string" ? place.folder : null;
            if (typeof place.index === "number" && (parent === null || folders.has(parent))) {
                await tx.styles.moveRow(row, { parent, index: place.index });
            }

            if (place.pin === "top" || place.pin === "bottom") {
                await tx.styles.pinRow(row, place.pin);
            }

            if (place.locked === true) {
                await tx.styles.lockRow(row, true);
            }
        });
    }
}

/**
 * Arrange the stack by `order` (spec 8.2 rule 9): the layers it names, in its order, bottom first;
 * every layer it does not name above them, in its relative place. With no style section in the
 * open, `order` arranges only the view's own layers, which stay above the rest.
 * @param r - The reader.
 * @param order - The order.
 * @param own - The session ids of the layers this section added.
 */
async function readOrder(r: Reader, order: readonly unknown[], own: readonly string[]): Promise<void> {
    const { tx, session } = r.context;
    // The project's floor (its base look, the bottom row that selects everything) stays at the
    // bottom unless the order names it.
    const listed = tx.styles.list();
    const floor = floorLayerIds(listed);
    const ordered = new Set(order.filter((id) => typeof id === "string"));
    const movable = listed
        .filter((layer) => !layer.locked && (r.context.other("style") !== undefined || own.includes(layer.id)))
        .filter((layer) => !floor.has(layer.id) || ordered.has(fileLayerId(session, layer.id)))
        .map((layer) => layer.id);
    const byFileId = new Map(movable.map((id) => [fileLayerId(session, id), id]));
    const named = order.flatMap((id) => {
        const layer = typeof id === "string" ? byFileId.get(id) : undefined;
        return layer === undefined ? [] : [layer];
    });
    const wanted = [...named, ...movable.filter((id) => !named.includes(id))];
    if (canonical(wanted) === canonical(movable)) {
        return;
    }

    // Each goes just below the first layer above all of them, so element-owned layers stay on top.
    const stack = tx.styles.list().map((layer) => layer.id);
    const last = Math.max(...movable.map((id) => stack.indexOf(id)));
    const anchor = stack[last + 1] ?? null;
    await attempt(r, "order", async () => {
        for (const id of wanted) {
            await tx.styles.move(id, anchor);
        }
    });
}

/**
 * Remember, for each member read, what the session now gives back, so an unchanged member is
 * written back as read.
 * @param r - The reader.
 * @param body - The body.
 */
function rememberRead(r: Reader, body: Readonly<JsonObject>): void {
    const { context, memory } = r;
    const fresh = freshBody(writerOf(context.session, r.refs, [], (id) => r.derived.has(id)));
    for (const name of MEMBERS) {
        if (body[name] === undefined) {
            continue;
        }

        // A migrated version 1 view's camera state is only read: a save writes the pose.
        const original = name === "views" ? withoutCameraState(body[name]) : body[name];
        if (HELD_ONLY.has(name)) {
            memory.heldOnly.set(name, original);
        }

        // A member read under a former name is written from the session, under current names.
        if (UPGRADABLE.has(name) && wasUpgraded(body)) {
            continue;
        }

        const now = withHeld(name, fresh, memory);
        memory.kept.set(name, { applied: canonical(now), original });
    }
}

/**
 * The saved views as a save writes them back: without a migrated version 1 view's `cameraState`.
 * @param views - The `views` member as read.
 * @returns The member.
 */
function withoutCameraState(views: unknown): unknown {
    return Array.isArray(views)
        ? views.map((view: unknown) => {
              if (!isObject(view)) {
                  return view;
              }

              const { cameraState: _state, ...rest } = view;
              return rest;
          })
        : views;
}

/**
 * Add back the computed columns a migrated version 1 file kept, each as its version 1 open adds it:
 * one the session refuses (its run did not come back) is reported and the open goes on.
 * @param r - The reader.
 * @param columns - The `derivedColumns` member, if any.
 */
async function readDerivedColumns(r: Reader, columns: unknown): Promise<void> {
    const { tx } = r.context;
    for (const [at, column] of (Array.isArray(columns) ? columns : []).entries()) {
        const { kind, name, expression, score } = isObject(column) ? column : {};
        const options = { kind: kind as "node" | "edge" };
        await attempt(r, `${DERIVED_COLUMNS}/${String(at)}`, () =>
            score === undefined
                ? tx.data.derive(name as string, expression as string, options)
                : tx.data.deriveScore(name as string, score as ScoreTerm[], options),
        );
    }
}

/**
 * Whether a migrated version 1 run is computed before the view's filter is in force: one saved
 * with `ranOn` and no `live`, whose scope holds as many elements now (no filter yet) as it held
 * when it ran, as its version 1 open computed it (spec 4.7 rule 5).
 * @param session - The session.
 * @param record - The run record.
 * @returns True to compute it first.
 */
function ranBeforeFilter(session: GraphSession, record: unknown): boolean {
    if (!isObject(record) || record.live !== undefined || !isObject(record.ranOn)) {
        return false;
    }

    // ponytail: only a default or keyword scope is counted; a set or node-list scope runs in order.
    const scope = record.defaultScope === true ? undefined : record.scope;
    if (scope !== undefined && typeof scope !== "string") {
        return false;
    }

    const now = sessionRunsOf(session).scopeCountOf(scope as ScopeInput as never);
    return now !== null && now.nodes === record.ranOn.nodes && now.edges === record.ranOn.edges;
}

/**
 * Put in force the filter, window and conditions a visibility holds, clearing each it does not.
 * @param r - The reader.
 * @param visibility - The visibility, its element references not yet mapped.
 * @param pointer - Its pointer.
 */
async function filterInForce(r: Reader, visibility: JsonObject, pointer: string): Promise<void> {
    const api = r.context.tx.visibility as SessionVisibilityApi;
    const read = mapRefs(visibility, r.mapper, pointer) as JsonObject;
    const filter = filterIn(read.filter);
    if (filter !== null || api.filter !== null) {
        await api.set(filter);
    }

    if (isObject(read.window)) {
        await api.restoreWindow(read.window as unknown as TimeWindow);
    } else if (api.window !== null) {
        await api.setWindow(null);
    }

    const conditions = Array.isArray(read.conditions) ? read.conditions : [];
    if (conditions.length > 0 || api.conditions.length > 0) {
        await api.restoreConditions(conditions as never);
    }
}

/**
 * Put in force what a migrated version 1 run's live keywords stood for when it ran (`live`), so it
 * is computed under the same; a failure is reported and the run is computed under what is in force.
 * @param r - The reader.
 * @param record - The run record.
 * @param at - Its index in `runs`.
 * @returns Whether the filter was moved.
 */
async function underLive(r: Reader, record: unknown, at: number): Promise<boolean> {
    const live = isObject(record) && isObject(record.live) ? record.live : undefined;
    if (live === undefined) {
        return false;
    }

    const pointer = `${r.section.pointer}/runs/${at}/live`;
    if (isObject(live.visible)) {
        await attempt(r, `runs/${at}/live/visible`, () =>
            filterInForce(r, live.visible as JsonObject, `${pointer}/visible`),
        );
    }

    if (Array.isArray(live.selection)) {
        // A node no longer in the graph is left out unreported, as a version 1 open leaves it out.
        const nodes = live.selection.flatMap((ref: unknown) => {
            const id = r.refs.node(ref);
            return id === undefined ? [] : [id];
        });
        await attempt(r, `runs/${at}/live/selection`, () => r.context.tx.selection.apply({ nodes: nodes, edges: [] }));
    }

    return isObject(live.visible);
}

/**
 * Rerun or restore the runs, each with a migrated version 1 run's `live` in force, then the view's
 * own filter again when one moved it.
 * @param r - The reader.
 * @param runs - The run records, with their index in `runs`.
 * @param body - The body.
 */
async function readLiveRuns(
    r: Reader,
    runs: readonly (readonly [unknown, number])[],
    body: Readonly<JsonObject>,
): Promise<void> {
    let filterMoved = false;
    for (const [record, at] of runs) {
        filterMoved = (await underLive(r, record, at)) || filterMoved;
        await readRun(r, record, at);
    }

    if (filterMoved) {
        // The view's own filter, which a run's `live` moved, is back once every run is.
        await attempt(r, "visibility", () =>
            filterInForce(r, isObject(body.visibility) ? body.visibility : {}, `${r.section.pointer}/visibility`),
        );
    }
}

/**
 * Create a set that waited for the runs and the collapses; one the session refuses is reported,
 * a migrated version 1 file's as its version 1 open reported it.
 * @param r - The reader.
 * @param set - The set.
 * @param at - Its index in `sets`.
 */
function createLateSet(r: Reader, set: JsonObject, at: number): void {
    try {
        createSet(r, set, at);
    } catch (error) {
        if (isGraphtyError(error) && isObject(r.context.other("data")?.body[VERSION_1_SOURCES])) {
            const { reason } = error.details;
            r.context.problems.push({
                code: error.code,
                params: { slice: "sets", id: String(set.id), ...(typeof reason === "string" ? { reason } : {}) },
            });
            return;
        }

        refused(r, error, `sets/${at}`);
    }
}

/**
 * Apply a view section.
 * @param section - The section.
 * @param context - The open.
 */
async function readView(section: ReadSection, context: ReadContext): Promise<void> {
    const memory = resetMemory(context.session);
    const sets = new Map<string, string>();
    const refs = context.refs();
    const r: Reader = {
        section,
        context,
        memory,
        sets,
        refs,
        mapper: readMapper(context, sets, refs),
        derived: new Set(),
    };
    const { body } = section;
    const savedSets = (Array.isArray(body.sets) ? body.sets : []).flatMap((set: unknown, at) =>
        isObject(set) && !refusedHolder(r, set.definition, `${section.pointer}/sets/${at}/definition`)
            ? [[set, at] as const]
            : [],
    );
    const waiting = createSets(r, savedSets);
    await readPinned(r, body);
    // A migrated version 1 run that ran before the filter is computed before it is in force.
    const runs = (Array.isArray(body.runs) ? body.runs : []).map((record: unknown, at) => [record, at] as const);
    const before = runs.filter(([record]) => ranBeforeFilter(context.session, record));
    for (const [record, at] of before) {
        await readRun(r, record, at);
    }

    if (isObject(body.visibility)) {
        await readVisibility(r, body.visibility);
    }

    await readCameraAndSettings(r, body);
    if (isObject(body.layout)) {
        await readLayout(r, body.layout);
    }

    await readLiveRuns(
        r,
        runs.filter((each) => !before.includes(each)),
        body,
    );

    // After the runs, whose results a computed column may read.
    await readDerivedColumns(r, body[DERIVED_COLUMNS]);

    // A set naming an edge added to a collapse waits for the collapse to be made again.
    const late = createSets(r, waiting);
    if (Array.isArray(body.groups)) {
        await readGroups(r, body.groups);
    }

    for (const [set, at] of late) {
        createLateSet(r, set, at);
    }

    await readSelection(r, body);

    const own = Array.isArray(body.layers) ? await readLayers(r, body.layers) : [];
    if (Array.isArray(body.order)) {
        await readOrder(r, body.order, own);
    }

    if (Array.isArray(body.layers)) {
        await readPlaces(r, body.layers);
    }

    rememberRead(r, body);
}

/** The `graphty-view` section, version 1. */
export const viewCodec: SectionCodec = {
    section: "view",
    version: 1,
    reads: [1],
    bound: true,
    members: [...MEMBERS, DERIVED_COLUMNS],
    write(context: WriteContext) {
        const memory = memoryOf(context.session);
        const fresh = freshBody(
            writerOf(context.session, context.refs(), context.problems, (id) => context.isDerived(id)),
        );
        return Promise.resolve({ body: keptBody(fresh, memory) });
    },
    read: readView,
    standsAsRead(section) {
        return !wasUpgraded(section.body);
    },
};
