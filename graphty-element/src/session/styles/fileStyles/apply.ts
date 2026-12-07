/**
 * @file A file's styles applied by the load that read the file, inside its `data.import` step: the
 * per-element values the layers read written onto the loaded elements as ordinary data columns
 * (`data.apply`), the layers checked one by one and added above the element's base layers (the
 * elements the file hides among them, drawn hidden by a layer and never filtered out of the graph), the background
 * to the configuration and the
 * annotations through `annotations.set`, each through the same command any caller uses. Nothing it
 * writes records that a load wrote it: once loaded, the columns and layers are like any others. One
 * load is one undo step, and redo puts all of it back without reading the file again.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import type { GraphSnapshot } from "@graphty/graph-format";
import type { RequestedLayout } from "@graphty/graph-io";
import {
    type ExtractedStyles,
    type GraphAnnotation,
    readAnnotations,
    readImageAnnotations,
    statesStyles,
} from "@graphty/graph-io/styles";

import type { Channel, EdgeId, LayerId, LayerSpec, NodeId, Path } from "../../../catalog/types";
import type { LoadReport } from "../../../data/report";
import {
    COLUMNS_VALUE,
    type ColumnSettings,
    type DataImportCommand,
    declarationKey,
    NO_COLUMN_SETTINGS,
} from "../../commands/data";
import type { UndoableContext } from "../../project/Dispatcher";
import type { TimeField } from "../../time/TimeApi";
import type { GraphFraming } from "../../types";
import { channelDescriptor } from "../channels";
import { floorLayerIds } from "../defaultLook";
import type { CompiledLayer, LayerProblem } from "../Layer";
import { quotePath } from "../predicate";
import { FILE_STYLE_TRANSLATION_ISSUE } from "./codes";
import { dataPaths, elementIdsOf, type ReaderColumnPath } from "./columns";
import { lookColumnName } from "./oldLooks";
import {
    carriedColumnOf,
    type FileStyleNote,
    type FileStyleOptions,
    type StyleScalar,
    translateFileStyles,
} from "./translate";

/** A file's styles, as the data source that read the file gives them. */
export interface FileStylesRead {
    /** The styles. */
    readonly extracted: ExtractedStyles;
    /** The graph the import built, which the styles' element indexes refer to. */
    readonly snapshot: GraphSnapshot;
    /** Where the reader put each column on its records. */
    readonly path: ReaderColumnPath;
    /**
     * How many of the styles' px lengths one unit of the file's stored positions is, when the
     * positions are in another known unit (Graphviz input inches: 72); absent when they share it.
     */
    readonly positionPxPerUnit?: number;
    /**
     * What the format draws beside the graph that its importer reads (`importer.annotations()`: DOT's root graph
     * label), in the same convention as the annotations a file keeps in a column; absent when it draws none.
     */
    readonly annotations?: readonly GraphAnnotation[];
    /** Whether the file stored a usable position for any node; absent counts as none. */
    readonly positionsStored?: boolean;
    /**
     * How many CSS px in from the canvas's shorter side the file's node centers are framed, when the file states
     * that its stored positions are fitted to the canvas; absent when it states none.
     */
    readonly framingPadding?: number;
    /**
     * The box of stored positions the file's own viewer fits to its canvas whatever the nodes' extent (Pajek's 0..1
     * square), in the unit of the stored positions; absent when it fits the nodes.
     */
    readonly framingBox?: { readonly min: readonly [number, number]; readonly max: readonly [number, number] };
}

/** What a data source gives a load about the styles of what it read. */
export interface FileStyleSource {
    /** The styles of what it read, read on demand; null when the file carries none. */
    readonly fileStyles: (options?: {
        readonly toolDefaults?: boolean;
        readonly viewport?: { readonly width: number; readonly height: number } | null;
        readonly signal?: AbortSignal;
    }) => Promise<FileStylesRead | null>;
}

/**
 * The data source that read a draft's held rows, by the rows: kept beside the import command
 * rather than in it, so the command stays plain data.
 */
export const HELD_READERS = new WeakMap<
    object,
    Partial<FileStyleSource> & {
        /** The file's graph-level attributes, as the source read them. */
        readonly declaredGraphValues?: Readonly<Record<string, unknown>> | null;
        /** The layout the data asks for, as the source read it. */
        readonly requestedLayout?: RequestedLayout | null;
        /** The time field the file declares, as the source read it. */
        readonly declaredTime?: TimeField | null;
    }
>();

/** What a load leaves for the step that applies its styles. */
export interface ImportOutcome {
    /** The data source the records came from, when it can say what styles it read. */
    readonly reader: (Partial<FileStyleSource> & { readonly declaredTime?: TimeField | null }) | null;
    /** The id each edge record of the load became, in record order; null for one that made no edge. */
    readonly edgeIds: readonly (EdgeId | null)[];
    /** The report the load sealed. */
    readonly report: LoadReport;
    /**
     * The id the graph holds a node under, for an id it may spell the other way.
     * @param id - The id.
     * @returns The held id, or undefined.
     */
    heldNode(id: NodeId): NodeId | undefined;
}

/**
 * What a load says about the styles it applied.
 */
export interface LoadStyleReport {
    /** The layers the file's styles made, bottom first. */
    readonly layers: readonly LayerId[];
    /** What reading and translating the file's styles met, as codes and facts. */
    readonly notes: readonly FileStyleNote[];
    /**
     * The scene units one unit of the file's lengths was drawn as: the ONE factor node sizes, borders, edge widths,
     * label sizes (unless `labelSizes: "file"`) and the file's stored positions took, so the drawing keeps the file's
     * proportions. 1 when the load kept the file's numbers (`lengths: "file"`, or lengths already in the drawing's
     * units). Absent when no file styles were read.
     */
    readonly lengthScale?: number;
}

/**
 * The choice of styles an import carries, or reads from its source's options.
 * @param command - The import.
 * @returns Whether to draw the file's styles, and how.
 */
function choiceOf(command: DataImportCommand): {
    readonly styles: "file" | "none";
    readonly options: FileStyleOptions;
} {
    const config = command.source.config ?? {};
    const styles = asksFileStyles(command) ? "file" : "none";
    const fromConfig =
        typeof config.styleOptions === "object" && config.styleOptions !== null
            ? (config.styleOptions as FileStyleOptions)
            : {};
    return { styles, options: command.styleOptions ?? fromConfig };
}

/**
 * Whether an import draws the file's styles, by its own `styles` or its source's: it does unless
 * one of them is `"none"`.
 * @param command - The import, or its parts.
 * @param command.styles - Its own choice.
 * @param command.source - Its source, whose options may carry the choice.
 * @param command.source.config - The source's options.
 * @returns True when it draws them, as it does by default.
 */
export function asksFileStyles(command: {
    readonly styles?: "file" | "none";
    readonly source: { readonly config?: Readonly<Record<string, unknown>> };
}): boolean {
    return (command.styles ?? (command.source.config?.styles === "none" ? "none" : "file")) === "file";
}

/**
 * What every node and edge is painted with before any loaded layer: the floor (the bottom row that
 * selects everything), per kind.
 * @param stack - The layer stack.
 * @returns The default values.
 */
function elementDefaultsOf(
    stack: readonly CompiledLayer[],
): Record<"node" | "edge", Partial<Record<Channel, unknown>>> {
    const out: Record<"node" | "edge", Partial<Record<Channel, unknown>>> = { node: {}, edge: {} };
    const floor = floorLayerIds(stack.map((entry) => entry.layer));
    for (const { layer } of stack) {
        if (floor.has(layer.id) && layer.enabled && layer.target !== undefined) {
            Object.assign(out[layer.target], layer.set ?? {});
        }
    }

    return out;
}

/**
 * Apply the styles of the file an import read, inside the import's step.
 * @param command - The import.
 * @param outcome - What the load left.
 * @param ctx - The import's context.
 * @returns `sceneScale`, the scene units one unit of the file's lengths was drawn as, which the file's stored
 *     positions take too (1 when the load keeps file lengths), null when no file styles were drawn, the file gives
 *     no length to scale by, or the load merged into a graph whose positions are in another unit; and `layout`, the
 *     layout the drawn styles ask for ({@link spacedLayout}), or null.
 */
export async function applyFileStyles(
    command: DataImportCommand,
    outcome: ImportOutcome | null,
    ctx: UndoableContext,
): Promise<{ readonly sceneScale: number | null; readonly layout: RequestedLayout | null }> {
    const { styles, options } = choiceOf(command);
    const loaded = outcome !== null && command.measure === undefined;
    const replacing = loaded && command.mode !== "merge";
    // A fixed box frames the stored positions of the file that set it: a replacing load that does not frame as its
    // file does drops it, so the new graph is not framed by the last file's box.
    const framing = ctx.services.config?.().framing;
    if (replacing && framing?.box !== undefined && (styles !== "file" || options.framing !== "file")) {
        const { extent, padding } = framing;
        await ctx.inline({
            op: "config.set",
            values: { framing: { extent, ...(padding === undefined ? {} : { padding }) } },
        });
    }

    if (!loaded || styles !== "file") {
        return { sceneScale: null, layout: null };
    }

    const read =
        (await outcome.reader?.fileStyles?.({
            ...(options.toolDefaults === undefined ? {} : { toolDefaults: options.toolDefaults }),
            viewport: ctx.services.viewport?.() ?? null,
            signal: ctx.signal,
        })) ?? null;
    ctx.signal.throwIfAborted();
    const notes: FileStyleNote[] = [];
    const layers: LayerId[] = [];
    let sceneScale: number | null = null;
    let lengthScale: number | undefined;
    if (read !== null) {
        const applied = await applyRead(command, outcome, read, options, ctx, replacing);
        layers.push(...applied.layers);
        notes.push(...applied.notes);
        sceneScale = replacing ? applied.sceneScale : null;
        ({ lengthScale } = applied);
    }

    // The file states that its node centers are fitted into the canvas: framed the same, the drawing fills the canvas
    // as the file's own viewer does. A file whose viewer fits a fixed box (Pajek's 0..1 square) has that box framed,
    // edge to edge, in the unit its stored positions are drawn in. A file that states neither returns to the element's
    // own framing.
    if (options.framing === "file" && replacing) {
        await ctx.inline({ op: "config.set", values: { framing: fileFraming(read, sceneScale ?? 1) } });
    }

    const report: LoadReport = Object.freeze({
        ...outcome.report,
        styles: Object.freeze({
            layers: Object.freeze(layers),
            notes: Object.freeze(notes),
            ...(lengthScale === undefined ? {} : { lengthScale }),
        }),
    });
    ctx.services.data?.values?.({ importReport: report }, ctx.draft);
    return { sceneScale, layout: spacedLayout(read, sceneScale) };
}

/**
 * The layout that spaces a file that places no node as its program does: the element's force layout, flat as the
 * program's drawing is, keeping the clear gap the program leaves between its nodes (graph-io's `lengths.gap`: OGDF's
 * energy layout keeps 20 between the circles round two nodes), in scene units, as its `nodeGap`, so no two nodes are
 * drawn over each other in a 2D or a 3D view, and setting the connected components in rows (`packComponents`) when
 * the program does (graph-io's `lengths.packComponents`: Cytoscape desktop).
 * @param read - The file's styles, or null.
 * @param sceneScale - The scene units one unit of the file's lengths was drawn as, or null.
 * @returns The layout, or null when the file states neither, places its nodes or its lengths were not scaled.
 */
function spacedLayout(read: FileStylesRead | null, sceneScale: number | null): RequestedLayout | null {
    const lengths = read?.extracted.styles.lengths;
    const gap = lengths?.gap;
    const packComponents = lengths?.packComponents === true;
    if (
        read === null ||
        read.positionsStored === true ||
        sceneScale === null ||
        (gap === undefined && !packComponents)
    ) {
        return null;
    }

    return Object.freeze({
        layout: "force",
        options: Object.freeze({
            dim: 2,
            ...(gap === undefined ? {} : { nodeGap: gap * sceneScale }),
            ...(packComponents ? { packComponents } : {}),
        }),
    });
}

/**
 * How a file's own viewer frames it, as the project setting `framing`.
 * @param read - The file's styles, or null.
 * @param k - The scene units one unit of the stored positions is drawn as.
 * @returns The framing, or undefined for the element's own.
 */
function fileFraming(read: FileStylesRead | null, k: number): GraphFraming | undefined {
    const padding = read?.framingPadding;
    const box = read?.framingBox;
    // The program's largest fit zoom, per one of the file's lengths, is per scene unit 1 / k as much (yEd: 100 percent)
    const stated = read?.extracted.styles.lengths?.maxZoom;
    const zoom = stated === undefined ? {} : { maxZoom: stated / k };
    if (box === undefined) {
        if (padding === undefined) {
            return stated === undefined ? undefined : { extent: "drawn", ...zoom };
        }
        return { extent: "centers", padding, ...zoom };
    }

    // ponytail: the fixed layout's scale only; a positionScale the reader set is not applied to the box
    return {
        extent: "centers",
        padding: padding ?? 0,
        box: { min: [box.min[0] * k, box.min[1] * k], max: [box.max[0] * k, box.max[1] * k] },
        ...zoom,
    };
}

/**
 * A layer whose refusal comes only from constants it sets, with each such value repaired as the element would draw a
 * single bad value read per element: a number outside its channel's range drawn at the nearest end of it, any other
 * refused value left out. Each repair adds a note naming the channel and the file's value.
 * @param spec - The refused layer.
 * @param errors - Why the element refused it.
 * @returns The repaired layer and its notes, or null when something other than a set value was refused.
 */
function repairSetValues(
    spec: LayerSpec,
    errors: readonly LayerProblem[],
): { spec: LayerSpec; notes: FileStyleNote[] } | null {
    const set = new Map<string, unknown>(Object.entries(spec.set ?? {}));
    const notes: FileStyleNote[] = [];
    for (const error of errors) {
        const channel = [...set.keys()].find(
            (key) => error.path === `set.${key}` || error.path?.startsWith(`set.${key}.`) === true,
        );
        if (channel === undefined) {
            return null;
        }

        const value = set.get(channel);
        const descriptor = channelDescriptor(channel);
        const params = { property: channel, target: spec.target ?? null, count: 1, samples: [String(value)] };
        if (error.code === "E_OPTION_RANGE" && typeof value === "number" && descriptor?.accepts === "number") {
            set.set(
                channel,
                Math.min(
                    descriptor.max ?? Number.POSITIVE_INFINITY,
                    Math.max(descriptor.min ?? Number.NEGATIVE_INFINITY, value),
                ),
            );
            notes.push({ code: FILE_STYLE_TRANSLATION_ISSUE.DRAWN_NEAREST, params });
        } else {
            set.delete(channel);
            notes.push({ code: FILE_STYLE_TRANSLATION_ISSUE.NO_COUNTERPART, params });
        }
    }

    return notes.length === 0 ? null : { spec: { ...spec, set: Object.fromEntries(set) }, notes };
}

/**
 * The layers the element accepts, each checked one by one, so a layer the element refuses is left out
 * and the rest apply. A refused layer, or one applied by its fallback, adds a note.
 * @param layers - The translated layers.
 * @param service - The element's style service.
 * @param notes - The load's notes; added to.
 * @returns The specs to apply.
 */
function acceptedLayers(
    layers: ReturnType<typeof translateFileStyles>["layers"],
    service: UndoableContext["services"]["styles"],
    notes: FileStyleNote[],
): LayerSpec[] {
    const accepted: LayerSpec[] = [];
    for (const layer of layers) {
        const candidates = [[layer.spec], ...(layer.fallback === undefined ? [] : [layer.fallback])];
        let usable = candidates.find((specs) => specs.every((spec) => service?.validate?.(spec).ok ?? true));
        if (usable === undefined) {
            // One bad constant must not take the rest of the layer with it (#8422): repair just that value.
            const repaired = repairSetValues(layer.spec, service?.validate?.(layer.spec).errors ?? []);
            if (repaired !== null && (service?.validate?.(repaired.spec).ok ?? true)) {
                notes.push(...repaired.notes);
                usable = [repaired.spec];
            }
        }

        if (usable === undefined) {
            notes.push({
                code: FILE_STYLE_TRANSLATION_ISSUE.LAYER_REFUSED,
                params: { property: layer.spec.name, target: layer.spec.target ?? null, count: 1, samples: [] },
            });
            continue;
        }

        if (usable !== candidates[0] && candidates.includes(usable)) {
            notes.push({
                code: FILE_STYLE_TRANSLATION_ISSUE.LAYER_SPEC_IGNORED,
                params: {
                    property: layer.spec.name,
                    target: layer.spec.target ?? null,
                    count: 1,
                    samples: [],
                    reason: "REFUSED",
                },
            });
        }

        accepted.push(...usable);
    }
    return accepted;
}

/**
 * Add a file's accepted layers above the element's base layers, and name them in the load's report in the same turn as
 * the write that puts them in the stack.
 * @param accepted - The layers.
 * @param report - The report the load sealed.
 * @param notes - The load's notes so far.
 * @param ctx - The import's context.
 * @returns The layers made, applied then unbound.
 */
async function addLayers(
    accepted: readonly LayerSpec[],
    report: LoadReport,
    notes: readonly FileStyleNote[],
    ctx: UndoableContext,
): Promise<LayerId[]> {
    const before = new Set(ctx.state.styles.map(({ layer }) => layer.id));
    const applying = ctx.inline({
        op: "style.template",
        document: { version: 1, layers: accepted },
        at: "aboveBase",
    });
    // The report names the file's layers in the same turn as the write that puts them in the stack (#11051): an
    // inline command writes the stack before it returns, but its promise settles only after the pass that
    // publishes the new layers (`style:changed`, `project:derived`), so a report written after the await is
    // read late by every listener of those events. applyFileStyles writes the full report at the end.
    const added = ctx.state.styles.filter(({ layer }) => !before.has(layer.id)).map(({ layer }) => layer.id);
    if (added.length > 0) {
        ctx.services.data?.values?.(
            {
                importReport: Object.freeze({
                    ...report,
                    styles: Object.freeze({ layers: Object.freeze(added), notes: Object.freeze([...notes]) }),
                }),
            },
            ctx.draft,
        );
    }
    const value = (await applying) as
        { result?: { applied?: readonly LayerId[]; unbound?: readonly { layerId: LayerId }[] } } | undefined;
    return [...(value?.result?.applied ?? []), ...(value?.result?.unbound ?? []).map((entry) => entry.layerId)];
}

/**
 * Translate and apply one file's styles.
 * @param command - The import.
 * @param outcome - What the load left.
 * @param read - The file's styles.
 * @param options - The load's choices.
 * @param ctx - The import's context.
 * @param replacing - Whether the load replaced the graph.
 * @returns The layers made, the notes and the scene units one file unit was drawn as.
 */
async function applyRead(
    command: DataImportCommand,
    outcome: ImportOutcome,
    read: FileStylesRead,
    options: FileStyleOptions,
    ctx: UndoableContext,
    replacing: boolean,
): Promise<LoadStyleReport & { readonly sceneScale: number | null }> {
    const ids = elementIdsOf(read.snapshot, outcome.edgeIds, (id) => outcome.heldNode(id));
    const dataPath = dataPaths(read.path);
    const columnPath = columnNamer(
        command.source.type ?? "file",
        ids,
        ctx,
        (kind, key) => {
            const carried = carriedColumnOf(key);
            return carried === null ? null : (dataPath(kind, carried)?.slice(DATA_PREFIX.length) ?? null);
        },
        replacing,
    );
    const translation = translateFileStyles({
        extracted: read.extracted,
        snapshot: read.snapshot,
        columnPath,
        options,
        dataPath,
        elementDefaults: elementDefaultsOf(ctx.state.styles),
        positionsStored: read.positionsStored === true,
    });
    const notes = [...translation.notes];
    // A file that states no style of its own adds no layers: its program's defaults alone are not the file's styles
    // (issue #9298). Its stored positions' scale, framing, background and annotations still apply.
    const accepted = statesStyles(read.extracted) ? acceptedLayers(translation.layers, ctx.services.styles, notes) : [];

    // The values, written onto the elements the element holds as ordinary data columns: only those a layer reads,
    // so a value a layer the file rebuilt no longer reads leaves no column behind.
    const reads = readsOf(accepted);
    const valueColumns: string[] = [];
    for (const kind of ["node", "edge"] as const) {
        const used = new Map([...translation.columns[kind]].filter(([key]) => reads(columnPath(kind, key))));
        valueColumns.push(...valueColumnKeys(kind, used.keys(), columnPath));
        const rows = rowsOf(
            used,
            ids[kind],
            (key) => columnPath(kind, key),
            kind === "node" ? ctx.state.graph.nodes : ctx.state.graph.edges,
        );
        if (rows.length > 0) {
            await ctx.inline({ op: "data.apply", mutation: { kind: "update-rows", target: kind, rows } });
        }
    }

    if (options.valueColumns === "hidden") {
        await hideColumns(ctx, valueColumns);
    }

    const layers = accepted.length === 0 ? [] : await addLayers(accepted, outcome.report, notes, ctx);

    // graph-io gives the background as a color it read; a refusal is a defect, reported with its own code.
    if (translation.background !== null) {
        await ctx.inline({
            op: "config.set",
            values: { background: { backgroundType: "color", color: translation.background } },
        });
    }

    // The file turns the whole drawing (Graphviz's rotate=90 and landscape): the 2D view turns, labels and all.
    if (translation.rotation !== null) {
        await ctx.inline({ op: "config.set", values: { viewRotation: translation.rotation } });
    }

    // The stored positions take the styles' unit, so they are drawn at the file's proportions. Where
    // the lengths are kept as the file has them (it sizes nothing, or the load keeps file lengths),
    // they are drawn in that unit too; lengths already in the drawing's units hold positions in those units.
    // A load that keeps file lengths draws one file unit as one scene unit, which a Graphviz layout
    // needs to know (a DOT file's point is then a scene unit, 72 to Graphviz's inch).
    const inScene = read.extracted.styles.lengths?.units === "scene";
    const fileUnit = options.lengths === "file" ? 1 : null;
    const keptScale = inScene ? null : (read.positionPxPerUnit ?? fileUnit);
    const sceneScale =
        translation.sceneScale === null ? keptScale : translation.sceneScale * (read.positionPxPerUnit ?? 1);
    // The file's annotations, drawn at the scale of its stored positions so they stay beside the
    // nodes they annotate. ponytail: a merging load keeps the graph's earlier annotations only.
    const annotations = [
        ...readAnnotations(read.snapshot).annotations,
        ...readImageAnnotations(read.snapshot),
        ...(read.annotations ?? []),
    ];
    if (replacing && annotations.length > 0) {
        await ctx.inline({ op: "annotations.set", annotations, scale: sceneScale ?? 1 });
    }

    return { layers, notes, sceneScale, lengthScale: translation.sceneScale ?? 1 };
}

/**
 * The column keys (`<kind>:<name>`) of the style values a kind's layers read: a copy of the file's own data column
 * goes back into that column, so it is the file's data, not a style value, and is left out.
 * @param kind - Nodes or edges.
 * @param keys - The translation's keys the layers read.
 * @param columnPath - The `data.` path each key lands at.
 * @returns The column keys.
 */
function valueColumnKeys(
    kind: "node" | "edge",
    keys: Iterable<string>,
    columnPath: (kind: "node" | "edge", key: string) => Path,
): string[] {
    return [...keys]
        .filter((key) => carriedColumnOf(key) === null)
        .map((key) => declarationKey({ kind, name: columnPath(kind, key).slice(DATA_PREFIX.length) }));
}

/**
 * Hide columns, inside the load's step, as `session.data.setHidden` hides them.
 * @param ctx - The import's context.
 * @param columns - The column keys (`<kind>:<name>`).
 */
async function hideColumns(ctx: UndoableContext, columns: readonly string[]): Promise<void> {
    if (columns.length === 0) {
        return;
    }

    const settings = (ctx.state.graph.values.get(COLUMNS_VALUE) as ColumnSettings | undefined) ?? NO_COLUMN_SETTINGS;
    const hidden = [...new Set([...settings.hidden, ...columns])];
    await ctx.inline({ op: "data.columns", settings: { ...settings, hidden } });
}

/** The prefix of a path reading a record's attribute. */
const DATA_PREFIX = "data.";

/**
 * Whether any of the layers reads a path, in a binding, a selector or an expression.
 * @param specs - The layers.
 * @returns For a `data.` path, true when a layer reads it.
 */
function readsOf(specs: readonly LayerSpec[]): (path: Path) => boolean {
    const texts: string[] = [];
    JSON.stringify(specs, (_key, value: unknown) => {
        if (typeof value === "string") {
            texts.push(value);
        }

        return value;
    });
    // A spelling read whole: not the start of a longer name (`data.a` in `data.ab`).
    const readsWhole = (text: string, spelling: string): boolean => {
        for (let at = text.indexOf(spelling); at !== -1; at = text.indexOf(spelling, at + 1)) {
            if (!/\w/.test(text.charAt(at + spelling.length))) {
                return true;
            }
        }

        return false;
    };
    return (path) => {
        const spellings = [path, quotePath(path)];
        return texts.some((text) => spellings.some((spelling) => readsWhole(text, spelling)));
    };
}

/**
 * The record keys the element reads as the graph's structure rather than as data, per kind: an
 * edge's ends, its own direction and its capacity (`resolveEdgeDirected`, `resolveEdgeCapacity`).
 * A load's values never land under one, so they never change the graph they style.
 */
const STRUCTURE_KEYS: Readonly<Record<"node" | "edge", ReadonlySet<string>>> = {
    node: new Set(["id"]),
    edge: new Set(["id", "source", "target", "directed", "type", "capacity", "value"]),
};

/**
 * Names the data columns a load's values land in, each once: the key with every character but a
 * letter, a digit or an underscore written as an underscore (a dot in a path would nest, and every
 * format spells such a name back unchanged); a copy graph-io carries of a data column a format
 * could not keep is written back into the column it copies, on the load's own elements, so the
 * column holds its values exactly as they were written. Any other name a record or a layer already uses
 * becomes `<name> (<source id>)`, so a load never writes over other data or feeds an existing
 * layer, unless the load's own elements already hold these values under it as a file spells them
 * (a file graphty wrote carries its columns; a format with no booleans holds `1`), which the load
 * then writes back exactly. Loading the same file into an empty graph names the same columns every
 * time.
 * @param sourceId - The id of the data source that read the file.
 * @param ids - The element's id of each element index of the load, per kind.
 * @param ctx - The import's context, read once the load's records are in.
 * @param carried - The record key of the data column a key copies, or null when it copies none.
 * @param replacing - Whether the load replaced the graph, so no earlier layer's reads take a name.
 * @returns For a kind and key, given its values by element index, the `data.` path.
 */
function columnNamer(
    sourceId: string,
    ids: Readonly<Record<"node" | "edge", readonly (NodeId | EdgeId | null | undefined)[]>>,
    ctx: UndoableContext,
    carried: (kind: "node" | "edge", key: string) => string | null,
    replacing: boolean,
): (kind: "node" | "edge", key: string, values?: readonly (StyleScalar | null)[]) => Path {
    const taken: Partial<Record<"node" | "edge", Set<string>>> = {};
    const named = new Map<string, Path>();
    const recordsOf = (kind: "node" | "edge"): ReadonlyMap<NodeId | EdgeId, Readonly<Record<string, unknown>>> =>
        kind === "node" ? ctx.state.graph.nodes : ctx.state.graph.edges;
    const takenOf = (kind: "node" | "edge"): Set<string> => {
        const existing = taken[kind];
        if (existing !== undefined) {
            return existing;
        }

        const names = new Set<string>(STRUCTURE_KEYS[kind]);
        for (const record of recordsOf(kind).values()) {
            for (const key of Object.keys(record)) {
                names.add(key);
            }
        }

        // A replacing load's names are free of the earlier layers' reads: no earlier record is left
        // to keep apart from, and an earlier layer reading a name the load writes reads it as it
        // would any column the new graph holds (the load then removes it if one the load added restates it).
        for (const entry of replacing ? [] : ctx.state.styles) {
            for (const path of entry.reads) {
                if (path.startsWith(DATA_PREFIX)) {
                    names.add(path.slice(DATA_PREFIX.length).split(".")[0]);
                }
            }
        }

        taken[kind] = names;
        return names;
    };
    const holds = (kind: "node" | "edge", name: string, values: readonly (StyleScalar | null)[]): boolean => {
        const records = recordsOf(kind);
        let any = false;
        for (let i = 0; i < values.length; i++) {
            const id = ids[kind][i];
            if (id === null || id === undefined) {
                continue;
            }

            const value = records.get(id)?.[name] ?? null;
            if (!sameValue(value, values[i])) {
                return false;
            }

            any ||= value !== null;
        }

        return any;
    };
    const path = (kind: "node" | "edge", key: string, values: readonly (StyleScalar | null)[] = []): Path => {
        const known = named.get(`${kind}:${key}`);
        if (known !== undefined) {
            return known;
        }

        const names = takenOf(kind);
        const copied = carried(kind, key);
        const base = copied ?? key.replaceAll(/\W/g, "_");
        // A copy of a data column is that column's own values as written: they go back into it.
        const name = lookColumnName(
            base,
            sourceId,
            (each) => copied === null && names.has(each) && !holds(kind, each, values),
        );

        const at = `${DATA_PREFIX}${name}`;
        names.add(name);
        named.set(`${kind}:${key}`, at);
        return at;
    };
    return path;
}

/**
 * Whether a record's value is a kept value as a file spells it back: the value itself, or its text, a
 * true or false as `1` or `0` (a format with no booleans).
 * @param held - The record's value.
 * @param kept - The kept value.
 * @returns True when they agree.
 */
function sameValue(held: unknown, kept: StyleScalar | null): boolean {
    if (held === kept) {
        return true;
    }

    if (kept === null || (typeof held !== "string" && typeof held !== "number" && typeof held !== "boolean")) {
        return false;
    }

    const text = String(held);
    return text === String(kept) || (typeof kept === "boolean" && text === (kept ? "1" : "0"));
}

/**
 * The row updates writing a kind's kept values onto the elements the element holds, where each has a value.
 * @param translated - The values per key, by element index.
 * @param ids - The element's id of each element index, null for one it does not hold.
 * @param pathOf - The `data.` path each key lands at.
 * @param records - The records of the kind, so a value an element already holds is not written again.
 * @returns One update per element whose value it does not hold yet: a value a file spelled another way
 *     (`1` for true) is written back exactly.
 */
function rowsOf(
    translated: ReadonlyMap<string, readonly (StyleScalar | null)[]>,
    ids: readonly (NodeId | EdgeId | null | undefined)[],
    pathOf: (key: string) => Path,
    records: ReadonlyMap<NodeId | EdgeId, Readonly<Record<string, unknown>>>,
): { id: NodeId | EdgeId; values: Record<string, StyleScalar> }[] {
    const rows = new Map<NodeId | EdgeId, Record<string, StyleScalar>>();
    for (const [key, values] of translated) {
        const name = pathOf(key).slice(DATA_PREFIX.length);
        values.forEach((value, i) => {
            const id = ids[i];
            if (value === null || id === null || id === undefined || records.get(id)?.[name] === value) {
                return;
            }

            const row = rows.get(id) ?? {};
            row[name] = value;
            rows.set(id, row);
        });
    }

    return [...rows].map(([id, values]) => ({ id, values }));
}
