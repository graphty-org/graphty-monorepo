/**
 * @file The only writer of project state: drafts, the patches they seal into, and applying a
 * patch forward or backward.
 *
 * A draft writes through to live state as it goes and records, for each key it writes, the key's
 * value just before its first write (its prior) and the value it last wrote (its next). Undo puts
 * the priors back and redo puts the nexts back, as the identical objects.
 *
 * Two drafts can be open at once. When one writes a key the other has already written, the key
 * is handed over: the later writer takes the earlier one's prior as its own, and the earlier one
 * drops the key. So each key is in exactly one open draft, a rollback never undoes somebody
 * else's later write, and undoing every step still returns to the state before all of them. See
 * design/undo/undo-design.md section 4.3, "Value slices hand the key over".
 *
 * This module covers the value slices. The op-log slices (`graph`, `pins`) have writers of their
 * own (`./graphOps.ts`), which write live state themselves and hand the draft an {@link OpLogEntry}
 * saying how to put the write back and do it again; the draft keeps those entries in order, and
 * undo, redo and rollback run them. The coordinates a `positions.set` writes are kept as a row
 * patch beside them (`./arrangement.ts`); the history, not the draft, restores them.
 */

import type { MeasurementDeclaration, RunId, SetId, StyleDocumentFont } from "../../catalog/types";
import { isPlainObject } from "../../utils/isPlainObject";
import type { ModelDefaults } from "../assets/AssetsApi";
import { retentionOf } from "../results/RunResult";
import { recordBytes } from "../sets/prepare";
import type { ElementSet } from "../sets/types";
import type { CompiledLayer } from "../styles/Layer";
import { ownRows, palettesOf } from "../styles/tree";
import type { SavedView } from "../types";
import { mergeRowPatches, type RowPatch, rowPatchBytes } from "./arrangement";
import type { TouchedIds } from "./graphOps";
import type { Counted } from "./History";
import type {
    LayoutChoice,
    NoteEntry,
    ProjectShaderEntry,
    ProjectState,
    RunEntry,
    SavedTour,
    VisibilityState,
} from "./state";
import { strictStateEnabled, strictViolation } from "./strict";

/** Stands for "the key had no value": a map key that was not there. */
export const ABSENT: unique symbol = Symbol("absent");

/** The slices a draft writes by value. */
type ValueSlice =
    | "config"
    | "layout"
    | "runs"
    | "styles"
    | "visibility"
    | "sets"
    | "views"
    | "viewOrder"
    | "tours"
    | "notes"
    | "attributes"
    | "valueLabels"
    | "shaders"
    | "modelDefaults"
    | "fonts";

/** One key a patch wrote: what it held before, and what the patch left in it. */
interface PatchEntry {
    readonly slice: ValueSlice;
    /** The key within the slice; "" for the whole-value slices `styles`, `layout`, `viewOrder` and `tours`. */
    readonly key: string;
    readonly prior: unknown;
    readonly next: unknown;
}

/** A slice a patch can touch, by value, as an op-log, or as coordinates. */
export type Slice = ValueSlice | "graph" | "pins" | "arrangement";

/**
 * One write to an op-log slice, recorded by the primitive that made it: live state already holds
 * the write, and this says how to undo and redo it on resolved values. An entry may still grow
 * while its draft is open (a chunked writer appends rows to it); it is never changed once sealed.
 */
export interface OpLogEntry {
    readonly slice: "graph" | "pins";
    /** Put the write back. `rollback` is true when the group never recorded it. */
    undo(rollback: boolean): void;
    /** Write it again, exactly as it was written. */
    redo(): void;
    /** What it retains, approximately, in bytes. */
    bytes(): number;
    /**
     * Report the node and edge ids it wrote, for the selection after an undo or a redo.
     * @param into - Where to report them.
     */
    touched(into: TouchedIds): void;
}

/** What a sealed draft recorded. Frozen. */
export interface Patch {
    readonly entries: readonly PatchEntry[];
    /** The op-log writes, in the order they were made. */
    readonly log: readonly OpLogEntry[];
    /** The rows `positions.set` wrote, or null. */
    readonly rows: RowPatch | null;
}

/**
 * Whether a patch recorded anything.
 * @param patch - The patch.
 * @returns True when it wrote a value key or an op-log entry.
 */
export function isEmptyPatch(patch: Patch): boolean {
    return patch.entries.length === 0 && patch.log.length === 0 && patch.rows === null;
}

/**
 * Whether two slice values are the same: equal primitives, the same object, or plain objects and
 * arrays whose members are the same. Anything else (a map, a typed array, a class instance) is the
 * same only when it is the same object.
 * @param left - One value.
 * @param right - The other.
 * @returns True when they are the same.
 */
function sameValue(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) {
        return true;
    }

    if (Array.isArray(left) && Array.isArray(right)) {
        return left.length === right.length && left.every((member, at) => sameValue(member, right[at]));
    }

    if (!isPlainObject(left) || !isPlainObject(right)) {
        return false;
    }

    const keys = Object.keys(left);
    return (
        keys.length === Object.keys(right).length &&
        keys.every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]))
    );
}

/**
 * Whether a patch entry wrote what was there already. A style stack is compared layer by layer,
 * as each layer is described, because compiling a layer again makes a new selector predicate.
 * @param entry - The entry.
 * @returns True when its next value is the same as its prior one.
 */
function wroteNothing(entry: PatchEntry): boolean {
    if (entry.slice !== "styles") {
        return sameValue(entry.prior, entry.next);
    }

    const prior = entry.prior as readonly CompiledLayer[];
    const next = entry.next as readonly CompiledLayer[];
    // The style tree rides on the stack: a tree verb changes it and no layer.
    return (
        prior.length === next.length &&
        prior.every((layer, at) => sameValue(layer.layer, next[at].layer)) &&
        sameValue(ownRows(prior), ownRows(next)) &&
        sameValue(palettesOf(prior), palettesOf(next))
    );
}

/**
 * A patch without the value entries that wrote what was there already, so a command that set
 * something to its current value records no step.
 * @param patch - The patch.
 * @returns It, or a copy without those entries.
 */
export function withoutNoOps(patch: Patch): Patch {
    const entries = patch.entries.filter((entry) => !wroteNothing(entry));
    return entries.length === patch.entries.length
        ? patch
        : Object.freeze({ ...patch, entries: Object.freeze(entries) });
}

/**
 * What a patch retains, for the history's byte budget.
 * @param patch - The patch.
 * @returns Bytes; value entries are held by reference and count nothing here.
 */
export function patchBytes(patch: Patch): number {
    return patch.log.reduce((sum, entry) => sum + entry.bytes(), patch.rows === null ? 0 : rowPatchBytes(patch.rows));
}

/**
 * Report the node and edge ids a patch touched: its op-log writes, the rows `positions.set` wrote,
 * and the node members of a fixed set it wrote or removed. Value slices name no element.
 * @param patch - The patch.
 * @param into - Where to report them.
 */
export function touchedBy(patch: Patch, into: TouchedIds): void {
    for (const entry of patch.log) {
        entry.touched(into);
    }

    for (const id of patch.rows?.ids ?? []) {
        into.node(id);
    }

    for (const entry of patch.entries) {
        if (entry.slice === "sets") {
            touchedBySet(entry, into);
        }
    }
}

/**
 * Report the node members of a fixed set a patch entry wrote or removed, prior then next.
 * @param entry - A `sets` entry of the patch.
 * @param into - Where to report them.
 */
function touchedBySet(entry: PatchEntry, into: TouchedIds): void {
    for (const record of [entry.prior, entry.next]) {
        // ponytail: only a fixed set names its node members; a rule or a path set would need
        // resolving here against a snapshot, and none of the history paths does that yet.
        const definition = record === ABSENT || record === undefined ? null : (record as ElementSet).definition;
        if (definition?.kind === "fixed") {
            for (const id of definition.nodes ?? []) {
                into.node(id);
            }
        }
    }
}

/**
 * What the run results and the kept sets a patch holds retain, counted once across the history:
 * each result's columns and caches, each id index that is not the resident snapshot's, and each
 * set record (design/undo/undo-design.md section 7).
 * @param patch - The patch.
 * @param token - The resident snapshot's graph token.
 * @param seen - Results and indexes already counted against an older step.
 * @param tokens - Where to add the graph token of every snapshot id index a result counted here
 *     reads through: only for those does whether the index costs anything depend on `token`.
 * @returns Bytes.
 */
export function patchCharge(patch: Patch, token: number, seen: Counted, tokens?: Set<number>): number {
    let bytes = 0;
    for (const entry of patch.entries) {
        for (const value of [entry.prior, entry.next]) {
            if (value === ABSENT || value === undefined) {
                continue;
            }

            if (entry.slice === "sets") {
                // A kept set's record, held by reference and shared by every step that has it: a
                // member edit keeps both whole records, 8 bytes a node member and the edge columns.
                bytes += once(value as object, seen, () => recordBytes(value as ElementSet));
            } else if (entry.slice === "notes") {
                // A note's record, held by reference and shared by every step that has it.
                bytes += once(value as object, seen, () => noteBytes((value as NoteEntry).note));
            } else if (entry.slice === "runs") {
                bytes += resultCharge((value as RunEntry).result, token, seen, tokens);
            }
        }
    }

    return bytes;
}

/**
 * What something held by reference costs the first time a charge pass meets it.
 * @param value - The thing.
 * @param seen - What the pass has counted.
 * @param bytes - What it costs.
 * @returns Its cost, or 0 when it was counted already.
 */
function once(value: object, seen: Counted, bytes: () => number): number {
    if (seen.has(value)) {
        return 0;
    }

    seen.add(value);
    return bytes();
}

/**
 * What a run result retains, the first time a charge pass meets it: its columns and caches, and
 * each id index it reads through that is not the resident snapshot's.
 * @param result - The result, if the run has one.
 * @param token - The resident snapshot's graph token.
 * @param seen - What the pass has counted.
 * @param tokens - Where to add the graph token of every snapshot id index the result reads through.
 * @returns Bytes.
 */
function resultCharge(
    result: RunEntry["result"] | undefined,
    token: number,
    seen: Counted,
    tokens?: Set<number>,
): number {
    if (result === undefined || seen.has(result)) {
        return 0;
    }

    seen.add(result);
    const retained = retentionOf(result);
    let { bytes } = retained;
    for (const index of retained.indexes) {
        if (index.token !== null) {
            tokens?.add(index.token);
        }

        if (index.token !== token) {
            bytes += once(index.index, seen, () => index.bytes);
        }
    }

    return bytes;
}

/** What each note record retains, measured once: its JSON in UTF-16, about what a string costs. */
const NOTE_BYTES = new WeakMap<object, number>();

/**
 * What a note record retains, approximately.
 * @param note - The record.
 * @returns Bytes.
 */
function noteBytes(note: object): number {
    let bytes = NOTE_BYTES.get(note);
    if (bytes === undefined) {
        bytes = 2 * JSON.stringify(note).length;
        NOTE_BYTES.set(note, bytes);
    }

    return bytes;
}

/** Writes one key of a keyed slice. */
interface KeyedWriter<K extends string, V> {
    set(key: K, value: V): void;
    delete(key: K): void;
}

/** An open draft: typed writers per value slice, and nothing else. */
export interface Draft {
    styles: readonly CompiledLayer[];
    layout: LayoutChoice | null;
    /** The saved views' names in project order, written whole. */
    viewOrder: readonly string[];
    /** The saved tours in project order, written whole. */
    tours: readonly SavedTour[];
    readonly config: KeyedWriter<string, unknown>;
    readonly runs: KeyedWriter<RunId, RunEntry>;
    readonly sets: KeyedWriter<SetId, ElementSet>;
    readonly views: KeyedWriter<string, SavedView>;
    readonly notes: KeyedWriter<string, NoteEntry>;
    readonly attributes: KeyedWriter<string, MeasurementDeclaration>;
    readonly valueLabels: KeyedWriter<string, string>;
    readonly shaders: KeyedWriter<string, ProjectShaderEntry>;
    readonly modelDefaults: KeyedWriter<string, ModelDefaults>;
    readonly fonts: KeyedWriter<string, StyleDocumentFont>;
    readonly visibility: {
        set<K extends keyof VisibilityState>(key: K, value: VisibilityState[K]): void;
    };
    /**
     * Keep an op-log write, made to live state already, so undo, redo and rollback can reach it.
     * @param entry - How to put it back and do it again.
     */
    log(entry: OpLogEntry): void;
    /**
     * Keep rows `positions.set` wrote to the lane already, merged with any the draft holds.
     * @param rows - The rows, with their prior and new values.
     */
    arrange(rows: RowPatch): void;
    /**
     * Whether it has changed anything yet: a value, an op-log write or arranged rows.
     * @returns True once it has.
     */
    written(): boolean;
    /** Close the draft and hand back what it recorded. */
    seal(): Patch;
    /**
     * Close the draft and put back every key it still holds, through `applyBackward`.
     * @returns What was reverted; no entries when nothing live changed.
     */
    rollback(): Patch;
    /**
     * Remember what the draft holds now.
     * @returns A function that puts back every key written since, releases the keys first written
     * since, and returns the slices it changed. Keys handed to another draft since are theirs.
     */
    checkpoint(): () => readonly Slice[];
}

/** Project state plus the drafts that write it. */
export interface ProjectStore {
    readonly state: ProjectState;
    open(): Draft;
    /** Redo: write every key's `next`. */
    applyForward(patch: Patch): void;
    /** Undo: write every key's `prior`. */
    applyBackward(patch: Patch): void;
}

/** A patch entry while its draft is open. */
interface OpenEntry {
    readonly slice: ValueSlice;
    readonly key: string;
    readonly prior: unknown;
    next: unknown;
}

/** What a key's entry held just before a change, for the checkpoints taken before it. */
interface JournalRecord {
    readonly id: string;
    /** Whether the draft held the key. */
    readonly had: boolean;
    /** Its `next` then, when it did. */
    readonly next: unknown;
}

/** The mutable side of one open draft. */
interface OpenDraft {
    readonly entries: Map<string, OpenEntry>;
    readonly log: OpLogEntry[];
    rows: RowPatch | null;
    closed: boolean;
    /**
     * What each key held before its first change after each checkpoint, oldest first; null until
     * the first checkpoint is taken. A checkpoint is a position in it, so taking one costs nothing
     * however many keys the draft holds, and a transaction of ten thousand members is not
     * quadratic in its own writes. A revert needs only the first record of each key after its
     * position, so a key gets one record per checkpoint at most, not one per write.
     *
     * Memory: the journal lives as long as the draft, because a checkpoint has no release and an
     * earlier checkpoint's revert may still need any record. It holds one value per key per
     * checkpoint the key was written after. A transaction whose every member rewrites a slice
     * kept as one value (`styles`, a `visibility` field) keeps every member's prior of it until
     * the transaction closes; snapshot checkpoints held each only while that member ran.
     */
    journal: JournalRecord[] | null;
    /** The journal's length when the latest checkpoint was taken. */
    mark: number;
    /** Where in the journal each key was last recorded. */
    recorded: Map<string, number>;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * Wrap a state as a store. The store is the state's only writer from here on.
 * @param initial - The state; its maps must be the store's alone (see `createProjectState`).
 * @param onWrite - Told of every key written to live state, whoever wrote it: a draft, undo,
 * redo or a rollback. The derivation lane marks the key dirty.
 * @returns The store.
 */
export function createProjectStore(
    initial: ProjectState,
    onWrite: (slice: ValueSlice, key: string) => void = () => undefined,
): ProjectStore {
    const state = initial as Mutable<ProjectState>;
    const maps = {
        config: state.config as Map<string, unknown>,
        runs: state.runs as Map<string, unknown>,
        sets: state.sets as Map<string, unknown>,
        views: state.views as Map<string, unknown>,
        notes: state.notes as Map<string, unknown>,
        attributes: state.attributes as Map<string, unknown>,
        valueLabels: state.valueLabels as Map<string, unknown>,
        shaders: state.shaders as Map<string, unknown>,
        modelDefaults: state.modelDefaults as Map<string, unknown>,
        fonts: state.fonts as Map<string, unknown>,
    };
    /** Which open draft holds each key, by `slice/key`. */
    const owners = new Map<string, OpenDraft>();
    const openDrafts = new Set<OpenDraft>();
    const strict = strictStateEnabled();

    const read = (slice: ValueSlice, key: string): unknown => {
        switch (slice) {
            case "styles":
                return state.styles;
            case "layout":
                return state.layout;
            case "viewOrder":
                return state.viewOrder;
            case "tours":
                return state.tours;
            case "visibility":
                return state.visibility[key as keyof VisibilityState];
            default:
                return maps[slice].has(key) ? maps[slice].get(key) : ABSENT;
        }
    };

    const put = (slice: ValueSlice, key: string, value: unknown): void => {
        onWrite(slice, key);
        switch (slice) {
            case "styles":
                state.styles = value as readonly CompiledLayer[];
                return;
            case "layout":
                state.layout = value as LayoutChoice | null;
                return;
            case "viewOrder":
                state.viewOrder = value as readonly string[];
                return;
            case "tours":
                state.tours = value as readonly SavedTour[];
                return;
            case "visibility":
                state.visibility = Object.freeze({ ...state.visibility, [key]: value });
                return;
            default:
                if (value === ABSENT) {
                    maps[slice].delete(key);
                } else {
                    maps[slice].set(key, value);
                }
        }
    };

    /**
     * Record what a key's entry holds before it changes, when a checkpoint may need it back.
     * @param draft - The draft whose entry changes.
     * @param id - The key, as `slice/key`.
     */
    const journal = (draft: OpenDraft, id: string): void => {
        if (draft.journal === null) {
            return;
        }

        // Recorded since the latest checkpoint: that record is already the first after every
        // checkpoint, since every one of them was taken at or before the latest.
        const last = draft.recorded.get(id);
        if (last !== undefined && last >= draft.mark) {
            return;
        }

        const entry = draft.entries.get(id);
        draft.recorded.set(id, draft.journal.length);
        draft.journal.push({ id, had: entry !== undefined, next: entry?.next });
    };

    const write = (draft: OpenDraft, slice: ValueSlice, key: string, value: unknown): void => {
        if (draft.closed) {
            throw new Error(`A closed draft cannot write ${slice}/${key}.`);
        }

        const id = `${slice}/${key}`;
        journal(draft, id);
        let entry = draft.entries.get(id);
        if (entry === undefined) {
            const holder = owners.get(id);
            let prior: unknown;
            if (holder === undefined) {
                prior = read(slice, key);
            } else {
                // Hand-over: the earlier open draft gives up the key and its prior.
                prior = holder.entries.get(id)?.prior;
                journal(holder, id);
                holder.entries.delete(id);
            }

            entry = { slice, key, prior, next: value };
            draft.entries.set(id, entry);
            owners.set(id, draft);
            if (strict) {
                const holders = [...openDrafts].filter((open) => open.entries.has(id)).length;
                if (holders !== 1) {
                    throw strictViolation(`after a hand-over, ${id} is in ${holders} open patches, not one`);
                }
            }
        }

        entry.next = value;
        put(slice, key, value);
    };

    const close = (draft: OpenDraft): void => {
        if (draft.closed) {
            throw new Error("This draft is already closed.");
        }

        draft.closed = true;
        openDrafts.delete(draft);
        for (const id of draft.entries.keys()) {
            owners.delete(id);
        }
    };

    const keyed = <K extends string, V>(draft: OpenDraft, slice: ValueSlice): KeyedWriter<K, V> => ({
        set: (key, value) => {
            write(draft, slice, key, value);
        },
        delete: (key) => {
            write(draft, slice, key, ABSENT);
        },
    });

    const store: ProjectStore = {
        state,
        open(): Draft {
            const draft: OpenDraft = {
                entries: new Map(),
                log: [],
                rows: null,
                closed: false,
                journal: null,
                mark: 0,
                recorded: new Map(),
            };
            openDrafts.add(draft);
            const seal = (): Patch => {
                close(draft);

                return Object.freeze({
                    entries: Object.freeze([...draft.entries.values()].map((entry) => Object.freeze({ ...entry }))),
                    log: Object.freeze([...draft.log]),
                    rows: draft.rows,
                });
            };

            return {
                get styles() {
                    return state.styles;
                },
                set styles(next) {
                    write(draft, "styles", "", next);
                },
                get layout() {
                    return state.layout;
                },
                set layout(next) {
                    write(draft, "layout", "", next);
                },
                get viewOrder() {
                    return state.viewOrder;
                },
                set viewOrder(next) {
                    write(draft, "viewOrder", "", Object.freeze([...next]));
                },
                get tours() {
                    return state.tours;
                },
                set tours(next) {
                    write(draft, "tours", "", Object.freeze([...next]));
                },
                config: keyed(draft, "config"),
                runs: keyed(draft, "runs"),
                sets: keyed(draft, "sets"),
                views: keyed(draft, "views"),
                notes: keyed(draft, "notes"),
                attributes: keyed(draft, "attributes"),
                valueLabels: keyed(draft, "valueLabels"),
                shaders: keyed(draft, "shaders"),
                modelDefaults: keyed(draft, "modelDefaults"),
                fonts: keyed(draft, "fonts"),
                visibility: {
                    set: (key, value) => {
                        write(draft, "visibility", key, value);
                    },
                },
                log(entry) {
                    if (draft.closed) {
                        throw new Error(`A closed draft cannot write ${entry.slice}.`);
                    }

                    draft.log.push(entry);
                },
                arrange(rows) {
                    if (draft.closed) {
                        throw new Error("A closed draft cannot write arrangement.");
                    }

                    draft.rows = draft.rows === null ? rows : mergeRowPatches(draft.rows, rows);
                },
                written: () => draft.entries.size > 0 || draft.log.length > 0 || draft.rows !== null,
                seal,
                rollback() {
                    const patch = seal();
                    backward(patch, true);
                    return patch;
                },
                checkpoint() {
                    draft.journal ??= [];
                    const records = draft.journal;
                    const mark = records.length;
                    draft.mark = mark;
                    const logged = draft.log.length;

                    return () => {
                        const changed = new Set<Slice>();
                        for (const entry of draft.log.splice(logged).reverse()) {
                            entry.undo(true);
                            changed.add(entry.slice);
                        }

                        // Each key changed since the mark, as it was at the mark: its first record.
                        const saved = new Map<string, JournalRecord>();
                        for (let at = mark; at < records.length; at++) {
                            if (!saved.has(records[at].id)) {
                                saved.set(records[at].id, records[at]);
                            }
                        }

                        for (const [id, record] of saved) {
                            const entry = draft.entries.get(id);
                            if (entry === undefined) {
                                // Handed to another draft since, or already reverted: not ours.
                                continue;
                            }

                            if (!record.had) {
                                journal(draft, id);
                                put(entry.slice, entry.key, entry.prior);
                                draft.entries.delete(id);
                                owners.delete(id);
                                changed.add(entry.slice);
                            } else if (record.next !== entry.next) {
                                journal(draft, id);
                                entry.next = record.next;
                                put(entry.slice, entry.key, entry.next);
                                changed.add(entry.slice);
                            }
                        }

                        return [...changed];
                    };
                },
            };
        },
        applyForward(patch) {
            for (const entry of patch.entries) {
                put(entry.slice, entry.key, entry.next);
            }

            for (const entry of patch.log) {
                entry.redo();
            }
        },
        applyBackward(patch) {
            backward(patch, false);
        },
    };

    /**
     * Put every key of a patch back, and undo its op-log writes newest first.
     * @param patch - The patch.
     * @param rollback - Whether the patch was never recorded.
     */
    function backward(patch: Patch, rollback: boolean): void {
        for (let index = patch.log.length - 1; index >= 0; index--) {
            patch.log[index].undo(rollback);
        }

        for (let index = patch.entries.length - 1; index >= 0; index--) {
            const entry = patch.entries[index];
            put(entry.slice, entry.key, entry.prior);
        }
    }

    return store;
}

/**
 * One patch doing what `older` and then `newer` did: each key keeps its first prior and takes
 * its last written value. How a coalesced step absorbs the next edit.
 * @param older - The patch recorded first.
 * @param newer - The patch recorded after it.
 * @returns The merged patch, frozen.
 */
export function mergePatches(older: Patch, newer: Patch): Patch {
    const merged = new Map<string, PatchEntry>();
    for (const entry of older.entries) {
        merged.set(`${entry.slice}/${entry.key}`, entry);
    }

    for (const entry of newer.entries) {
        const id = `${entry.slice}/${entry.key}`;
        const first = merged.get(id);
        merged.set(id, first === undefined ? entry : Object.freeze({ ...entry, prior: first.prior }));
    }

    const rows =
        older.rows === null || newer.rows === null
            ? (newer.rows ?? older.rows)
            : mergeRowPatches(older.rows, newer.rows);

    return Object.freeze({
        entries: Object.freeze([...merged.values()]),
        log: Object.freeze([...older.log, ...newer.log]),
        rows,
    });
}

/**
 * Freeze an object and everything reachable from it, in place.
 * @param value - The value.
 * @returns The same value.
 */
export function deepFreeze<T>(value: T): T {
    // ponytail: typed arrays cannot be frozen and Map/Set contents are not reached; command
    // arguments are plain data, so neither occurs yet.
    if (typeof value === "object" && value !== null && !ArrayBuffer.isView(value) && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) {
            deepFreeze(child);
        }
    }

    return value;
}

/**
 * A node or edge record as the `graph` slice keeps it: deep-frozen. Plain objects and arrays not
 * frozen yet are copied as they are frozen, so the caller's own object is never frozen under it;
 * anything else is copied with `structuredClone`. A value already frozen is kept as it is, which
 * is what makes patching one key of a large record cost that key and not the record.
 * @param value - The record, or a value inside one.
 * @returns The frozen value.
 */
export function frozenRecord<T>(value: T): T {
    if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
        return value;
    }

    if (Array.isArray(value)) {
        return Object.freeze(value.map((entry: unknown) => frozenRecord(entry))) as T;
    }

    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
        return deepFreeze(structuredClone(value));
    }

    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
        copy[key] = frozenRecord(entry);
    }

    return Object.freeze(copy) as T;
}

/**
 * Copy a command argument that will be stored, and deep-freeze the copy, so a caller mutating
 * its own object afterwards changes nothing in state.
 * @param value - The argument, as the caller handed it in.
 * @param byReference - Keys whose values are kept as the caller's own objects, wherever they
 * appear, neither copied nor frozen (a style layer's `userData`).
 * @returns A frozen copy.
 */
export function deepFreezeArgs<T>(value: T, byReference: readonly string[] = []): T {
    return byReference.length === 0 ? deepFreeze(structuredClone(value)) : (copyKeeping(value, byReference) as T);
}

/**
 * A frozen copy of plain data that leaves the values of some keys as they are.
 * @param value - The value.
 * @param keep - The keys whose values are kept by reference.
 * @returns The copy.
 */
function copyKeeping(value: unknown, keep: readonly string[]): unknown {
    if (Array.isArray(value)) {
        return Object.freeze(value.map((entry: unknown) => copyKeeping(entry, keep)));
    }

    if (typeof value !== "object" || value === null) {
        return value;
    }

    if (Object.getPrototypeOf(value) !== Object.prototype) {
        return deepFreeze(structuredClone(value));
    }

    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
        copy[key] = keep.includes(key) ? entry : copyKeeping(entry, keep);
    }

    return Object.freeze(copy);
}
