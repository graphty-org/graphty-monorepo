/**
 * @file `session.notes`: the reads, the three write doors and `note:changed`.
 *
 * The records live in the `notes` slice of the session's dispatcher; every write door dispatches
 * one `note.*` command through it, so each write is one undoable step, joins a transaction it is
 * made in, and is refused before anything changes. `note:changed` is the diff of the slice,
 * published once per touched note after each change of it, as `set:changed` is for the sets.
 */

import type { GraphSnapshot } from "@graphty/graph-format";

import type { EdgeId, EdgeMember, ResultId } from "../../catalog/types";
import { edgeRowOf } from "../../data/edgeIdentity";
import { GraphtyError } from "../../errors/GraphtyError";
import type { NoteCommand } from "../commands/notes";
import type { Dispatcher } from "../project/Dispatcher";
import type { NoteEntry } from "../project/state";
import { canonicalize } from "../runs/runId";
import { newestFirst, noteRowsOf } from "./countIndex";
import { supportedTarget, writeMember } from "./document";
import { bindable, edgeRowsOf, savedForms, statusOf, type StatusSources } from "./status";
import type { Note, NoteChange, NoteId, NoteInput, NotePatch, NotesApi, NotesReport, NoteTarget } from "./types";
import { refuseNote, targetKey } from "./validate";

/** What the notes read of the session beside their slice. */
interface NotesDependencies {
    /** The dispatcher whose `notes` slice holds the records. */
    readonly dispatcher: Dispatcher;
    /** What a status reads, and what a write checks a result against. */
    readonly status: StatusSources;
    /** The stable form of a session edge id, or undefined when the graph does not hold it. */
    edgeMember(id: EdgeId): EdgeMember | undefined;
    /** Told each committed change, after the write. */
    onChange(change: NoteChange): void;
}

/** The target kinds this release knows. */
const KINDS = ["graph", "node", "edge", "set", "result", "item"] as const;

/**
 * A target's kind: the known key it carries, or its first key.
 * @param target - The target.
 * @returns The kind.
 */
function kindOf(target: NoteTarget): string {
    return KINDS.find((kind) => Object.hasOwn(target, kind)) ?? Object.keys(target)[0] ?? "";
}

/**
 * The key of the edge a row holds, which a `list` filter and a note's edge target both match by.
 * @param row - The edge row.
 * @returns The key.
 */
function edgeRowKey(row: number): string {
    return `edge-row:${String(row)}`;
}

/**
 * The keys a `list` filter target matches: its own, for an item with no run any run of it, and for
 * an edge the row it names, so it finds every note whose edge target binds that edge however the
 * target names it (as `notes.status` binds it).
 * @param raw - The filter target.
 * @param snapshot - Reads the resident snapshot, for an edge filter.
 * @returns The key, or undefined for a filter that names nothing.
 */
function filterKey(raw: unknown, snapshot: () => GraphSnapshot): string | undefined {
    if (typeof raw !== "object" || raw === null) {
        return undefined;
    }

    const target = raw as Record<string, unknown>;
    try {
        if (typeof target.edge === "string") {
            const row = edgeRowOf(snapshot(), target.edge);
            return row < 0 ? undefined : edgeRowKey(row);
        }

        if (typeof target.edge === "object" && target.edge !== null && supportedTarget(target)) {
            // An edge by its stable form: the edge it binds, else the form itself.
            const [row] = edgeRowsOf(snapshot(), [target.edge as EdgeMember]);
            return row < 0 ? targetKey(target as NoteTarget) : edgeRowKey(row);
        }

        if (typeof target.item === "object" && target.item !== null && !Object.hasOwn(target.item, "run")) {
            return runlessKey(target as NoteTarget);
        }

        return targetKey(target as NoteTarget);
    } catch {
        // A value with no canonical form names nothing a note can hold.
        return undefined;
    }
}

/**
 * The key of an item target without its run.
 * @param target - An item target.
 * @returns The key.
 */
function runlessKey(target: NoteTarget): string {
    const { item } = target as { readonly item: { readonly result: string; readonly key: unknown } };
    return `item:${canonicalize({ result: item.result, key: item.key })}`;
}

/**
 * The row key of every edge target of the notes that binds an edge, bound in one pass as
 * `notes.status` binds them.
 * @param notes - The notes.
 * @param snapshot - The snapshot.
 * @returns Target to its key.
 */
function edgeTargetKeys(notes: readonly Note[], snapshot: GraphSnapshot): Map<object, string> {
    const targets: Extract<NoteTarget, { edge: unknown }>[] = [];
    for (const note of notes) {
        const binds = bindable(note);
        note.targets.forEach((target, at) => {
            if (binds[at] && "edge" in target) {
                targets.push(target);
            }
        });
    }

    const rows = edgeRowsOf(
        snapshot,
        targets.map((target) => target.edge),
    );
    const keys = new Map<object, string>();
    targets.forEach((target, k) => {
        if (rows[k] >= 0) {
            keys.set(target, edgeRowKey(rows[k]));
        }
    });

    return keys;
}

/**
 * What happened to a note between two reads of the slice.
 * @param before - The record before, if any.
 * @param after - The record after, if any.
 * @returns The change.
 */
function changeOf(before: Note | undefined, after: Note | undefined): NoteChange["change"] {
    if (before === undefined) {
        return "created";
    }

    return after === undefined ? "removed" : "updated";
}

/**
 * Build `session.notes`.
 * @param dependencies - The dispatcher and what the reads look at.
 * @returns The notes.
 */
export function createNotesApi(dependencies: NotesDependencies): NotesApi {
    const { dispatcher } = dependencies;
    const entries = (): ReadonlyMap<NoteId, NoteEntry> => dispatcher.state.notes;
    const notes = (): Note[] => [...entries().values()].map((entry) => entry.note);
    // Into the transaction open around the call, when there is one; a refusal throws here.
    const dispatch = (command: NoteCommand): void => {
        void dispatcher.dispatchNow(command);
    };
    // The id the last `note.add` minted, and what the last `note.merge` did, told by their bodies.
    let added: NoteId | undefined;
    let merged: Omit<NotesReport, "missing"> | undefined;
    dispatcher.services.notes = {
        edgeMember: (id: EdgeId) => dependencies.edgeMember(id),
        result: (id: ResultId) => dependencies.status.result(id),
        saved: (list) => savedForms(list, dependencies.status.snapshot()),
        added: (id: NoteId) => {
            added = id;
        },
        merged: (report) => {
            merged = report;
        },
    };

    // `note:changed`: the diff of the slice since the listeners were last told.
    let told = new Map(entries());
    let { position } = dispatcher.history;
    const beside = dispatcher.events.project;
    /**
     * Bring `told` up to date with the slice and say what it held before.
     * @param written - the one note written, or undefined to compare the whole slice
     * @returns what `told` held before, for the notes compared
     */
    const retell = (written: readonly NoteId[] | undefined): ReadonlyMap<NoteId, NoteEntry | undefined> => {
        if (written === undefined) {
            const was = told;
            told = new Map(entries());
            return was;
        }

        const was = new Map(written.map((id) => [id, told.get(id)]));
        for (const id of written) {
            const now = entries().get(id);
            if (now === undefined) {
                told.delete(id);
            } else {
                told.set(id, now);
            }
        }

        return was;
    };
    /**
     * Tell the listener about one note, when it changed.
     * @param id - the note
     * @param before - the note as last told, or undefined
     * @param after - the note now, or undefined
     * @param cause - what changed it
     */
    const tellOne = (
        id: NoteId,
        before: NoteEntry["note"] | undefined,
        after: NoteEntry["note"] | undefined,
        cause: NoteChange["cause"],
    ): void => {
        if (before === after) {
            return;
        }

        const fields =
            before === undefined || after === undefined
                ? []
                : (["text", "targets", "cites", "mediaType", "extensions", "done", "tags"] as const).filter(
                      (field) => before[field] !== after[field],
                  );
        if (before !== undefined && after !== undefined && fields.length === 0) {
            return;
        }

        const event: NoteChange = Object.freeze({
            id,
            change: changeOf(before, after),
            fields: Object.freeze(fields),
            note: after ?? null,
            cause,
        });
        try {
            dependencies.onChange(event);
        } catch {
            // A listener's failure is the listener's; the write has committed.
        }
    };
    dispatcher.events.project = (change) => {
        beside?.(change);
        if (!change.slices.includes("notes")) {
            return;
        }

        // One note written: compare it alone, so a single write costs the same at any size. Else
        // (an undo, a redo, a restore, a rollback, a batch) compare the slice, in its own order.
        // ponytail: a batch of k notes still walks the slice once; order them by `told` to avoid it.
        const written = change.notes?.length === 1 ? change.notes : undefined;
        const was = retell(written);

        const moved = dispatcher.history.position < position ? "undo" : "redo";
        ({ position } = dispatcher.history);
        if (change.cause === "rollback") {
            return;
        }

        const cause = change.cause === "restore" ? moved : change.cause;
        for (const id of written ?? new Set([...was.keys(), ...told.keys()])) {
            tellOne(id, was.get(id)?.note, told.get(id)?.note, cause);
        }
    };

    const api: NotesApi = {
        list(options = {}) {
            let found = notes();
            if (options.target !== undefined) {
                const snapshot = (): GraphSnapshot => dependencies.status.snapshot();
                const wanted = new Set(
                    (Array.isArray(options.target) ? options.target : [options.target]).map((target: unknown) =>
                        filterKey(target, snapshot),
                    ),
                );
                const edgeKeys = [...wanted].some((key) => key?.startsWith("edge-row:") === true)
                    ? edgeTargetKeys(found, snapshot())
                    : new Map<object, string>();
                found = found.filter((note) =>
                    note.targets.some((target) => {
                        if (!supportedTarget(target)) {
                            return false;
                        }

                        // An edge target matches by the edge it binds; one that binds none, by its form.
                        const key = ("edge" in target ? edgeKeys.get(target) : undefined) ?? targetKey(target);
                        return wanted.has(key) || ("item" in target && wanted.has(runlessKey(target)));
                    }),
                );
            }

            if (options.targetKind !== undefined) {
                found = found.filter((note) => note.targets.some((target) => kindOf(target) === options.targetKind));
            }

            if (options.cites !== undefined) {
                found = found.filter((note) => note.cites?.some((cite) => cite.result === options.cites) === true);
            }

            if (options.author !== undefined) {
                found = found.filter((note) => note.author === options.author);
            }

            if (options.done !== undefined) {
                found = found.filter((note) => (note.done !== undefined) === options.done);
            }

            if (options.tag !== undefined) {
                const { tag } = options;
                found = found.filter((note) => note.tags?.includes(tag) === true);
            }

            if (options.missing !== undefined) {
                // ponytail: one edge binding pass per note with edge targets; batch through
                // `rowsOf` if a notes panel filters thousands of edge notes this way.
                const wantMissing = options.missing;
                const held = entries();
                found = found.filter(
                    (note) =>
                        statusOf(held.get(note.id) ?? { note }, dependencies.status).targets.some(
                            (target) => target.state === "missing",
                        ) === wantMissing,
                );
            }

            found.sort(newestFirst);
            return Object.freeze(found);
        },

        get: (id) => entries().get(id)?.note,

        status(id) {
            const entry = entries().get(id);
            if (entry === undefined) {
                throw refuseNote("E_BAD_COMMAND", "unknown-id", `No note has the id ${JSON.stringify(id)}.`, { id });
            }

            return statusOf(entry, dependencies.status);
        },

        authors() {
            const authors = new Set<string>();
            for (const note of notes().sort(newestFirst).reverse()) {
                if (note.author !== undefined) {
                    authors.add(note.author);
                }
            }

            return Object.freeze([...authors]);
        },

        savedTarget(target) {
            if ("edge" in target && typeof target.edge === "string") {
                const member = dependencies.edgeMember(target.edge);
                return member === undefined ? undefined : Object.freeze({ edge: Object.freeze({ ...member }) });
            }

            return target as NoteTarget;
        },

        tags() {
            const tags = new Set<string>();
            for (const note of notes().sort(newestFirst).reverse()) {
                note.tags?.forEach((tag) => tags.add(tag));
            }

            return Object.freeze([...tags]);
        },

        counts() {
            const all = notes();
            const rows = noteRowsOf(all, dependencies.status.snapshot());
            return Object.freeze({ notes: all.length, nodes: rows.node.length, edges: rows.edge.length });
        },

        add(input: NoteInput): NoteId {
            added = undefined;
            dispatch({ op: "note.add", note: input });
            if (added === undefined) {
                throw new GraphtyError({
                    code: "E_INTERNAL",
                    message: "note.add did not write a note as it was dispatched.",
                    source: "data",
                });
            }

            return added;
        },

        update(id: NoteId, patch: NotePatch): void {
            dispatch({ op: "note.update", id, patch });
        },

        remove(id: NoteId): void {
            dispatch({ op: "note.remove", id });
        },

        toDocument: (options = {}) => writeMember(savedForms(notes(), dependencies.status.snapshot()), options),

        mergeDocument(document, options) {
            merged = undefined;
            dispatch({ op: "note.merge", document, ...(options === undefined ? {} : { options }) });
            // Set by the merge's body during the dispatch, which flow analysis cannot see.
            const report = merged as Omit<NotesReport, "missing"> | undefined;
            if (report === undefined) {
                throw new GraphtyError({
                    code: "E_INTERNAL",
                    message: "note.merge did not report as it was dispatched.",
                    source: "data",
                });
            }

            const held = entries();
            const missing = [...report.added, ...report.replaced].filter((id) => {
                const entry = held.get(id);
                return (
                    entry !== undefined &&
                    statusOf(entry, dependencies.status).targets.some((target) => target.state === "missing")
                );
            }).length;
            const freeze = <T>(list: readonly T[]): readonly T[] => Object.freeze([...list]);
            return Object.freeze({
                added: freeze(report.added),
                unchanged: report.unchanged,
                renamed: freeze(report.renamed.map((pair) => Object.freeze({ ...pair }))),
                older: freeze(report.older),
                replaced: freeze(report.replaced),
                kept: freeze(report.kept),
                missing,
                skipped: freeze(report.skipped),
                notices: freeze(report.notices),
            });
        },
    };

    return Object.freeze(api);
}
