/**
 * @file Saving and opening version 2 documents (spec 8): which sections, in which form, held
 * sections written back, and every section applied through its codec as one step.
 * `project.save` with `format: 2` and `project.open` of a version 2 file reach it.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import type { RunId } from "../../catalog/types";
import { GraphtyError } from "../../errors/GraphtyError";
import { startingCamerasOf } from "../commands/view";
import { dispatcherOf } from "../dispatchers";
import { graphsFileOf } from "../graphs/GraphsApi";
import type { TransactionOptions } from "../project/Dispatcher";
import type { CannedOutcomes, ProjectSaveOptions } from "../projectFile";
import { ELEMENT_VERSION } from "../runs";
import type { GraphSession, ProjectSlice, TransactionScope } from "../types";
import { newDocumentId } from "./basics";
import { refetchOptionsOf } from "./codecs/dataFetch";
import { dataBindingOf, elementRefsOf, rebasedRecord } from "./codecs/dataRefs";
import type { ProjectFileHandle } from "./codecs/fileHandles";
import { DATA_SETTINGS, DERIVED_COLUMNS, VERSION_1_SOURCES, WRITTEN_ONCE, writtenOnceOf } from "./codecs/settings";
import {
    assembleSection,
    assembleWrapper,
    canonicalText,
    type DocumentState,
    documentStateOf,
    graphFile,
    type HeldSection,
    isJsonObject,
    type ParsedDocument,
    plainNumbers,
    rememberOpened,
    rememberUnknownMembers,
} from "./framing";
import { forgetDocument, whileOpening } from "./memory";
import {
    APPLY_ORDER,
    type BindsTo,
    type CodecRegistry,
    type ColumnRenames,
    DOCUMENT_SECTIONS,
    type DocumentProblem,
    type DocumentSection,
    type ElementRefs,
    type JsonObject,
    type ReadContext,
    type ReadSection,
    type SectionCodec,
    type SectionWrite,
    type SourceStorage,
    type WriteContext,
} from "./types";

/** What a version 2 save writes. */
export interface SaveChoices {
    /**
     * The sections to write; default every section but results, and results too when the file the
     * project was opened from had them (spec 8.1 rule 5).
     */
    readonly sections?: readonly DocumentSection[];
    /** `"section"` writes one section as a section file; default `"full"`. */
    readonly form?: "full" | "section";
    /** Add results to the default sections. */
    readonly results?: boolean;
    /** Embed or reference, per source id or load key. */
    readonly embed?: Readonly<Record<string, SourceStorage>>;
    /** The caller's extensions, already checked. */
    readonly extensions?: Readonly<JsonObject>;
    /** Write the recipe from the session even when one was opened from a file; default false. */
    readonly rewriteRecipe?: boolean;
    /** A file source's path relative to the folder the file is saved in, per source id or load key. */
    readonly paths?: Readonly<Record<string, string>>;
    /** A file source's browser file handle, per source id or load key. */
    readonly handles?: Readonly<Record<string, ProjectFileHandle>>;
    /** The URL of the file being saved: every path read is rebased to it. */
    readonly location?: string;
    /** How each model or picture is kept, by its id or URL, as `project.save` takes it. */
    readonly assets?: ProjectSaveOptions["assets"];
}

/** What a version 2 open loads. */
export interface OpenChoices {
    /** The sections of a full file to load; default all. */
    readonly sections?: readonly DocumentSection[];
    /** Whether the behaviors rerun; default true. */
    readonly rerun?: boolean;
    /** The rerun choice per run id, over `rerun` (spec 8.2 rule 3). */
    readonly runs?: Readonly<Record<string, boolean>>;
    /** Apply a recipe section to the data instead of only keeping it (spec 8.2 rule 4); default false. */
    readonly applyRecipe?: boolean;
    /** Whether a data section replaces the open data or is added; default `"replace"`. */
    readonly dataMode?: "replace" | "add";
    /** Whether a style section opened onto the open project replaces its style rows or is added; default `"add"`. */
    readonly styleMode?: "replace" | "add";
    /** Load a bound section written on other data (spec 6.4, "No match"); default false. */
    readonly bindOtherData?: boolean;
    /** The open data's column for each column a style section names, by table. */
    readonly columns?: ColumnRenames;
}

/** The generator every version 2 save writes. */
const GENERATOR = Object.freeze({ name: "graphty-element", version: ELEMENT_VERSION });

/**
 * The open data's id, minted on first need.
 * @param state - The session's document state.
 * @returns The id.
 */
function dataIdOf(state: DocumentState): string {
    state.dataId ??= newDocumentId();
    return state.dataId;
}

/**
 * The element references, built on first use.
 * @param session - The session.
 * @returns A getter that builds them once.
 */
export function lazyRefs(session: GraphSession): () => ElementRefs {
    let refs: ElementRefs | undefined;
    return () => {
        refs ??= elementRefsOf(session);
        return refs;
    };
}

/**
 * The context a codec writes in.
 * @param session - The session.
 * @param state - The session's document state.
 * @param sections - The sections written.
 * @param choices - The saver's embed and recipe choices.
 * @param isDerived - Whether the element minted a run's id.
 * @param problems - Where the codecs report.
 * @param refs - The element references, built once per save.
 * @returns The context.
 */
export function writeContextOf(
    session: GraphSession,
    state: DocumentState,
    sections: ReadonlySet<DocumentSection>,
    choices: Pick<SaveChoices, "embed" | "paths" | "handles" | "location" | "rewriteRecipe" | "assets">,
    isDerived: (id: RunId) => boolean,
    problems: DocumentProblem[],
    refs: () => ElementRefs = lazyRefs(session),
): WriteContext {
    return {
        session,
        problems,
        refs,
        dataId: () => dataIdOf(state),
        sections,
        embed: choices.embed ?? {},
        paths: choices.paths ?? {},
        ...(choices.handles === undefined ? {} : { handles: choices.handles }),
        ...(choices.location === undefined ? {} : { location: choices.location }),
        ...(choices.assets === undefined ? {} : { assets: choices.assets }),
        rewriteRecipe: choices.rewriteRecipe === true,
        isDerived,
        bindsTo: (): Promise<BindsTo> => Promise.resolve({ data: dataIdOf(state) }),
        buildStamp: () => dataBindingOf(session),
    };
}

/** The header members a codec owns (`SectionHeaderInput`), in the order the spec writes them. */
const CODEC_HEADER = [
    "id",
    "name",
    "description",
    "authors",
    "license",
    "keywords",
    "language",
    "dependencies",
    "origin",
] as const;

/**
 * A section as read, in the form a codec writes.
 * @param section - The section.
 * @returns Its codec-owned header members and its body.
 */
function asWritten(section: ReadSection): SectionWrite {
    const header: Record<string, unknown> = {};
    for (const member of CODEC_HEADER) {
        if (section.header[member] !== undefined) {
            header[member] = section.header[member];
        }
    }

    // What only an open reads (a migrated version 1 file's `writtenOnce`, `dataSettings`,
    // `version1Sources` and `derivedColumns`) is
    // never written back: the session's own state stands for it from then on.
    const {
        [WRITTEN_ONCE]: _once,
        [DATA_SETTINGS]: _settings,
        [VERSION_1_SOURCES]: _sources,
        [DERIVED_COLUMNS]: _derived,
        ...body
    } = section.body;
    return { header, body };
}

/**
 * Remember, after a project open, what each loaded section's codec writes now beside the section
 * as read, so a save that finds the session unchanged writes the section as read (spec 8.5: what
 * this release cannot represent is kept). Saved results are not remembered when the runs reran:
 * the saved outputs may disagree with the session's.
 * @param session - The session.
 * @param codecs - The codecs.
 * @param sections - The loaded sections.
 * @param rerun - Whether the open reran the behaviors.
 * @param isDerived - Whether the element minted a run's id.
 */
async function rememberBaselines(
    session: GraphSession,
    codecs: CodecRegistry,
    sections: ReadonlyMap<DocumentSection, ReadSection>,
    rerun: boolean,
    isDerived: (id: RunId) => boolean,
): Promise<void> {
    const state = documentStateOf(session);
    state.opened.clear();
    // ponytail: one extra write per section at open; skip the data section's if its write is slow on large graphs.
    // Written as a save to the file it was opened from, the one save that keeps every path as read.
    const location = refetchOptionsOf(session)?.location;
    const choices = location === undefined ? {} : { location };
    const context = writeContextOf(session, state, new Set(sections.keys()), choices, isDerived, []);
    for (const [name, section] of sections) {
        const codec = codecs[name];
        if (codec === undefined || (name === "results" && rerun) || codec.standsAsRead?.(section) === false) {
            continue;
        }

        // With no location to write a path read relative to, no save keeps it: none stands as read.
        const lost: DocumentProblem[] = [];
        if (name === "data" && location === undefined) {
            rebasedData(section.body, {}, lost);
        }

        if (lost.length > 0) {
            continue;
        }

        try {
            state.opened.set(name, {
                baseline: canonicalText(await codec.write(context)),
                read: asWritten(section),
                ...(section.header.bindsTo === undefined ? {} : { bindsTo: section.header.bindsTo }),
            });
        } catch {
            // A section its codec cannot write now is written fresh, or refused, at save.
        }
    }
}

/**
 * The sections a save writes, in file order.
 * @param choices - The saver's choices.
 * @param state - The session's document state, for what the opened file held.
 * @returns The sections.
 * @throws A `GraphtyError` with `E_BAD_COMMAND` for a section file of other than one section, or
 *     a section name that is not one of the seven.
 */
export function sectionsToSave(choices: SaveChoices, state: DocumentState): DocumentSection[] {
    const asked =
        choices.sections ?? DOCUMENT_SECTIONS.filter((name) => name !== "results" || state.hadResults === true);
    const unknown = asked.find((name) => !DOCUMENT_SECTIONS.includes(name));
    if (unknown !== undefined) {
        throw new GraphtyError({
            code: "E_BAD_COMMAND",
            message: `There is no section named ${unknown}.`,
            source: "data",
            details: { key: "sections", value: unknown, available: [...DOCUMENT_SECTIONS] },
        });
    }

    const chosen = new Set<DocumentSection>(asked);
    if (choices.results === true) {
        chosen.add("results");
    }

    const sections = DOCUMENT_SECTIONS.filter((name) => chosen.has(name));
    if (choices.form === "section" && sections.length !== 1) {
        throw new GraphtyError({
            code: "E_BAD_COMMAND",
            message: "A section file holds exactly one section.",
            source: "data",
            details: { key: "sections", count: sections.length },
        });
    }

    return sections;
}

/** The codes a codec reports about the session's own content that a save leaves out. */
const SESSION_LEFT_OUT: ReadonlySet<string> = new Set(["W_ELEMENT_NAMING_LEFT_OUT"]);

/**
 * One section as a save writes it: the codec's write, or the section as read when the session has
 * not changed it since the open (`rememberBaselines`), framed.
 * @param name - The section.
 * @param codec - Its codec.
 * @param context - The save's context; its problems are this save's report.
 * @param state - The session's document state.
 * @param now - The time of this save.
 * @returns The section.
 */
async function writeSection(
    name: DocumentSection,
    codec: SectionCodec,
    context: WriteContext,
    state: DocumentState,
    now: string,
): Promise<JsonObject> {
    // The codec reports into its own list, dropped when the section is written as read.
    const reported: DocumentProblem[] = [];
    let written = await codec.write({ ...context, problems: reported });
    const opened = state.opened.get(name);
    const asRead = opened?.baseline === canonicalText(written) ? opened : undefined;
    if (asRead === undefined) {
        context.problems.push(...reported);
    } else {
        written = asRead.read;
        // The section as read never held what the session added since, so what the codec left
        // out of the session is still left out.
        context.problems.push(...reported.filter((fact) => SESSION_LEFT_OUT.has(fact.code)));
    }

    // A bound section's `bindsTo` is `{ data }` alone (spec 6.4); a results run carries its own
    // build and copy ids.
    const bindsTo = codec.bound ? await context.bindsTo() : undefined;
    return assembleSection(
        name,
        codec,
        written,
        {
            generator: GENERATOR,
            ...(name === "data" ? { id: dataIdOf(state) } : {}),
            ...(bindsTo === undefined ? {} : { bindsTo: bindsTo as unknown as JsonObject }),
        },
        state,
        now,
    );
}

/**
 * Write the session as a version 2 document.
 * @param session - The session.
 * @param codecs - The codecs.
 * @param choices - What to write.
 * @param isDerived - Whether the element minted a run's id.
 * @returns The document, the section keys written, and what the save reports.
 */
export async function saveDocument2(
    session: GraphSession,
    codecs: CodecRegistry,
    choices: SaveChoices,
    isDerived: (id: RunId) => boolean,
): Promise<{ document: JsonObject; written: string[]; problems: DocumentProblem[] }> {
    const state = documentStateOf(session);
    const chosen = sectionsToSave(choices, state);
    const now = new Date().toISOString();
    const problems: DocumentProblem[] = [];
    const sections: JsonObject = {};
    const refs = lazyRefs(session);
    // The sections the codecs write: a held one is written back as read, never by its codec.
    const live = new Set(chosen.filter((name) => !state.held.has(name)));

    for (const name of chosen) {
        const held = state.held.get(name);
        if (held !== undefined) {
            // Written back exactly as read but for its file paths (spec 8.1 rule 4); the session's
            // own content of this kind is not saved.
            sections[name] = heldWritten(session, name, held.value, choices.location, problems);
            const { version } = held.value as { version?: unknown };
            problems.push({
                code: "W_SECTION_KEPT",
                params: { section: name, version: typeof version === "number" ? version : null, reason: held.reason },
            });
            continue;
        }

        const codec = codecs[name];
        if (codec !== undefined) {
            const context = writeContextOf(session, state, live, choices, isDerived, problems, refs);
            sections[name] = await writeSection(name, codec, context, state, now);
        }
    }

    if (choices.form === "section") {
        const [name] = chosen;
        return { document: plainNumbers(sections[name] as JsonObject), written: [...chosen], problems };
    }

    // Unknown sections an opened file held are written back in a full file.
    for (const [key, held] of state.held) {
        if (held.reason === "unknown" && !(key in sections)) {
            sections[key] = held.value;
        }
    }

    const document = assembleWrapper(
        state,
        {
            id: session.project.id,
            name: session.project.name,
            generator: GENERATOR,
            extensions: choices.extensions ?? {},
        },
        sections,
        now,
    );
    // Every graph of the session, the one shown first (spec 2.2 rule 4).
    const graphs = graphsFileOf(session)?.entries();
    if (graphs !== undefined) {
        document.graphs = graphs;
    }

    if (Array.isArray(document.graphs)) {
        const where = whereOf(session, choices.location);
        document.graphs = document.graphs.map((graph: unknown) => rebasedGraph(graph, where, problems));
    }

    return { document: plainNumbers(document), written: Object.keys(sections), problems };
}

/**
 * A held section as a save writes it back: as read, but a data section's file paths rebased to the
 * file being saved, and dropped when the saver gives no location (spec 8.1 rule 4).
 * @param session - The session.
 * @param name - The section's key.
 * @param value - The section as read.
 * @param location - The URL of the file being saved, if given.
 * @param problems - Collects `W_SOURCE_NO_PATH`.
 * @returns The section.
 */
function heldWritten(
    session: GraphSession,
    name: string,
    value: unknown,
    location: string | undefined,
    problems: DocumentProblem[],
): unknown {
    return name === "data" ? rebasedData(value, whereOf(session, location), problems) : value;
}

/** The URLs of the file being saved and of the file it was opened from, each when known. */
interface SaveWhere {
    readonly location?: string;
    readonly opened?: string;
}

/**
 * Where the save is written and where the project was opened from.
 * @param session - The session.
 * @param location - The URL of the file being saved, if given.
 * @returns Both URLs, each when known.
 */
function whereOf(session: GraphSession, location: string | undefined): SaveWhere {
    const opened = refetchOptionsOf(session)?.location;
    return { ...(location === undefined ? {} : { location }), ...(opened === undefined ? {} : { opened }) };
}

/**
 * A data section written back as read but for its file sources' paths, rebased to the file being
 * saved (spec 8.1 rule 4): a file outside the saved file's folder loses its path.
 * @param data - The data section as read.
 * @param where - The URLs of the file being saved and of the file it was opened from.
 * @param problems - Collects `W_SOURCE_NO_PATH`.
 * @returns The section.
 */
function rebasedData(data: unknown, where: SaveWhere, problems: DocumentProblem[]): unknown {
    if (!isJsonObject(data) || !Array.isArray(data.sources)) {
        return data;
    }

    const sources = data.sources.map((record: unknown) =>
        isJsonObject(record) ? rebasedRecord(record, where, problems) : record,
    );
    return { ...data, sources };
}

/**
 * A later graph of the file, written back as read but for its file sources' paths (spec 2.2 rule
 * 4).
 * @param graph - The `graphs` entry as read.
 * @param where - The URLs of the file being saved and of the file it was opened from.
 * @param problems - Collects `W_SOURCE_NO_PATH`.
 * @returns The entry.
 */
function rebasedGraph(graph: unknown, where: SaveWhere, problems: DocumentProblem[]): unknown {
    const sections = isJsonObject(graph) && isJsonObject(graph.sections) ? graph.sections : undefined;
    if (sections?.data === undefined) {
        return graph;
    }

    return { ...(graph as JsonObject), sections: { ...sections, data: rebasedData(sections.data, where, problems) } };
}

/** What `openDocument2` needs from the project that is not the session. */
export interface OpenHooks {
    readonly canned: CannedOutcomes;
    readonly restoreDerived: (id: RunId) => void;
    /**
     * Called before the transaction when the open replaces the data: refuses over unsaved changes,
     * marks the project boundary.
     */
    readonly beforeReplace: () => void;
    /** The project's name, set in the open's transaction when it replaces the data. */
    readonly name: string | null;
    /** Whether the element minted a run's id; default none. */
    readonly isDerived?: (id: RunId) => boolean;
    /**
     * Empties the session, in the open's transaction, when the open replaces the project; default
     * clears only the data, and only when the file's data section is held.
     */
    readonly clear?: (tx: TransactionScope) => Promise<void>;
    /**
     * Remembers where the open read the file from, when it replaces the project, before the
     * sections' baselines are written: a path read is written back only relative to it.
     */
    readonly opened?: () => void;
}

/**
 * How an open treats one bound section (spec 6.4): `loads`, it binds to the data the open leaves
 * open; `held`, it was written on the file's held data section and is held with it; `other-data`,
 * it was written on other data, reported `W_DATA_MISMATCH` and loaded only with `bindOtherData`.
 */
export type SectionBinding = "loads" | "held" | "other-data";

/** What an open binds its bound sections to. */
export interface BindPlan {
    /** Whether the open replaces the data (a data section in replace mode, loaded or held). */
    readonly replaced: boolean;
    /** The data section it loads, if any. */
    readonly data: ReadSection | undefined;
    /** The data section it holds, if any. */
    readonly heldData: HeldSection | undefined;
    /** The id of the data the bound sections bind to. */
    readonly openDataId: string | undefined;
}

/**
 * The id of a data section, loaded or held.
 * @param data - The section to load, if any.
 * @param held - The section held, if any.
 * @returns Its `id`, when it has one.
 */
function dataSectionId(data: ReadSection | undefined, held: HeldSection | undefined): string | undefined {
    if (data !== undefined) {
        return data.header.id;
    }

    const id = isJsonObject(held?.value) ? held.value.id : undefined;
    return typeof id === "string" ? id : undefined;
}

/**
 * What an open of a parsed file with these choices binds to: the data it brings, or the data
 * already open.
 * @param parsed - The file.
 * @param choices - The sections and the data mode.
 * @param openNow - The id of the data open in the session now.
 * @returns The plan.
 */
export function bindPlanOf(
    parsed: ParsedDocument,
    choices: Pick<OpenChoices, "sections" | "dataMode">,
    openNow: string | undefined,
): BindPlan {
    const takesData = choices.sections === undefined || choices.sections.includes("data");
    const data = takesData ? parsed.sections.get("data") : undefined;
    const heldData = takesData ? parsed.held.get("data") : undefined;
    // A file carrying a data section opens a project, whether its data loads or is held.
    const replaced = (choices.dataMode ?? "replace") === "replace" && (data !== undefined || heldData !== undefined);
    return { replaced, data, heldData, openDataId: replaced ? dataSectionId(data, heldData) : openNow };
}

/**
 * How the open planned treats a bound section written on `bound`.
 * @param bound - The section's `bindsTo.data`.
 * @param plan - The open's plan.
 * @returns Its binding.
 */
export function bindingOf(bound: unknown, plan: BindPlan): SectionBinding {
    if (plan.replaced && plan.data === undefined && plan.openDataId !== undefined && bound === plan.openDataId) {
        return "held";
    }

    return bound === plan.openDataId && bound !== undefined ? "loads" : "other-data";
}

/**
 * Bind each chosen bound section as the plan says: one written on the file's held data section is
 * held with it, verbatim, so the next save writes it back beside it (spec 8.5); one written on
 * other data is left out (spec 6.4, "No match") unless the caller binds it anyway.
 * @param chosen - The sections to load; the ones held or left out are deleted.
 * @param codecs - The codecs.
 * @param plan - The open's plan.
 * @param bindOther - Whether a section written on other data loads anyway.
 * @param problems - Where `W_SECTION_KEPT` and `W_DATA_MISMATCH` are reported.
 * @returns The held sections, by key.
 */
function bindChosen(
    chosen: Map<DocumentSection, ReadSection>,
    codecs: CodecRegistry,
    plan: BindPlan,
    bindOther: boolean,
    problems: DocumentProblem[],
): Map<string, HeldSection> {
    const held = new Map<string, HeldSection>();
    for (const [name, section] of [...chosen]) {
        if (codecs[name]?.bound !== true) {
            continue;
        }

        const bound = section.header.bindsTo?.data;
        const binding = bindingOf(bound, plan);
        if (binding === "held") {
            held.set(name, { value: section.header, reason: "data" });
            problems.push({
                code: "W_SECTION_KEPT",
                params: { section: name, version: section.header.version, reason: "data" },
            });
            chosen.delete(name);
        } else if (binding === "other-data" && !bindOther) {
            problems.push({
                code: "W_DATA_MISMATCH",
                params: { section: name, data: typeof bound === "string" ? bound : null },
            });
            chosen.delete(name);
        }
    }

    return held;
}

/**
 * After an open's sections are in: a style tree that never had the Timeline Hidden row keeps its
 * record false, as its migrated version 1 file said, and a project whose starting cameras are not
 * written yet gets them after its own views, as a new project does.
 * @param session - The session.
 * @param tx - The open's transaction.
 * @param once - The settings section's `writtenOnce` flags.
 * @param heldBack - Whether the open wrote the Timeline Hidden record true only to hold the row back.
 */
async function writeOnceRows(
    session: GraphSession,
    tx: TransactionScope,
    once: ReturnType<typeof writtenOnceOf>,
    heldBack: boolean,
): Promise<void> {
    if (once.timelineHiddenAdded === false) {
        // Unset when the open wrote it true only to hold the row back: it reads false.
        await tx.config.set({ timelineHiddenAdded: heldBack ? undefined : false });
    }

    const starting = startingCamerasOf(dispatcherOf(session));
    if (starting !== null && !tx.config.startingCamerasWritten) {
        await tx.execute({ op: "view.starting", views: starting });
    }
}

/**
 * Apply a parsed version 2 document to the session: every chosen section through its codec, in
 * apply order, as one transaction. A data section in replace mode, loaded or held, opens a project
 * and starts the history; a held one clears the old data and holds the sections bound to it.
 * @param session - The session.
 * @param codecs - The codecs.
 * @param parsed - The document.
 * @param choices - What to load.
 * @param hooks - What the project lends.
 * @returns Whether the data was replaced, the parts restored and the problems.
 */
export function openDocument2(
    session: GraphSession,
    codecs: CodecRegistry,
    parsed: ParsedDocument,
    choices: OpenChoices,
    hooks: OpenHooks,
): Promise<{ replaced: boolean; restored: ProjectSlice[]; problems: DocumentProblem[] }> {
    return whileOpening(session, () => applyDocument(session, codecs, parsed, choices, hooks));
}

/**
 * `openDocument2`, inside `whileOpening`.
 * @param session - The session.
 * @param codecs - The codecs.
 * @param parsed - The document.
 * @param choices - What to load.
 * @param hooks - What the project lends.
 * @returns Whether the data was replaced, the parts restored and the problems.
 */
async function applyDocument(
    session: GraphSession,
    codecs: CodecRegistry,
    parsed: ParsedDocument,
    choices: OpenChoices,
    hooks: OpenHooks,
): Promise<{ replaced: boolean; restored: ProjectSlice[]; problems: DocumentProblem[] }> {
    const problems: DocumentProblem[] = [...parsed.problems];
    const asked = choices.sections === undefined ? undefined : new Set(choices.sections);
    const chosen = new Map<DocumentSection, ReadSection>(
        [...parsed.sections].filter(([name]) => asked === undefined || asked.has(name)),
    );
    const dataMode = choices.dataMode ?? "replace";
    // A bound section binds to the data this open brings, or to the data already open.
    const plan = bindPlanOf(parsed, choices, documentStateOf(session).dataId);
    const { replaced, data, openDataId } = plan;
    const heldBound = bindChosen(chosen, codecs, plan, choices.bindOtherData === true, problems);

    if (replaced) {
        hooks.beforeReplace();
        // Nothing the open project held, kept or stamped reaches the new one.
        forgetDocument(session);
    }

    const state = documentStateOf(session);
    const restored = new Set<ProjectSlice>();
    const loaded = new Set<DocumentSection>(chosen.keys());
    const options: TransactionOptions = {
        fact: { code: replaced ? "project.open" : "document.open", params: replaced ? { name: hooks.name } : {} },
        ...(replaced ? { starts: true } : {}),
        // The file's commands, not the reader's, as a version 1 open's are.
        trigger: "project",
    };
    const once = writtenOnceOf(chosen.get("settings")?.body);
    let carriesStyle = false;
    await session.transaction(
        replaced ? "Open project" : "Open document",
        async (tx) => {
            if (replaced) {
                // Nothing of the project it replaces stays: its layers, notes, sets, runs, views
                // and data go before the file's are read.
                await (hooks.clear ?? ((scope) => (data === undefined ? scope.data.clear() : Promise.resolve())))(tx);
                // What a project gets once is never saved: it counts as written when the file
                // carries the section that holds it, loaded or held (spec 8.2 rule 2). Set before
                // the data brings a time field, so the Timeline Hidden row is written at most once.
                const carries = (name: DocumentSection): boolean =>
                    chosen.has(name) || parsed.held.has(name) || heldBound.has(name);
                carriesStyle = carries("style");
                // A migrated version 1 file says what its own file said (settings `writtenOnce`).
                await tx.config.set({
                    name: hooks.name,
                    // A migrated file's false waits for its sections (writeOnceRows): written now,
                    // the time field of the project it replaces would bring the row.
                    timelineHiddenAdded: carries("style") || once.timelineHiddenAdded !== undefined,
                    startingCamerasWritten: once.startingCamerasWritten ?? carries("view"),
                });
            }

            if (!replaced && choices.styleMode === "replace" && chosen.has("style")) {
                // The style section takes the place of every row of the open project's style tree;
                // the element's own layers stay, as a project open leaves them.
                for (const row of tx.styles.tree()) {
                    await tx.styles.deleteRow(row.id);
                }
            }

            for (const name of APPLY_ORDER) {
                const section = chosen.get(name);
                const codec = codecs[name];
                if (section === undefined || codec === undefined) {
                    continue;
                }

                const context: ReadContext = {
                    session,
                    problems,
                    // Built after the data loads, so the references are the new data's.
                    refs: lazyRefs(session),
                    dataId: () => openDataId ?? dataIdOf(state),
                    buildStamp: () => dataBindingOf(session),
                    sections: loaded,
                    tx,
                    rerun: choices.rerun ?? true,
                    rerunOf: (id) => choices.runs?.[id],
                    applyRecipe: choices.applyRecipe === true,
                    dataMode,
                    restored,
                    other: (other) => chosen.get(other),
                    canned: hooks.canned,
                    restoreDerived: hooks.restoreDerived,
                    ...(choices.columns === undefined ? {} : { columns: choices.columns }),
                };
                await codec.read(section, context);
                rememberUnknownMembers(state, name, section, codec);
            }

            if (replaced) {
                await writeOnceRows(session, tx, once, !carriesStyle);
            }
        },
        options,
    );

    if (replaced) {
        state.dataId = openDataId ?? newDocumentId();
        hooks.opened?.();
        await rememberBaselines(session, codecs, chosen, choices.rerun ?? true, hooks.isDerived ?? (() => false));
    }

    await rememberOpened(state, parsed, loaded, replaced ? new Map([...parsed.held, ...heldBound]) : undefined);
    // A project opened: `session.graphs` holds the file's later graphs, and writes them on save.
    const { graphs: _listed, ...wrapper } = parsed.wrapper;
    const shared = parsed.graphs?.shared ?? {};
    if (
        replaced &&
        graphsFileOf(session)?.opened(parsed.graphs, (graph) => graphFile(wrapper, graph, shared)) === true
    ) {
        const { graphs: _taken, ...kept } = state.wrapper.kept;
        state.wrapper = { ...state.wrapper, kept };
    }

    return { replaced, restored: [...restored], problems };
}
