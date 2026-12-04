/**
 * @file The project file: the whole session saved as one graphty document, and opened again.
 *
 * A project file is a `graphty-document` (design/documents/container.md) holding every member:
 * the data (`graphty-data`), the settings, layout, filter, sets and views (`graphty-session`),
 * where each node stands (`graphty-arrangement`), every finished run as the command that started it
 * (`graphty-results`), the style layers (`graphty-style`), the notes (`graphty-notes`) and the
 * selection (`graphty-view-state`, never required to open the file), and the model files a layer
 * names (`graphty-assets`, required when present). A saved run names its algorithm and options and
 * is computed again on open; its result is not saved (design/owner-standing-rules.md, rule 6).
 *
 * Nothing here writes words for a reader. Every problem is a code and its values.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM: the session entry point reaches it.
 */

import { fromEdgeArrays } from "@graphty/graph-format";
import { GENERATOR_CATALOG } from "@graphty/graph-samples";

import { withStateMode } from "../camera/mode";
import { isCameraViewName } from "../camera/names";
import type { Tour } from "../camera/tour";
import type { CameraState } from "../camera/types";
import { sourceDescriptors } from "../catalog/sources";
import {
    type EdgeId,
    type FilterStep,
    type NodeId,
    PROJECT_FILE,
    type RuleTree,
    type RunId,
    type Scope,
    type Selector,
    type SetDefinitionInput,
    type SourceKey,
    type StyleDocument,
} from "../catalog/types";
import { otherIdSpelling } from "../data/nodeIdSpelling";
import { type GraphtyErrorCode, type GraphtyWarningCode } from "../errors/codes";
import { GraphtyError, isGraphtyError } from "../errors/GraphtyError";
import { ANNOTATIONS_VALUE, drawnAnnotationsOf } from "./annotations";
import type { AssetsApiInternal } from "./assets/AssetsApi";
import {
    assetChoices,
    ASSETS_MEMBER,
    assetsMember,
    type AssetStorage,
    type ProjectAssetChoice,
    restoreAssets,
    withAcceptedAssetIds,
} from "./assets/projectMember";
import { COLUMNS_VALUE, type ColumnSettings } from "./commands/data";
import { shaderIdsIn } from "./commands/shaderCopies";
import type { DataStepsSetCommand } from "./commands/source-steps";
import { type CameraService, startingCamerasOf } from "./commands/view";
import type { SessionData } from "./data";
// The rest of document2/ is imported on demand from
// document2/onDemand.ts where a version 2 file is saved or opened, so it stays out of the main entry.
import { DTYPES, newDocumentId } from "./document2/basics";
import type { ProjectFileHandle } from "./document2/codecs/fileHandles";
import type { OpenChoices } from "./document2/document";
import type { ProjectFileFacts, ProjectSaveFacts } from "./document2/facts";
import type { DocumentCode, DocumentProblem, DocumentSection, SourceStorage } from "./document2/types";
import { expandedGraph, type SavedCollapse } from "./groups";
import { ISSUES_VALUE, type IssueState } from "./issues";
import { loadLineOf } from "./loadLine";
import type { NetworkApiInternal } from "./network";
import { parentIdsExtension, withParentIds } from "./parentIds";
import { projectBoundary } from "./project/boundary";
import type { Dispatcher, TransactionOptions } from "./project/Dispatcher";
import { ELEMENT_VERSION, type RunExecutionContext, type RunExecutor, type RunOutcome } from "./runs";
import type { RunLiveScope } from "./runs/types";
import { edgeSpaceOf } from "./scope/spaces";
import type { CodedFact } from "./shared";
import { SOURCE_RECORD_MEMBER, sourceLoadsOf, SOURCES_MEMBER_VERSION } from "./sources/ids";
import {
    type LoadFacts,
    readSourcesMember,
    redactedParams,
    redactUrl,
    type ReferenceEntry,
    savedLoads,
    type SourcesRead,
    type SourcesWrite,
} from "./sources/member";
import { isProvenance, type Provenance } from "./sources/provenance";
import { fillReferences, type LeaveOut, planLeaveOut, REF_KEY, unreadLoads } from "./sources/references";
import { compileRecords } from "./sources/steps/compile";
import { applyEdit, EMPTY_STEPS } from "./sources/steps/project";
import { computeFingerprint } from "./statistics";
import { upgradeStorePaths } from "./storePaths";
import { oldLookColumns, rewriteOldPaths } from "./styles/fileStyles/oldLooks";
import type {
    DataSourceInput,
    GraphSession,
    LoadChoices,
    LoadDraft,
    LoadedSource,
    ProjectConfigPatch,
    ProjectSlice,
    SavedView,
    ScoreTerm,
    StartingCamera,
    TransactionScope,
} from "./types";
import { type LabelledValue, valueFromText, valueLabelOf } from "./valueLabels";
import { CONDITIONS_VERSION, readSavedConditions } from "./visibility/conditions";
import { assertVisibility, type TimeWindow } from "./visibility/filter";
import type { SessionVisibilityApi } from "./visibility/VisibilityApi";
import { wholeGraph } from "./working/graphs";

/** The container's `kind`. */
const DOCUMENT_KIND = "graphty-document";

/** The container version, and the version of every member kind, this element reads and writes. */
const VERSION = 1;

/** The largest file `open` reads unless told otherwise: 256 MiB. */
const DEFAULT_FILE_BYTES = 256 * 1024 * 1024;

/** The deepest nesting `open` reads. */
const MAX_DEPTH = 64;

/** The largest value one extension may hold, as JSON text. */
const MAX_EXTENSION_BYTES = 64 * 1024;

/** The member kinds a project file writes, in the order it writes them. */
const MEMBER_KINDS = [
    "graphty-data",
    "graphty-session",
    "graphty-arrangement",
    "graphty-results",
    "graphty-style",
    "graphty-notes",
    "graphty-view-state",
    "graphty-assets",
    // Experimental: the loads from network sources (design/graph-io/network-sources-design.md 16.1).
    "graphty-sources",
] as const;

/** One of the member kinds a project file writes. */
type MemberKind = (typeof MEMBER_KINDS)[number];

/** The members a reader cannot open the file correctly without. */
const REQUIRED: readonly MemberKind[] = ["graphty-data", "graphty-session", "graphty-results"];

/**
 * The `requires` of a document holding these members: the assets member joins the members every
 * project requires when there is one, because its layers would draw without their models.
 * @param members - The members.
 * @returns The kinds.
 */
export function requiresOf(members: readonly Record<string, unknown>[]): readonly string[] {
    return members.some((member) => member.kind === ASSETS_MEMBER) ? [...REQUIRED, ASSETS_MEMBER] : REQUIRED;
}

/** A member kind's form: `graphty-` and a name, or a reverse-domain name. */
const MEMBER_KIND_FORM = /^(graphty-[a-z][a-z0-9-]*|[a-z0-9-]+(\.[a-z0-9-]+)+)$/i;

/** An extension's name: reverse-domain, and not one graphty-element reserves. */
const EXTENSION_NAME = /^(?!graphty(\.|$))[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

/**
 * Something about a save or an open, as a code and the values it is about.
 *
 * The codes are the element's error and warning codes, and two shader codes: `shader.unknown`, a
 * shader use an opened file names whose text it does not carry or that does not read, dropped
 * while the rest opens (`slice` `"styles"` with the layer's `id` and the `channel`, or `slice`
 * `"config"` with `channel` `"background"`; `shader` names the id); and `shader.not-saved`, a
 * shader the saved file names but does not carry (`id`). The params a project problem may carry:
 * `slice` (the {@link ProjectSlice} it concerns), `id` (the run, layer or set), `index` (the
 * member's position in the file), `kind` (the member's kind), `found` (a version), `needs` (the
 * paths a layer reads that nothing answers) and `pointer` (a JSON pointer inside a member).
 */
export type ProjectProblem = CodedFact<
    GraphtyErrorCode | GraphtyWarningCode | DocumentCode | "shader.unknown" | "shader.not-saved"
>;

export type { AssetStorage, ProjectAssetChoice } from "./assets/projectMember";
export type { ProjectFileHandle } from "./document2/codecs/fileHandles";
export type { SectionBinding } from "./document2/document";
export type {
    DocumentBindFacts,
    DocumentHeldFacts,
    DocumentHeldReason,
    DocumentSectionAbout,
    DocumentSectionFacts,
    DocumentSectionNeed,
    ProjectFileFacts,
    ProjectFileRun,
    ProjectFileSection,
    ProjectFileSource,
    ProjectSaveFacts,
    ProjectSaveSection,
    ProjectSourceChoice,
    ProjectSourceKind,
} from "./document2/facts";
export type {
    DocumentCode,
    DocumentSection,
    SourceEmbeddedReason,
    SourceStorage,
    SourceUnavailableReason,
} from "./document2/types";

/** How `project.save` writes the file. */
export interface ProjectSaveOptions {
    /** Members to leave out of the file. Default: none. */
    readonly leaveOut?: readonly ("graphty-style" | "graphty-notes" | "graphty-view-state")[];
    /**
     * Your own data to store in the file, under reverse-domain names (`"com.example.app"`), at
     * most 64 KB of JSON each. `open` hands them back untouched. Names starting `graphty` are
     * reserved.
     */
    readonly extensions?: Readonly<Record<string, unknown>>;
    /**
     * Whether the save clears `dirty` at once. Pass `false` when you write the file yourself,
     * then call `project.markSaved(saved)` once the write succeeded: a failed write leaves the
     * project dirty, and so does any change made while the write was under way. Default `true`.
     */
    readonly markSaved?: boolean;
    /**
     * How to keep each model or picture a layer names by URL, by that URL: `"embed"` writes its
     * files into the project (the default), so it opens offline; `"url"` writes only the URL and
     * the file's digest, so the file is fetched again when the project opens (after the reader
     * allows it) and reported with `W_MODEL_CHANGED` when it is no longer the same file.
     * `session.assets.list()` gives each asset's `url`, and `project.assetChoices()` lists the ones
     * to ask about. A URL with no entry is kept as the project last kept it
     * (as the file it was opened from, or the last written save that had an entry for it), else
     * embedded.
     */
    readonly assets?: Readonly<Record<string, AssetStorage>>;
    /**
     * The file format: `1` (the default) or `2`, the version 2 format of `spec/README.md` in the
     * package.
     * @since 3.40.0
     */
    readonly format?: 1 | 2;
    /**
     * Version 2 only: the sections to write. Default every section but `results`.
     * @since 3.40.0
     */
    readonly sections?: readonly DocumentSection[];
    /**
     * Version 2 only: `"full"` (the default) writes a full file holding the sections;
     * `"section"` writes the one section in `sections` as a section file.
     * @since 3.40.0
     */
    readonly form?: "full" | "section";
    /**
     * Version 2 only: also write the results section. Default false: opening reruns the runs.
     * @since 3.40.0
     */
    readonly results?: boolean;
    /**
     * Version 2 only: per source, by its load key (`session.data.sources()[i].key`) or its
     * record id in a file it was opened from, whether its rows are written into the file
     * (`"embedded"`) or only referenced (`"referenced"`), its file or URL read again on open.
     * Default: as the source was read, embedded for one never saved. A source whose rows are not
     * its bytes alone (the reader edited them, another load also supplied them, or several tables
     * were read as one), and one of a kind no open reads again (a dataset, a network source), is
     * embedded and reported `W_SOURCE_EMBEDDED` (`params.reason`); a file source with no path
     * (see `paths`), `W_SOURCE_NO_PATH`. A key that names no source is refused with
     * `E_OPTION_RANGE`.
     *
     * ```ts
     * const [source] = session.data.sources();
     * const { text } = await session.project.save({ format: 2, embed: { [source.key]: "referenced" } });
     * ```
     * @since 3.40.0
     */
    readonly embed?: Readonly<Record<string, SourceStorage>>;
    /**
     * Version 2 only: per file source, by load key or record id, its path relative to the folder
     * the project file is saved in (`"data/friends.csv"`), so it can be referenced; an open
     * resolves it against its `location` option. A path that is absolute or climbs above that
     * folder, or a key that names no source, is refused with `E_OPTION_RANGE`.
     * @since 3.40.0
     */
    readonly paths?: Readonly<Record<string, string>>;
    /**
     * Version 2 only: per file source, by load key or record id, a browser file handle (File System
     * Access) to reference it by when it has no path. A handle cannot be written into a file, so
     * graphty-element keeps it in this browser, keyed by the source and its copy, and writes the
     * source with no `path`; reopening in this browser reads the file through it, checking its
     * permission without prompting (`W_SOURCE_UNAVAILABLE` reason `needs-permission` until
     * `data.refresh` asks), and elsewhere lists the source as needing a file. A re-save keeps the
     * handle it was opened with. A key that names no source is refused with `E_OPTION_RANGE`.
     *
     * ```ts
     * const [handle] = await window.showOpenFilePicker();
     * await session.data.import({ type: "csv", config: { file: await handle.getFile() } });
     * const [source] = session.data.sources();
     * await session.project.save({ format: 2, embed: { [source.key]: "referenced" }, handles: { [source.key]: handle } });
     * ```
     * @since 3.40.0
     */
    readonly handles?: Readonly<Record<string, ProjectFileHandle>>;
    /**
     * Version 2 only: the URL of the file being saved. Every file path an opened project read is
     * written relative to its folder, resolved against the file the project was opened from; a
     * file outside that folder loses its path (`W_SOURCE_NO_PATH`): a built source is embedded, a
     * copy stays a copy, a held one is written with no path, so reopening lists it as needing a
     * file. Absent, no path read is written: each loses its path the same way.
     * @since 3.40.0
     */
    readonly location?: string;
    /**
     * Version 2 only: write the recipe from the session's state even when the session holds a
     * recipe opened from a file, which is otherwise written back as read. Default false.
     * @since 3.40.0
     */
    readonly rewriteRecipe?: boolean;
}

/** What the session lends the project file for the loads. */
interface NetworkSourceRecords {
    /**
     * Take what an opened project's `graphty-sources` member held; its network loads wait until
     * they are run.
     * @param read - what the member held, or undefined when the file holds none
     * @param autosave - whether the file is the reader's own work (`ProjectOpenOptions.ownWork`)
     */
    restore(read: SourcesRead | undefined, autosave: boolean): void;
}

/** The versions of a member kind this element reads, where they are not just {@link VERSION}. */
const READS: Partial<Record<string, readonly number[]>> = { [SOURCE_RECORD_MEMBER]: [1, SOURCES_MEMBER_VERSION] };

/**
 * What a session's project file writes about its loads.
 * @param session - The session.
 * @param references - What the entries of the referenced loads whose rows the save leaves out say.
 * @returns The sources member and the ids of each record's loads, or undefined for a session
 *     that keeps no load records (one this module did not build).
 */
export function sourcesFileOf(
    session: GraphSession,
    references?: ReadonlyMap<SourceKey, ReferenceEntry>,
): SourcesWrite | undefined {
    const data = session.data as Partial<Pick<SessionData, "sourceFile">>;
    return typeof data.sourceFile === "function" ? data.sourceFile(references) : undefined;
}

/**
 * Hear every change to a session's load records (a load, a next page, a refresh, an expansion),
 * including those that change no row.
 * @param session - The session.
 * @param listener - Called after each change.
 * @returns Stops listening; a session that keeps no load records never calls it.
 */
export function onSourceRecords(session: GraphSession, listener: () => void): () => void {
    const { ledger } = session.data as Partial<Pick<SessionData, "ledger">>;
    ledger?.changed.add(listener);
    return () => ledger?.changed.delete(listener);
}

/** Where the project was last saved: a history step, and whether that step has changed since. */
interface SavePoint {
    step: string | null;
    lost: boolean;
    /** Later saves have larger numbers, so an older save never replaces a newer one. */
    readonly seq: number;
}

/** What `project.save` wrote. */
export interface ProjectSaveReport {
    /** The file's size in bytes, as UTF-8. */
    readonly bytes: number;
    /** The member kinds written, in file order. */
    readonly written: readonly string[];
    /**
     * What the element could not write, as codes: a run still computing is `W_RUN_PENDING` with
     * its `id`. What you chose to leave out with the `leaveOut` option is not listed here.
     */
    readonly leftOut: readonly ProjectProblem[];
}

/** The file `project.save` produced. */
export interface SavedProject {
    /** The file's text: a graphty document, to be saved as `<name>.graphty.json`. */
    readonly text: string;
    readonly report: ProjectSaveReport;
}

/** How `project.open` reads a file. */
export interface ProjectOpenOptions {
    /**
     * Discard the session's unsaved changes: open a project over them. Without it, opening a project while
     * `project.dirty` is true is refused with `E_UNSAVED_CHANGES`.
     */
    readonly discard?: boolean;
    /** The file's name, for the project's name when the file holds none. A `File`'s own name is used otherwise. */
    readonly fileName?: string;
    /**
     * For a document that is not a project: `"step"` (the default) adds its contents as one
     * undoable step; `"start"` makes the session after it where the history starts, as
     * `ImportOptions.history` does for a load. A project always starts the history.
     */
    readonly history?: "step" | "start";
    /**
     * For a data file: how it is read into its draft, as `session.data.prepare`'s options of the
     * same names -- `onto: "graph"` to join it onto the graph, `guess: "values"` to guess its
     * roles from the values too. Default: as `prepare` with no options.
     * @since 3.34.0
     */
    readonly draft?: { readonly onto?: "graph"; readonly guess?: "names" | "values" };
    /**
     * For a data file whose format sets every column's role (a graph format such as GraphML, GEXF
     * or GML; never a table such as CSV): load it at once with these choices, as `draft.load()`
     * takes them, instead of reading it into a draft. The first nodes of a large file are drawn
     * while the rest is still being read. The report then says `loaded: true` and holds no
     * `draft`. A table is read into a draft as without this option.
     * @since 3.40.0
     */
    readonly load?: LoadChoices;
    /**
     * The file is the reader's own work coming back: a project this application saved to storage
     * only it writes (its autosave, its own list of projects saved in the browser), never a file
     * that came from anywhere else. Its network loads that already ran stay live, and only those
     * still waiting when it was saved wait again. Default false: a file cannot approve its own
     * fetches, so every network load it records waits for `session.data.runPendingSourceLoad`.
     */
    readonly ownWork?: boolean;
    readonly limits?: {
        /** The largest file to read, in bytes. Default 256 MiB. */
        readonly fileBytes?: number;
    };
    /**
     * Version 2 only: the sections of a full file to load. Default all.
     * @since 3.40.0
     */
    readonly sections?: readonly DocumentSection[];
    /**
     * Version 2 only: whether layouts and algorithms run again on open. Default true; false
     * restores the saved results instead. EXPERIMENTAL.
     * @since 3.40.0
     */
    readonly rerun?: boolean;
    /**
     * Version 2 only: per run id, and `"layout"` for the layout, whether it reruns on open (true)
     * or its saved results are restored (false), over `rerun`. A run its file marks not replayable
     * never reruns. `project.inspect` lists the runs. EXPERIMENTAL.
     * @since 3.40.0
     */
    readonly runs?: Readonly<Record<string, boolean>>;
    /**
     * Version 2 only: whether a data section replaces the open data (`"replace"`, the default,
     * opening a project) or is added as another source (`"add"`). EXPERIMENTAL.
     * @since 3.40.0
     */
    readonly dataMode?: "replace" | "add";
    /**
     * Version 2 only: whether a style section opened onto the open project replaces the rows of its
     * style tree (`"replace"`), as one undoable step with the section's layers, or is added beside
     * them (`"add"`, the default). The element's own layers stay either way. A file that opens as
     * a project replaces everything regardless. EXPERIMENTAL.
     * @since 3.40.0
     */
    readonly styleMode?: "replace" | "add";
    /**
     * Version 2 only: load a results, notes or view section written on other data, binding its
     * references by key. Default false: it is reported as `W_DATA_MISMATCH` and not loaded.
     * EXPERIMENTAL.
     * @since 3.40.0
     */
    readonly bindOtherData?: boolean;
    /**
     * Version 2 only: the open data's column for each column a style section names, by table --
     * the column mapping step's answer, such as `{ node: { amount: "amount_usd" } }`. Every column
     * the section's layers read under a listed name reads the mapped one; a column it does not
     * list is read as written. `inspect` takes it too, so each column need's `found` is for its
     * mapped column. A name mapped to anything but non-empty text is refused with
     * `E_OPTION_RANGE` (`details.option` `"columns"`). EXPERIMENTAL.
     * @since 3.40.0
     */
    readonly columns?: {
        /** Node columns: each name a style section reads, mapped to the open data's column. */
        readonly node?: Readonly<Record<string, string>>;
        /** Edge columns: each name a style section reads, mapped to the open data's column. */
        readonly edge?: Readonly<Record<string, string>>;
    };
    /**
     * Open a version 1 file through its migration to version 2. Default false: a version 1 file is
     * read as before.
     * @since 3.40.0
     */
    readonly migrate?: boolean;
    /**
     * Version 2 only: apply a recipe the file holds to the data open now -- its filters, sets,
     * runs and layout, in order -- instead of only keeping it for the next save. Default false.
     * `session.recipes.apply` opens a recipe this way.
     * @since 3.40.0
     */
    readonly applyRecipe?: boolean;
    /**
     * Version 2 only: the URL of the file being opened, which a referenced source's relative
     * `url` or `path` is resolved against. Without it, a referenced source with a relative
     * address supplies nothing and is reported `W_SOURCE_UNAVAILABLE` (`reason: "needs-file"`).
     * EXPERIMENTAL.
     * @since 3.40.0
     */
    readonly location?: string;
    /**
     * Version 2 only: let the open fetch the referenced sources the file names by URL (resolved
     * against `location`). A file cannot approve its own fetches, so the default is `ownWork`:
     * without it, a source that would be fetched supplies nothing and is reported
     * `W_SOURCE_UNAVAILABLE` (`reason: "needs-permission"`) and is held until `data.refresh`
     * fetches it. Nothing is fetched for a data section the open does not build. Each source is
     * read no further than `limits.fileBytes` (`reason: "too-large"`). A source whose bytes changed
     * since the save is held too (`reason: "copy-changed"`), never rebuilt on open. EXPERIMENTAL.
     * @since 3.40.0
     */
    readonly fetchSources?: boolean;
    /**
     * Version 2 only: files the reader picked for referenced sources, by source id, read in place
     * of fetching them. EXPERIMENTAL.
     * @since 3.40.0
     */
    readonly files?: Readonly<Record<string, Blob>>;
    /**
     * Version 2 only: aborts reading the referenced sources again; the open then rejects with
     * the signal's reason and changes nothing. EXPERIMENTAL.
     * @since 3.40.0
     */
    readonly signal?: AbortSignal;
}

/** What `project.open` did. Frozen. */
export interface ProjectOpenReport {
    /**
     * What the file was: `"project"` (it holds a `graphty-session` member, and replaced the
     * session), `"document"` (a graphty document that is not a project, such as a saved style
     * or notes, whose contents were added to the session) or `"graph"` (a data file -- CSV,
     * GraphML, GML, any format `session.data.import` reads -- read into {@link draft} and not
     * loaded yet).
     *
     * OPEN UNION: later releases add values.
     */
    readonly opened: "project" | "document" | "graph";
    /**
     * The load draft a data file was read into, when `opened` is `"graph"`: what
     * `session.data.prepare` returns for the file. Nothing is in the graph until `draft.load()`.
     */
    readonly draft?: LoadDraft;
    /** True when a data file was loaded at once, as the `load` option asks, rather than read into a draft. */
    readonly loaded?: boolean;
    /** The project's name after the open. */
    readonly name: string | null;
    /** The parts of the project that came back. */
    readonly restored: readonly ProjectSlice[];
    /** Every part that did not come back, or came back changed. Empty when everything did. */
    readonly problems: readonly ProjectProblem[];
    /** The file's extensions, untouched. */
    readonly extensions: Readonly<Record<string, unknown>>;
}

/**
 * Published as `project:status` whenever the project's name or `dirty` changes, and mirrored on the
 * element as `graphty-project-status`. Nothing is published at startup.
 */
export interface ProjectStatus {
    readonly name: string | null;
    readonly dirty: boolean;
}

/** What `open` reads: a `File` or other `Blob`, the file's bytes, or its text (never an address). */
export type ProjectSource = Blob | Uint8Array | string;

/** Saving the whole session to one file, and opening one again. */
export interface ProjectApi {
    /** The project's name: from the file it was opened from, or `rename`. Null until one is given. */
    readonly name: string | null;
    /**
     * The project's identity: an opaque string that a save writes and an open reads back, so a
     * copy of the file is the same project. A new session, and a file that holds none, get a fresh
     * random one. It carries no permission: key the reader's own choices about a project by it
     * (`session.network.setProjectHosts`), kept on the reader's machine.
     */
    readonly id: string;
    /**
     * Whether anything the file saves has changed since the last save or open. Undoing back to
     * that point makes it false again. The selection and the extensions never set it. The first
     * `data.import` into a new session -- one with no history that was never saved or opened --
     * is the starting point, so a graph read from a file or a sample is not an unsaved change;
     * undoing that import sets it. Any later import sets it, like any other change. Until the
     * session is saved or opened, `history.clear()` while it holds no graph makes it new again:
     * what it held is not an unsaved change, and the next import is the starting point.
     */
    readonly dirty: boolean;
    /**
     * Rename the project. One undoable step, which sets `dirty`.
     * @param name - The name, at most 256 characters; blank or null clears it.
     * @returns Settles once the step is recorded.
     */
    rename(name: string | null): Promise<void>;
    /**
     * Save the whole session as a graphty document. Clears `dirty`, unless `markSaved` is false.
     * @param options - What to leave out, and your own extensions.
     * @returns The file's text, and what it holds.
     * @throws A `GraphtyError` (as a rejection) with `E_BAD_COMMAND` for an extension name that
     *     is not reverse-domain or a value over 64 KB.
     */
    save(options?: ProjectSaveOptions): Promise<SavedProject>;
    /**
     * The models and pictures a layer names by URL that a save can either embed or keep by URL,
     * each with its size, the layers naming it and what a save without a choice for it does:
     * what to ask the reader before `save({ assets })`. Samples and assets added from files are
     * not listed; a save always embeds them.
     * @returns One entry per URL, in the order the layers first name them; empty when there is
     *     nothing to ask.
     * @example
     * ```typescript
     * const assets = Object.fromEntries(
     *     session.project.assetChoices().map((choice) => [choice.url, choice.urlRefused ? "embed" : "url"]),
     * );
     * await session.project.save({ assets });
     * ```
     */
    assetChoices(): ProjectAssetChoice[];
    /**
     * Record that a file `save({ markSaved: false })` produced has been written. `dirty` clears
     * unless something changed since that save, and undo returns to it as the save point.
     *
     * Marking a save older than the last one marked, or than the last open, does nothing, and so
     * does marking one twice or one `save` already marked.
     * @param saved - What `save` returned.
     * @example
     * ```typescript
     * const saved = await session.project.save({ markSaved: false });
     * await writable.write(saved.text); // a failed write throws, and the project stays dirty
     * await writable.close();
     * session.project.markSaved(saved);
     * ```
     */
    markSaved(saved: SavedProject): void;
    /**
     * Open a graphty document or a data file: the one intake verb for an "Open..." door, so the
     * caller never decides what a file is. A project replaces the session, with a fresh history;
     * any other graphty document (a style, notes) is added as one undoable step; a data file is
     * read into a load draft (`opened: "graph"`, `draft`), as `session.data.prepare` reads it,
     * and loads when the caller calls `draft.load()`.
     * @param source - The file, its bytes, or its text. Never a URL: nothing is fetched.
     * @param options - Whether to discard unsaved changes, the file's name, the size limit.
     * @returns What came back and what did not.
     * @throws A `GraphtyError` (as a rejection), leaving the session as it was:
     *     `E_UNSAVED_CHANGES` for a project over unsaved changes without `discard`, `E_TOO_LARGE`
     *     past the size limit, the codes `session.data.prepare` refuses a data file with
     *     (`E_UNKNOWN_FORMAT` for a file no format reads, `E_PARSE_FAILED` for one its format
     *     cannot read), `E_UNKNOWN_FORMAT` for embedded data in a dialect other than node-link,
     *     `E_BAD_DOCUMENT` for a malformed document, `E_UNSUPPORTED_VERSION` for a newer one, and
     *     `E_UNSUPPORTED` for one that requires a member kind this element does not read.
     */
    open(source: ProjectSource, options?: ProjectOpenOptions): Promise<ProjectOpenReport>;
    /**
     * What a version 2 save of the session would write, asked before saving: each section with what it holds, whether a save writes it by default, whether
     * it is held, and each source with how a save keeps it and whether it can be referenced; and
     * whether a save with the `sections` and `form` given is the project or a copy. Changes nothing.
     * @param options - The save's `sections` and `form` (for `project`) and the `paths` the host
     *     supplies (for each source's `referable` and `refused`), as `save` takes them.
     * @returns The facts.
     * @throws A `GraphtyError` (as a rejection) with `E_FEATURE_OFF` without the experiment.
     * @example
     * ```typescript
     * const { sections, sources } = await session.project.describe();
     * const embed = Object.fromEntries(sources.filter((s) => s.referable).map((s) => [s.id, "referenced" as const]));
     * await session.project.save({ format: 2, sections: sections.filter((s) => s.saved).map((s) => s.section), embed });
     * ```
     * @since 3.40.0
     */
    describe(
        options?: Pick<ProjectSaveOptions, "sections" | "form" | "paths" | "handles" | "location">,
    ): Promise<ProjectSaveFacts>;
    /**
     * Read a version 2 file without opening it: its sections,
     * held ones and what each bound one binds to, the runs an open would start, and the sources it
     * names. What to ask the reader before `open`.
     * @param source - The file, its bytes, or its text.
     * @param options - `migrate` to read a version 1 file through its migration, and `limits`; the
     *     open's `sections` and `dataMode`, for each bound section's `binding`.
     * @returns The facts, or undefined for a file that is not a version 2 document (a version 1
     *     file without `migrate`, a data file).
     * @throws A `GraphtyError` (as a rejection) with `E_FEATURE_OFF` without the experiment, and
     *     what `open` throws for a file too large or malformed.
     * @since 3.40.0
     */
    inspect(
        source: ProjectSource,
        options?: Pick<ProjectOpenOptions, "migrate" | "limits" | "sections" | "dataMode" | "columns">,
    ): Promise<ProjectFileFacts | undefined>;
}

/**
 * Where an open read its referenced sources from, the files the caller picked and how far, for a
 * later `data.refresh`.
 * @param options - The open's options.
 * @param limit - The most bytes one source may hold.
 * @returns The location, files and limit.
 */
function openedHow(
    options: ProjectOpenOptions,
    limit: number,
): { location?: string; files?: Readonly<Record<string, Blob>>; limit: number } {
    return {
        ...(options.location === undefined ? {} : { location: options.location }),
        ...(options.files === undefined ? {} : { files: options.files }),
        limit,
    };
}

/**
 * Refuse a `columns` open option that maps a name to anything but non-empty text.
 * @param columns - The option.
 * @throws A `GraphtyError` with `E_OPTION_RANGE` (`details.option`, `details.value`).
 */
function checkColumns(columns: ProjectOpenOptions["columns"]): void {
    for (const [table, renames] of Object.entries(columns ?? {})) {
        const bad = Object.entries(renames ?? {}).find(([, to]) => typeof to !== "string" || to === "");
        if (!["node", "edge"].includes(table) || bad !== undefined) {
            const value = bad === undefined ? table : [table, bad[0]].join(".");
            throw new GraphtyError({
                code: "E_OPTION_RANGE",
                message: `The open option columns maps ${value} to no column.`,
                source: "data",
                details: { option: "columns", value },
            });
        }
    }
}

/**
 * Results waiting to be handed to the runs a project open starts, by run id, so a reopened run is
 * not computed again.
 */
export type CannedOutcomes = Map<RunId, RunOutcome>;

/**
 * An executor that answers a run from {@link CannedOutcomes} when one waits for it.
 * @param execute - The executor that does the work otherwise.
 * @param canned - The waiting results.
 * @returns The executor.
 */
export function answeringFromProject(execute: RunExecutor, canned: CannedOutcomes): RunExecutor {
    return (context: RunExecutionContext) => {
        const outcome = canned.get(context.runId);
        if (outcome === undefined) {
            return execute(context);
        }

        canned.delete(context.runId);
        return Promise.resolve(outcome);
    };
}

// ---------------------------------------------------------------------------------------------
// Columns: numbers as little-endian bytes in base64, so Infinity and NaN survive; else JSON
// ---------------------------------------------------------------------------------------------

/** A column as a file holds it. */
type SavedColumn =
    | { readonly dtype: "f64" | "f32" | "i32" | "u8"; readonly data: string; readonly absent?: readonly number[] }
    | readonly unknown[];

/**
 * A column as a file holds it: an all-number column (gaps aside) as f64 bytes, any other as JSON.
 * @param values - One value per row; null or undefined for none.
 * @returns The column.
 */
function encodeColumn(values: readonly unknown[]): SavedColumn {
    const absent: number[] = [];
    let numbers = true;
    values.forEach((value, at) => {
        if (value === null || value === undefined) {
            absent.push(at);
        } else if (typeof value !== "number") {
            numbers = false;
        }
    });
    if (!numbers || absent.length === values.length) {
        return values.map((value) => value ?? null);
    }

    const view = new DataView(new ArrayBuffer(values.length * 8));
    values.forEach((value, at) => {
        view.setFloat64(at * 8, typeof value === "number" ? value : 0, true);
    });
    let binary = "";
    const bytes = new Uint8Array(view.buffer);
    for (let at = 0; at < bytes.length; at += 0x8000) {
        binary += String.fromCodePoint(...bytes.subarray(at, at + 0x8000));
    }

    return { dtype: "f64", data: btoa(binary), ...(absent.length === 0 ? {} : { absent }) };
}

/**
 * Set the rows a column lists as absent to null, ignoring an index outside the column.
 * @param values - The column's values.
 * @param absent - The rows the file lists as having no value.
 */
function markAbsent(values: unknown[], absent: unknown): void {
    for (const at of Array.isArray(absent) ? (absent as unknown[]) : []) {
        if (Number.isInteger(at) && (at as number) >= 0 && (at as number) < values.length) {
            values[at as number] = null;
        }
    }
}

/**
 * A column read back, one value per row; null where a row has none.
 * @param column - The column as the file holds it.
 * @param length - How many rows it must have.
 * @returns The values.
 * @throws A `GraphtyError` with `E_BAD_DOCUMENT` for a column of the wrong shape or length.
 */
function decodeColumn(column: unknown, length: number): unknown[] {
    if (Array.isArray(column) && column.length === length) {
        return column as unknown[];
    }

    const held = column as { dtype?: unknown; data?: unknown; absent?: unknown } | null;
    const reader = typeof held?.dtype === "string" ? DTYPES[held.dtype] : undefined;
    if (reader !== undefined && typeof held?.data === "string") {
        const binary = atob(held.data);
        const [width, read] = reader;
        if (binary.length === length * width) {
            const view = new DataView(Uint8Array.from(binary, (char) => char.codePointAt(0) ?? 0).buffer);
            const values: unknown[] = Array.from({ length }, (_, at) => read(view, at * width));
            markAbsent(values, held.absent);
            return values;
        }
    }

    throw badDocument({ length });
}

/**
 * The error for content that is not what a project file holds.
 * @param details - What names the problem.
 * @returns The error.
 */
function badDocument(details: Readonly<Record<string, unknown>> = {}): GraphtyError {
    return new GraphtyError({
        code: "E_BAD_DOCUMENT",
        message: "This is not a readable graphty document.",
        source: "data",
        details,
    });
}

// ---------------------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------------------

/**
 * The project settings worth saving: everything but who is writing, which belongs to the person,
 * and the name, which the document carries.
 * @param session - The session.
 * @returns The settings as a patch.
 */
function configOf(session: GraphSession): ProjectConfigPatch {
    const { data, runAlgorithmsOnLoad, background, selectionStyle, pinnedStyle, hoveredStyle, layoutBehavior } =
        session.config;
    // Through JSON text, so the settings hold only what the saved file can: no undefined values,
    // so an unset `pinnedStyle` or `hoveredStyle` is left out.
    const text = JSON.stringify({
        data: { algorithms: data.algorithms, directed: data.directed, knownFields: data.knownFields },
        runAlgorithmsOnLoad,
        background,
        selectionStyle,
        pinnedStyle,
        hoveredStyle,
        layoutBehavior,
    });
    return JSON.parse(text) as ProjectConfigPatch;
}

/**
 * The settings that files saved from 2026-10-25 until 2026-11-15 left out when they held their
 * default, with the value that default had. Every save now writes every setting, so a later
 * build that changes a default never changes an older file; one of these files reads its left-out
 * settings back as these frozen values, never as the reading build's defaults.
 */
const ADDED_SETTINGS: readonly (readonly [group: readonly string[], leaf: string, fallback: unknown])[] = [
    [["data", "knownFields"], "edgeWeightMeaning", null],
    [["selectionStyle"], "edgeColor", "#0077BB"],
    [["selectionStyle"], "edgeScale", 2.5],
    [["selectionStyle"], "edgeOpacity", 1],
];

/**
 * The object holding a setting.
 * @param config - The settings.
 * @param group - The path to the object holding the setting.
 * @returns The object, or undefined when one on the way is missing.
 */
function parentOf(config: Record<string, unknown>, group: readonly string[]): Record<string, unknown> | undefined {
    let at = config;
    for (const key of group) {
        if (!isObject(at[key])) {
            return undefined;
        }
        at = at[key];
    }

    return at;
}

/**
 * A file's settings with every added setting it leaves out set to its default, where the file
 * holds the setting's group (a file without `selectionStyle` leaves the session's as it was).
 * @param saved - The settings as the file holds them.
 * @returns A copy with the defaults filled in.
 */
function withAddedDefaults(saved: unknown): Record<string, unknown> {
    const config = isObject(saved) ? structuredClone(saved) : {};
    for (const [group, leaf, fallback] of ADDED_SETTINGS) {
        const parent = parentOf(config, group);
        if (parent !== undefined && !(leaf in parent)) {
            parent[leaf] = fallback;
        }
    }

    return config;
}

/**
 * Check the caller's extensions.
 * @param extensions - The extensions.
 * @returns A JSON copy of them.
 * @throws A `GraphtyError` with `E_BAD_COMMAND` for a reserved or malformed name, or a value too large.
 */
function checkedExtensions(extensions: Readonly<Record<string, unknown>>): Record<string, unknown> {
    const copy: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(extensions)) {
        const text = JSON.stringify(value) as string | undefined;
        if (
            !EXTENSION_NAME.test(name) ||
            text === undefined ||
            new TextEncoder().encode(text).length > MAX_EXTENSION_BYTES
        ) {
            throw new GraphtyError({
                code: "E_BAD_COMMAND",
                message: `The extension "${name}" needs a reverse-domain name not starting "graphty", and a JSON value of at most 64 KB.`,
                source: "data",
                details: { extension: name, limit: MAX_EXTENSION_BYTES },
            });
        }

        copy[name] = JSON.parse(text);
    }

    return copy;
}

/** What the member builders read: the session, its dispatcher, and which run ids the element minted. */
export interface ProjectSources {
    readonly session: GraphSession;
    /** The dispatcher, whose `runs` slice holds each finished run's command. */
    readonly dispatcher: Dispatcher;
    /** Whether the element minted a run's id. */
    readonly isDerived: (id: RunId) => boolean;
}

/**
 * The node and edge ids every member but the data names, in the graph's order. Read from the
 * snapshot and the store's edge ids, never from `session.data.nodes()` or `edges()`, whose frozen
 * records cost most of a save: only the data member pays for them.
 */
export interface GraphIds {
    readonly nodes: readonly NodeId[];
    readonly edges: readonly EdgeId[];
}

/**
 * The graph's node and edge ids, in the order the data member lists the records.
 * @param session - The session.
 * @returns The ids.
 */
export function graphIdsOf(session: GraphSession): GraphIds {
    // With a group collapsed the file holds the graph expanded (see `expandedGraph`).
    const expanded = expandedGraph(session);
    if (expanded !== null) {
        return { nodes: expanded.nodes.map((node) => node.id), edges: expanded.edges.map((edge) => edge.id) };
    }

    const snapshot = wholeGraph(session.data.store);
    const space = edgeSpaceOf(snapshot);
    return {
        nodes: snapshot.ids.toArray(),
        edges: Array.from({ length: snapshot.edgeCount }, (_unused, at) => space.idOf(at)),
    };
}

/**
 * A load's description as a file keeps it: its configuration as the sources member writes a
 * load's params ({@link redactedParams}), and a URL without its user name, password, fragment or
 * the query parameters whose names mark a credential.
 * @param described - The description.
 * @returns It, or a copy with its secrets left out.
 */
function withoutSecrets<T extends { readonly config?: Readonly<Record<string, unknown>> }>(described: T): T {
    const { config } = described;
    if (config === undefined) {
        return described;
    }

    const { url } = config;
    return {
        ...described,
        config: { ...redactedParams(config), ...(typeof url === "string" ? { url: redactUrl(url).address } : {}) },
    };
}

/** The version of the column declarations the session member carries. */
const DECLARATIONS_VERSION = 1;

/** The version of the session member's `columns` field. */
const COLUMNS_VERSION = 1;

/** The version of the session member's `tours` field. */
const TOURS_VERSION = 1;

/**
 * The `graphty-data` member: the records, the direction and the source. The only builder that
 * reads the records.
 * @param session - The session.
 * @param file - What the save writes about the loads; read from the session when not given.
 * @param leaveOut - For `project.save` only: the rows of loads saved as references that the file
 *     writes as placeholders, read again on open. Autosave never passes it: it keeps copies.
 * @returns The member.
 */
export function dataMember(
    session: GraphSession,
    file: SourcesWrite | undefined = sourcesFileOf(session),
    leaveOut?: LeaveOut,
): Record<string, unknown> {
    // Each record names the loads that supplied it, as the sources member's ids (sources.md, "Provenance").
    const withLoads = <T extends Readonly<Record<string, unknown>>>(record: T, supplied: readonly string[]): T => {
        if (file?.member === null || file === undefined) {
            return record;
        }

        const loads = savedLoads(supplied, sourceLoadsOf(record), file);
        const { "_source.loads": _held, ...rest } = record;
        return (loads === undefined ? rest : { ...rest, "_source.loads": loads }) as unknown as T;
    };
    // A collapsed group is saved as the decision (in the session member) over the graph expanded:
    // its members and their edges as they are, never the node and edges standing in for them.
    // A computed column's values are left out: the session member saves its expression, and an
    // open works them out again.
    const expanded = expandedGraph(session);
    const derived = session.data.derivedColumns();
    const computed = (kind: "node" | "edge"): ReadonlySet<string> =>
        new Set(derived.filter((column) => column.kind === kind).map((column) => column.name));
    const nodeKeys = computed("node");
    const edgeKeys = computed("edge");
    // Under the source-steps experiment each record carries its type, at most one (design 3.7).
    const typed = <T extends Readonly<Record<string, unknown>>>(
        record: T,
        kind: "node" | "edge",
        id: NodeId | EdgeId,
    ): T => {
        const type = file?.typeOf?.(kind, id);
        return type === undefined ? record : { ...record, "graphty.types": type === null ? [] : [type] };
    };
    const nodes = (expanded?.nodes ?? session.data.nodes({ scope: "graph" })).map((node) =>
        typed(withLoads(withoutKeys(node, nodeKeys), session.data.sourcesOf(node.id)), "node", node.id),
    );
    // The whole graph, as the nodes are: the file is the original, not what a filter shows.
    const edges = (
        expanded?.edges ?? session.data.edges({ scope: "graph" }).map((edge) => ({ id: edge.id, record: edge }))
    ).map(({ id, record }) => ({
        ...typed(withLoads(withoutKeys(record, edgeKeys), session.data.sourcesOf(id, { kind: "edge" })), "edge", id),
        id,
    }));
    // Where the graph was loaded from, and what the reader named it: not the rows, which are here.
    const source = session.data.source();
    // A staged source is saved with the rest, though no part of the graph yet.
    const sources = session.data.sources({ staged: true });
    // What each load supplied: nodes by id, edges by their position in `links`, as a run's are.
    const provenance: Record<string, { nodes: NodeId[]; edges: number[] }> = {};
    const entry = (key: string): { nodes: NodeId[]; edges: number[] } => (provenance[key] ??= { nodes: [], edges: [] });
    if (sources.length > 0) {
        for (const node of nodes) {
            for (const key of session.data.sourcesOf(node.id)) {
                entry(key).nodes.push(node.id);
            }
        }

        edges.forEach((edge, at) => {
            for (const key of session.data.sourcesOf(edge.id, { kind: "edge" })) {
                entry(key).edges.push(at);
            }
        });
    }

    // A referenced load's row is written as a placeholder in its place, so positions hold on open.
    // So is a row the last open held for a reference it could not read, while it is that load's
    // alone: with the values the reader gave it since, which a reference that comes back keeps.
    const unread = unreadLoads(session);
    const heldFor = (supplied: readonly SourceKey[]): string | undefined =>
        supplied.length === 1 && unread.has(supplied[0]) ? supplied[0] : undefined;
    const placeholder = (
        row: Record<string, unknown>,
        bare: Record<string, unknown>,
        key: string | undefined,
        held: string | undefined,
    ): Record<string, unknown> => {
        if (key !== undefined) {
            return { ...bare, [REF_KEY]: file?.idOf(key) ?? key };
        }

        if (held === undefined) {
            return row;
        }

        const { "_source.loads": _loads, ...edited } = row;
        return { ...edited, ...bare, [REF_KEY]: file?.idOf(held) ?? held };
    };
    const nodeRows: Record<string, unknown>[] = nodes.map((node) =>
        placeholder(node, { id: node.id }, leaveOut?.nodes.get(node.id), heldFor(session.data.sourcesOf(node.id))),
    );
    const links: Record<string, unknown>[] = edges.map(({ id, ...rest }) => {
        const edge: Record<string, unknown> = rest;
        return placeholder(
            edge,
            { source: edge.source, target: edge.target },
            leaveOut?.edges.get(id),
            heldFor(session.data.sourcesOf(id, { kind: "edge" })),
        );
    });

    return {
        kind: "graphty-data",
        version: VERSION,
        format: "json",
        dialect: "node-link",
        // The node-link convention's `directed` key, written only once something settled the
        // direction, so a graph nobody described still opens with nothing said.
        graph: {
            ...(session.data.store.directionSettledBy.by === "unsettled" ? {} : { directed: session.status.directed }),
            nodes: nodeRows,
            links,
        },
        ...(source === null ? {} : { source: withoutSecrets(source) }),
        ...(sources.length === 0 ? {} : { sources: sources.map((each) => withoutSecrets(each)) }),
        ...(Object.keys(provenance).length === 0 ? {} : { provenance }),
        ...parentIdsExtension(nodeRows),
    };
}

/** The version of the `groups` field of the `graphty-session` member. */
const GROUPS_VERSION = 1;

/**
 * The `groups` field of the session member: the collapses and the edges added to a collapsed node.
 * @param session - The session.
 * @returns The field, or nothing when no group is collapsed.
 */
function groupsOf(session: GraphSession): { groups?: Record<string, unknown> } {
    const expanded = expandedGraph(session);
    return expanded === null
        ? {}
        : {
              groups: {
                  version: GROUPS_VERSION,
                  collapsed: expanded.collapsed,
                  ...(expanded.added.length === 0 ? {} : { added: expanded.added.map((each) => each.record) }),
              },
          };
}

/**
 * The fingerprint of the graph the file holds: the session's, or with a group collapsed, the
 * expanded graph's, which is what an open compares the runs against.
 * @param session - The session.
 * @returns The fingerprint.
 */
function savedFingerprint(session: GraphSession): string {
    const expanded = expandedGraph(session);
    if (expanded === null) {
        return session.data.fingerprint();
    }

    const ids = expanded.nodes.map((node) => node.id);
    const row = new Map(ids.map((id, at) => [id, at]));
    const ends = (end: "source" | "target"): Uint32Array<ArrayBuffer> => {
        const out = new Uint32Array(expanded.edges.length);
        expanded.edges.forEach((edge, at) => {
            out[at] = row.get(edge.record[end] as NodeId) ?? 0;
        });
        return out;
    };
    return computeFingerprint(
        fromEdgeArrays({ ids, src: ends("source"), dst: ends("target"), directed: session.status.directed }),
    );
}

/**
 * A record without some keys.
 * @param record - The record.
 * @param keys - The keys to leave out.
 * @returns The record, without those keys (the record itself when there are none).
 */
function withoutKeys<T extends Readonly<Record<string, unknown>>>(record: T, keys: ReadonlySet<string>): T {
    return keys.size === 0
        ? record
        : (Object.fromEntries(Object.entries(record).filter(([key]) => !keys.has(key))) as T);
}

/**
 * The `graphty-session` member: the settings, layout, filter, sets, views and, when any column
 * was declared, what each declared column measures (a field with its own version, so a file
 * without it still opens).
 * @param sources - The session and its dispatcher.
 * @returns The member.
 */
export function sessionMember(sources: ProjectSources): Record<string, unknown> {
    const { session, dispatcher } = sources;
    const annotations = drawnAnnotationsOf(dispatcher.state.graph.values.get(ANNOTATIONS_VALUE));
    const { layout, visibility } = session;
    const columnSettings = dispatcher.state.graph.values.get(COLUMNS_VALUE) as ColumnSettings | undefined;
    const issueState = dispatcher.state.graph.values.get(ISSUES_VALUE) as IssueState | undefined;
    const columns = [...dispatcher.state.attributes].map(([key, declaration]) => {
        const split = key.indexOf(":");
        return { kind: key.slice(0, split), name: key.slice(split + 1), ...declaration };
    });
    return {
        kind: "graphty-session",
        version: VERSION,
        id: session.project.id,
        config: configOf(session),
        layout: { id: layout.id, engine: layout.engine, options: layout.options, dimension: layout.dimension },
        visibility: {
            filter: visibility.filter,
            window: visibility.window,
            showContext: visibility.showContext,
            // Written only when there are steps, so a project without them saves as before. The
            // steps are the keep and exclude conditions, so an older reader hides the same.
            ...(visibility.steps.length === 0 ? {} : { steps: visibility.steps }),
            // Additive and versioned: an older reader ignores it and loses only the select conditions.
            ...(visibility.conditions.length === 0
                ? {}
                : { conditions: { version: CONDITIONS_VERSION, list: visibility.conditions } }),
            // Written only when set, so a project without a timeline saves as before.
            ...(dispatcher.state.visibility.playback === undefined || dispatcher.state.visibility.playback === null
                ? {}
                : { playback: dispatcher.state.visibility.playback }),
            // What lies outside the time window draws only as its style layers say, so an open
            // never brings these layers "up to date" again (`outsideWindowLayers`). A file without
            // it was saved before.
            outsideByLayers: true,
            // Written only when a node is hidden from the drawing, so a project without saves as before.
            ...((dispatcher.state.visibility.hidden ?? []).length === 0
                ? {}
                : { hidden: dispatcher.state.visibility.hidden }),
        },
        // Whether the timeline has written its Timeline Hidden row, always written (outside `config`, so
        // an older reader ignores it): a file without it was saved when every project with the
        // starting rows had the row (`timelineRowWritten`).
        timelineHiddenAdded: session.config.timelineHiddenAdded,
        // Whether the session's starting cameras were written into this project, so an open never
        // writes them again; outside `config`, like `timelineHiddenAdded`.
        startingCamerasWritten: session.config.startingCamerasWritten,
        sets: session.sets.list().map((set) => ({ id: set.id, name: set.name, definition: set.definition })),
        views: viewEntriesOf(session.views, dispatcher.services.camera),
        // Additive and versioned, written only when a tour is saved: an older reader ignores it.
        ...(session.tours.size === 0
            ? {}
            : {
                  tours: {
                      version: TOURS_VERSION,
                      list: [...session.tours].map(([name, tour]) => ({ name, ...tour })),
                  },
              }),
        // Written only when a value is named, so a project without names saves as before.
        ...(dispatcher.state.valueLabels.size === 0
            ? {}
            : {
                  // Version 1 spells each value as text, as files saved before did.
                  valueLabels: [...dispatcher.state.valueLabels].map(([key, label]) => {
                      const { path, value } = valueLabelOf(key);
                      return { path, value: String(value), label };
                  }),
              }),
        ...(columns.length === 0 ? {} : { declarations: { version: DECLARATIONS_VERSION, columns } }),
        // Additive: a project with no annotations writes nothing here.
        ...(annotations === null
            ? {}
            : { [ANNOTATIONS_VALUE]: { scale: annotations.scale, annotations: annotations.annotations } }),
        // The hidden columns, the types columns were given and the renames, when any was made.
        ...(columnSettings === undefined
            ? {}
            : {
                  columns: {
                      version: COLUMNS_VERSION,
                      hidden: columnSettings.hidden,
                      types: columnSettings.types,
                      renamed: columnSettings.renamed,
                  },
              }),
        // The data issues: what the loads saw, the ignored issues and the kept repeats, when any.
        ...(issueState === undefined ? {} : { issues: { version: ISSUES_VERSION, ...issueState } }),
        // The computed columns, by their expressions: their values are worked out again on open.
        ...(session.data.derivedColumns().length === 0
            ? {}
            : { derived: { version: DERIVED_VERSION, columns: session.data.derivedColumns() } }),
        // The collapsed groups, as decisions made again on open; absent when none is collapsed.
        ...groupsOf(session),
    };
}

/**
 * The `graphty-arrangement` member: where each placed node stands, and which are pinned.
 * @param session - The session.
 * @param ids - The graph's ids.
 * @returns The member.
 */
export function arrangementMember(session: GraphSession, ids: GraphIds): Record<string, unknown> {
    const expanded = expandedGraph(session);
    if (expanded !== null) {
        return {
            kind: "graphty-arrangement",
            version: VERSION,
            ids: expanded.positions.map((entry) => entry.id),
            x: encodeColumn(expanded.positions.map((entry) => entry.x)),
            y: encodeColumn(expanded.positions.map((entry) => entry.y)),
            z: encodeColumn(expanded.positions.map((entry) => entry.z ?? 0)),
            pins: expanded.pinned,
        };
    }

    const placed: NodeId[] = [];
    const xs: number[] = [];
    const ys: number[] = [];
    const zs: number[] = [];
    const at = { x: 0, y: 0, z: 0 };
    ids.nodes.forEach((id, index) => {
        if (session.positions.isPlaced(index)) {
            session.positions.read(index, at);
            placed.push(id);
            xs.push(at.x);
            ys.push(at.y);
            zs.push(at.z);
        }
    });

    return {
        kind: "graphty-arrangement",
        version: VERSION,
        ids: placed,
        x: encodeColumn(xs),
        y: encodeColumn(ys),
        z: encodeColumn(zs),
        pins: [...session.positions.pinned],
    };
}

/**
 * One finished run as the results member keeps it: the command that started it, and its name. Its
 * result is not saved: an open runs it again (design/owner-standing-rules.md, rule 6).
 * @param sources - The session and its dispatcher.
 * @param id - The run.
 * @returns The run, or undefined for one that has not finished.
 */
export function runEntry(sources: ProjectSources, id: RunId): Record<string, unknown> | undefined {
    const entry = sources.dispatcher.state.runs.get(id);
    if (entry === undefined) {
        return undefined;
    }

    const { op: _op, as: _as, applySuggestedStyles: _style, restoreLayer: _restore, ...command } = entry.command;
    return {
        id,
        derived: sources.isDerived(id),
        ...command,
        // What "visible" or "selection" stood for when it ran, so an open computes it under the same.
        ...(entry.record.scope.live === undefined ? {} : { live: entry.record.scope.live }),
        // The reader's own name (`runs.rename`); a run without one writes no key.
        ...(entry.name === undefined ? {} : { name: entry.name }),
    };
}

/**
 * The `graphty-results` member around its runs.
 * @param session - The session.
 * @param runs - The runs, each as {@link runEntry} builds it, in the dispatcher's order.
 * @returns The member.
 */
export function resultsMember(
    session: GraphSession,
    runs: readonly Record<string, unknown>[],
): Record<string, unknown> {
    return { kind: "graphty-results", version: VERSION, fingerprint: savedFingerprint(session), runs };
}

/**
 * The `graphty-style` member.
 * @param session - The session.
 * @returns The member.
 */
export function styleMember(session: GraphSession): Record<string, unknown> {
    // What the document found wrong is reported in the save's `leftOut`, not written to the file.
    const { problems: _problems, ...document } = session.styles.toDocument();
    return { kind: "graphty-style", ...withAcceptedAssetIds(session, document) };
}

/**
 * The shaders a save names but does not carry: what `toDocument` reports, and the background's
 * shader when the style member, which carries the project's shaders, is left out.
 * @param sources - The session and its dispatcher.
 * @param leaveOut - The members left out.
 * @returns One `shader.not-saved` per id.
 */
function shadersNotSaved(sources: ProjectSources, leaveOut: ReadonlySet<string>): ProjectProblem[] {
    const { session, dispatcher } = sources;
    if (!leaveOut.has("graphty-style")) {
        return (session.styles.toDocument().problems ?? []).map((problem) => ({
            code: "shader.not-saved",
            params: { id: String(problem.params.id) },
        }));
    }

    const background = dispatcher.state.config.get("background") as { shader?: { id?: unknown } } | undefined;
    const id = background?.shader?.id;
    return typeof id === "string" ? [{ code: "shader.not-saved", params: { id } }] : [];
}

/**
 * The `graphty-notes` member.
 * @param session - The session.
 * @returns The member.
 */
export function notesMember(session: GraphSession): Record<string, unknown> {
    return session.notes.toDocument() as unknown as Record<string, unknown>;
}

/**
 * The `graphty-view-state` member: the selection, its edges by position in the data member.
 * @param session - The session.
 * @param ids - The graph's ids, or a function that reads them (called only when an edge is selected).
 * @returns The member.
 */
export function viewStateMember(session: GraphSession, ids: GraphIds | (() => GraphIds)): Record<string, unknown> {
    const { selection } = session;
    // The edge ids are read only when an edge is selected: building them costs a pass over every
    // edge, which an autosave of a settings change would otherwise pay on every write.
    let edgeAt: Map<EdgeId, number> | undefined;
    const indexOf = (edge: EdgeId): number | undefined => {
        edgeAt ??= new Map((typeof ids === "function" ? ids() : ids).edges.map((id, at) => [id, at]));
        return edgeAt.get(edge);
    };
    return {
        kind: "graphty-view-state",
        version: VERSION,
        selection: {
            nodes: [...selection.nodes],
            edges: [...selection.edges].flatMap((edge) => indexOf(edge) ?? []),
        },
    };
}

/**
 * The document around its members.
 * @param session - The session, for the project's name.
 * @param members - The members, in file order.
 * @param extensions - The caller's extensions, checked.
 * @returns The document.
 */
export function documentAround(
    session: GraphSession,
    members: readonly Record<string, unknown>[],
    extensions: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
    const { name } = session.project;
    return {
        kind: DOCUMENT_KIND,
        version: VERSION,
        ...(name === null ? {} : { name }),
        generator: { name: "graphty-element", version: ELEMENT_VERSION },
        requires: requiresOf(members),
        members,
        ...(Object.keys(extensions).length === 0 ? {} : { extensions }),
    };
}

/**
 * Write the session as a graphty document: every member's builder, in file order.
 * @param sources - The session, its dispatcher and which run ids the element minted.
 * @param options - What to leave out, and the caller's extensions.
 * @param references - The rows of loads kept as references that the file leaves out.
 * @returns The document and what was left out.
 */
function write(
    sources: ProjectSources,
    options: ProjectSaveOptions,
    references?: LeaveOut,
): { document: Record<string, unknown>; leftOut: ProjectProblem[] } {
    const { session, dispatcher } = sources;
    const extensions = checkedExtensions(options.extensions ?? {});
    const ids = graphIdsOf(session);
    const leaveOut = new Set<string>(options.leaveOut ?? []);
    const file = sourcesFileOf(session, references?.entries);
    const members = [
        dataMember(session, file, references),
        sessionMember(sources),
        arrangementMember(session, ids),
        resultsMember(
            session,
            [...dispatcher.state.runs.keys()].flatMap((id): Record<string, unknown>[] => {
                const run = runEntry(sources, id);
                return run === undefined ? [] : [run];
            }),
        ),
        styleMember(session),
        notesMember(session),
        viewStateMember(session, ids),
    ].filter((member) => !leaveOut.has(member.kind as string));
    const assets = assetsMember(session, options.assets);
    if (assets.member !== null) {
        members.push(assets.member);
    }

    if (file?.member !== null && file?.member !== undefined) {
        members.push(file.member);
    }

    const leftOut: ProjectProblem[] = [
        ...session.runs
            .list()
            .filter((run) => !dispatcher.state.runs.has(run.id))
            .map((run): ProjectProblem => ({ code: "W_RUN_PENDING", params: { slice: "runs", id: run.id } })),
        ...assets.leftOut,
        ...(references?.problems ?? []),
        ...(file?.problems ?? []),
        ...shadersNotSaved(sources, leaveOut),
    ];
    return { document: documentAround(session, members, extensions), leftOut };
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

/** A parsed graphty document, its members checked for kind and version. */
interface ReadDocument {
    readonly name?: string;
    readonly extensions: Readonly<Record<string, unknown>>;
    /** The members this element reads, by kind; each kind's first, styles and notes all. */
    readonly members: ReadonlyMap<MemberKind, readonly Record<string, unknown>[]>;
    /** Each member's position in the file, for a JSON pointer into it. */
    readonly positions: ReadonlyMap<Record<string, unknown>, number>;
    readonly problems: ProjectProblem[];
}

/**
 * Whether a value is a plain JSON object.
 * @param value - The value.
 * @returns True for `{...}`.
 */
function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Refuse a tree nested too deep, or holding a member named `__proto__`.
 * @param value - The parsed JSON.
 * @param depth - Its nesting level.
 */
function checkTree(value: unknown, depth: number): void {
    if (typeof value !== "object" || value === null) {
        return;
    }

    if (depth > MAX_DEPTH) {
        throw badDocument({ depth: MAX_DEPTH });
    }

    for (const key of Object.keys(value)) {
        if (key === "__proto__") {
            throw badDocument({ member: key });
        }

        checkTree((value as Record<string, unknown>)[key], depth + 1);
    }
}

/**
 * A file's size in bytes. A string is measured only when it could be over the limit: its UTF-8 is
 * at most three bytes per UTF-16 unit.
 * @param source - The file, its bytes, or its text.
 * @param limit - The most bytes to read.
 * @returns The size, or a figure under the limit when the text is certainly within it.
 */
function sizeOf(source: Blob | Uint8Array | string, limit: number): number {
    if (typeof source !== "string") {
        return source instanceof Uint8Array ? source.byteLength : source.size;
    }

    return source.length * 3 <= limit ? source.length : new TextEncoder().encode(source).length;
}

/**
 * Refuse a file over the size limit.
 * @param source - The file, its bytes, or its text.
 * @param limit - The most bytes to read.
 * @throws A `GraphtyError` with `E_TOO_LARGE` when the file is over it.
 */
function refuseOverLimit(source: ProjectSource, limit: number): void {
    const size = sizeOf(source, limit);
    if (size > limit) {
        throw new GraphtyError({
            code: "E_TOO_LARGE",
            message: `The file is ${String(size)} bytes, over the limit of ${String(limit)}.`,
            source: "data",
            details: { limit, count: size, of: "bytes" },
        });
    }
}

/** How many leading bytes {@link mayBeDocument} reads; a file blank that far is read whole. */
const DOCUMENT_HEAD_BYTES = 4096;

/** The bytes JSON allows before a value: space, tab, line feed and carriage return. */
const JSON_BLANKS: ReadonlySet<number> = new Set([0x20, 0x09, 0x0a, 0x0d]);

/**
 * Whether a file may be a graphty document, which is always a JSON object: its first byte after a
 * UTF-8 byte order mark and JSON whitespace is `{`. A data file (GraphML, CSV, GML) starts with
 * something else, so it is never decoded whole only to be refused as JSON.
 * @param source - The file, its bytes, or its text.
 * @returns False only when the file certainly is not a graphty document.
 */
async function mayBeDocument(source: ProjectSource): Promise<boolean> {
    if (typeof source === "string") {
        // Already text: reading it costs nothing.
        return true;
    }

    const head =
        source instanceof Uint8Array
            ? source.subarray(0, DOCUMENT_HEAD_BYTES)
            : new Uint8Array(await source.slice(0, DOCUMENT_HEAD_BYTES).arrayBuffer());
    let at = head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf ? 3 : 0;
    while (at < head.length && JSON_BLANKS.has(head[at])) {
        at++;
    }

    return at === head.length || head[at] === 0x7b;
}

/**
 * The file's text, within the size limit.
 * @param source - The file, its bytes, or its text.
 * @param limit - The most bytes to read.
 * @returns The text.
 */
async function textOf(source: Blob | Uint8Array | string, limit: number): Promise<string> {
    refuseOverLimit(source, limit);
    if (typeof source === "string") {
        return source;
    }

    return source instanceof Uint8Array ? new TextDecoder().decode(source) : source.text();
}

/**
 * What `open` reads of a file before it knows what the file is: a graphty document's text, read as
 * version 2 or as a version 1 document. A file that cannot be one is not decoded.
 * @param source - The file, its bytes, or its text.
 * @param limit - The most bytes to read.
 * @param migrate - Read a version 1 file through its migration to version 2.
 * @returns The text, and the document it holds; nothing for a data file.
 * @throws A `GraphtyError` with `E_TOO_LARGE` past the limit, and what reading a document throws.
 */
async function readOpened(
    source: ProjectSource,
    limit: number,
    migrate: boolean,
): Promise<{
    readonly text?: string;
    readonly doc?: ReadDocument;
    readonly version2?: { readonly value: Record<string, unknown>; readonly problems: DocumentProblem[] };
}> {
    if (!(await mayBeDocument(source))) {
        refuseOverLimit(source, limit);
        return {};
    }

    const text = await textOf(source, limit);
    // A version 2 file (or, asked to, a migrated version 1 file) opens through the version 2
    // codecs; every other file reads as before.
    const read = await version2Of(text, migrate);
    const version2 = read !== undefined && "value" in read ? read : undefined;
    const parsed = read !== undefined && "parsed" in read ? read.parsed : undefined;
    return { text, ...(version2 === undefined ? { doc: graphtyDocumentOf(text, parsed) } : { version2 }) };
}

/**
 * What `session.data.prepare` reads for a file `open` was handed that is not a graphty document:
 * the `File` itself, so its name says its format, or its text, named when a name was given.
 * @param source - What `open` was handed.
 * @param text - Reads its text, which a named `File` does not need.
 * @param fileName - Its name, when known.
 * @returns The source.
 */
async function dataSourceOf(
    source: ProjectSource,
    text: () => string | Promise<string>,
    fileName: unknown,
): Promise<DataSourceInput> {
    const name = typeof fileName === "string" && fileName !== "" ? fileName : undefined;
    if (source instanceof Blob && name !== undefined) {
        return { config: { file: source instanceof File ? source : new File([source], name) }, name };
    }

    // Named text reads as a file of that name, so its extension says its format as a File's does.
    const read = await text();
    return name === undefined ? { config: { data: read } } : { config: { file: new File([read], name) }, name };
}

/**
 * The graphty document a parsed file is, or holds as a bare member, checked down to its members.
 * @param value - The parsed file.
 * @returns The document.
 * @throws A `GraphtyError` with `E_UNKNOWN_FORMAT`, `E_BAD_DOCUMENT` or `E_UNSUPPORTED_VERSION`.
 */
function documentOf(value: Record<string, unknown>): Record<string, unknown> {
    let document: Record<string, unknown>;
    if (value.kind === DOCUMENT_KIND) {
        document = value;
    } else if (value.kind === undefined && Number.isInteger(value.version) && Array.isArray(value.layers)) {
        // A style graphty-element 2.x wrote, with no kind (container.md, "Reading a file" rule 3).
        document = { kind: DOCUMENT_KIND, version: VERSION, members: [{ ...value, kind: "graphty-style" }] };
    } else if (typeof value.kind === "string" && MEMBER_KIND_FORM.test(value.kind) && Number.isInteger(value.version)) {
        // A bare member reads as a document holding it (rule 4).
        document = { kind: DOCUMENT_KIND, version: VERSION, members: [value] };
    } else {
        throw unknownFormat();
    }

    const { version } = document;
    if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
        throw badDocument({ member: "version" });
    }

    if (version !== VERSION) {
        throw new GraphtyError({
            code: "E_UNSUPPORTED_VERSION",
            message: `This graphty document is version ${String(version)}; this graphty-element reads version ${String(VERSION)}.`,
            source: "data",
            details: { kind: DOCUMENT_KIND, found: version, reads: [VERSION] },
        });
    }

    if (!Array.isArray(document.members)) {
        throw badDocument({ member: "members" });
    }

    return document;
}

/**
 * What kind of graphty document a text is, as `open` would read it.
 * @param text - The file's text.
 * @returns `"project"` for a saved project, `"document"` for another graphty document, or null
 *     when the text is not a graphty document (a data file, or nothing `open` reads).
 */
export function documentKind(text: string): "project" | "document" | null {
    try {
        return readDocument(text).members.has("graphty-session") ? "project" : "document";
    } catch {
        return null;
    }
}

/**
 * Parse a file and sort its members.
 * @param text - The file's text.
 * @returns The document.
 */
function readDocument(text: string): ReadDocument {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch (error) {
        throw new GraphtyError({
            code: "E_PARSE_FAILED",
            message: "The file is not JSON.",
            source: "data",
            cause: error,
        });
    }

    checkTree(value, 1);
    return readParsed(value);
}

/**
 * Sort the members of a file already parsed and within the depth limit.
 * @param value - The parsed file.
 * @returns The document.
 */
function readParsed(value: unknown): ReadDocument {
    if (!isObject(value)) {
        throw unknownFormat();
    }

    const document = documentOf(value);
    const known = new Set<string>(MEMBER_KINDS);
    for (const kind of Array.isArray(document.requires) ? (document.requires as unknown[]) : []) {
        if (typeof kind !== "string" || !known.has(kind)) {
            throw new GraphtyError({
                code: "E_UNSUPPORTED",
                message: `The document requires the member kind ${String(kind)}, which this graphty-element does not read.`,
                source: "data",
                details: { kind },
            });
        }
    }

    const problems: ProjectProblem[] = [];
    const members = new Map<MemberKind, Record<string, unknown>[]>();
    const positions = new Map<Record<string, unknown>, number>();
    (document.members as unknown[]).forEach((member, index) => {
        if (
            !isObject(member) ||
            typeof member.kind !== "string" ||
            !Number.isInteger(member.version) ||
            (member.version as number) < 1
        ) {
            problems.push({ code: "E_BAD_DOCUMENT", params: { index } });
            return;
        }

        const { kind } = member;
        if (!known.has(kind)) {
            problems.push({ code: "W_UNKNOWN_KIND", params: { index, kind } });
        } else if (!(READS[kind] ?? [VERSION]).includes(member.version as number)) {
            problems.push({ code: "E_UNSUPPORTED_VERSION", params: { index, kind, found: member.version as number } });
        } else {
            const held = members.get(kind as MemberKind) ?? [];
            if (held.length > 0 && kind !== "graphty-style" && kind !== "graphty-notes") {
                problems.push({ code: "E_UNSUPPORTED", params: { index, kind } });
                return;
            }

            // A path at an older address (`graphty.notes.count`) is read at its current one. Not the
            // data's: a column may carry any name.
            const read = kind === "graphty-data" ? member : upgradeStorePaths(member);
            members.set(kind as MemberKind, [...held, read]);
            positions.set(read, index);
        }
    });
    return {
        ...(typeof document.name === "string" ? { name: document.name } : {}),
        extensions: isObject(document.extensions) ? document.extensions : {},
        members,
        positions,
        problems,
    };
}

/**
 * Parse a file as a graphty document, or tell that it is not one.
 * @param text - The file's text.
 * @param parsed - The file already parsed and checked, when it was (`version2Of`).
 * @param parsed.value - The parsed value.
 * @returns The document, or undefined when the file is not a graphty document (a data file).
 */
function graphtyDocumentOf(text: string, parsed?: { readonly value: unknown }): ReadDocument | undefined {
    try {
        return parsed === undefined ? readDocument(text) : readParsed(parsed.value);
    } catch (error) {
        if (!isGraphtyError(error) || (error.code !== "E_UNKNOWN_FORMAT" && error.code !== "E_PARSE_FAILED")) {
            throw error;
        }

        return undefined;
    }
}

/**
 * What version 1 keeps of a session that the version 2 codecs do not write yet, each reported as
 * `W_MEMBER_LEFT_OUT` with the version 1 member and field, so a caller can say so before the file
 * replaces one that held it. The data section writes the column conversions and the ignored and
 * kept issues, and the view section the hidden columns and the collapsed groups, so only the rest
 * is reported.
 * @param session - The session.
 * @param dispatcher - Its dispatcher.
 * @param written - The sections the save wrote.
 * @returns One problem per field left out.
 */
function leftOutOfVersion2(
    session: GraphSession,
    dispatcher: Dispatcher,
    written: readonly string[],
): ProjectProblem[] {
    const { values } = dispatcher.state.graph;
    const issues = values.get(ISSUES_VALUE) as IssueState | undefined;
    const columns = values.get(COLUMNS_VALUE) as ColumnSettings | undefined;
    const fields: [string, boolean][] = [
        ["declarations", dispatcher.state.attributes.size > 0],
        [
            "columns",
            columns !== undefined &&
                (Object.keys(columns.renamed).length > 0 || (columns.hidden.length > 0 && !written.includes("view"))),
        ],
        ["issues", (issues?.fixed ?? []).length > 0],
        ["visibility.steps", session.visibility.steps.length > 0],
        // The data is written expanded; the collapses are view's, so without view they are lost.
        ["groups", !written.includes("view") && session.groups.list().length > 0],
    ];
    return fields
        .filter(([, held]) => held)
        .map(([field]) => ({ code: "W_MEMBER_LEFT_OUT", params: { kind: "graphty-session", field } }));
}

/**
 * A file as a version 2 document, when it is one: within the
 * depth limit, and either version 2 already or, when asked, a version 1 file its migration reads.
 * @param text - The file's text.
 * @param migrate - Whether to migrate a version 1 file (`ProjectOpenOptions.migrate`).
 * @returns The document and what its migration reported; or, to read the file as before, the
 *     file parsed (so it is not parsed twice), or undefined when it is not JSON.
 */
async function version2Of(
    text: string,
    migrate: boolean,
): Promise<
    | { readonly value: Record<string, unknown>; readonly problems: DocumentProblem[] }
    | { readonly parsed: { readonly value: unknown } }
    | undefined
> {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return undefined;
    }

    checkTree(value, 1);
    const { assertIJson, isJsonObject, isVersion2, migrateDocument1 } = await import("./document2/onDemand");
    if (isVersion2(value)) {
        // A version 2 file is I-JSON (spec 1): JSON.parse keeps the last of a duplicate member,
        // so the text itself is checked.
        assertIJson(text);
        return { value, problems: [] };
    }

    const before = { parsed: { value } };
    if (!migrate || !isJsonObject(value)) {
        return before;
    }

    const problems: DocumentProblem[] = [];
    const migrated = migrateDocument1(value, problems);
    return migrated === undefined ? before : { value: migrated, problems };
}

/**
 * The refusal of JSON that is not a graphty document.
 * @returns The error.
 */
function unknownFormat(): GraphtyError {
    return new GraphtyError({
        code: "E_UNKNOWN_FORMAT",
        message: "This JSON is not a graphty document. Import graph data with session.data.import.",
        source: "data",
        details: { format: "json" },
    });
}

/** A data member's graph, checked. */
interface NodeLink {
    readonly directed?: unknown;
    readonly nodes: readonly Record<string, unknown>[];
    readonly links: readonly Record<string, unknown>[];
}

/**
 * The refusal of a steps-only project: one whose graph is rebuilt by running its loads again
 * (sources.md, "Embedded data and steps only"), which this release does not do yet.
 * @returns the error
 */
function stepsOnly(): GraphtyError {
    return new GraphtyError({
        code: "E_UNSUPPORTED",
        message:
            "The project holds its loads but not its data, and this graphty-element cannot rebuild a graph from its loads.",
        source: "data",
        details: { kind: SOURCE_RECORD_MEMBER, data: "steps" },
    });
}

/**
 * A graph a source-steps save wrote, without the `graphty.types` its records carry: the type is
 * the build's to give again on open, never a column (design 3.7). A file with no steps keeps it.
 * @param graph - The graph as read.
 * @param member - The `graphty-sources` member, when the file has one.
 * @returns The graph.
 */
function withoutTypes(graph: NodeLink, member: Record<string, unknown> | undefined): NodeLink {
    if (member?.joins === undefined) {
        return graph;
    }
    const strip = (record: Record<string, unknown>): Record<string, unknown> => {
        const { "graphty.types": _types, ...rest } = record;
        return rest;
    };
    return { ...graph, nodes: graph.nodes.map((n) => strip(n)), links: graph.links.map((l) => strip(l)) };
}

/**
 * Check a data member before anything is changed.
 * @param saved - The member as read; one saved before its records' parents were ids is read as if it were.
 * @returns Its graph.
 */
function nodeLinkOf(saved: Record<string, unknown>): NodeLink {
    const member = withParentIds(saved);
    if (member.dialect !== "node-link" || member.format !== "json") {
        throw new GraphtyError({
            code: "E_UNKNOWN_FORMAT",
            message: `Embedded data in the ${String(member.dialect)} dialect cannot be read here; node-link can.`,
            source: "data",
            details: { format: member.format as string, dialect: member.dialect as string, available: ["node-link"] },
        });
    }

    const graph = member.graph as Partial<NodeLink> | undefined;
    if (
        !Array.isArray(graph?.nodes) ||
        !Array.isArray(graph.links) ||
        !graph.nodes.every(isObject) ||
        !graph.links.every(isObject)
    ) {
        throw badDocument({ member: "graphty-data" });
    }

    return graph as NodeLink;
}

/**
 * Put a document's embedded models into the session, before anything names them (the assets
 * member applies first, wherever it sits in `members`).
 * @param session - The session.
 * @param doc - The document.
 * @param problems - Collects each model that did not come back.
 */
async function restoreAssetsOf(session: GraphSession, doc: ReadDocument, problems: ProjectProblem[]): Promise<void> {
    const member = doc.members.get(ASSETS_MEMBER)?.[0];
    if (member !== undefined) {
        problems.push(...(await restoreAssets(session, member)));
    }
}

/**
 * The transaction opening a document that is not a project into the session. Its member entries
 * carry `trigger: "project"`, as a project open's do: the file's commands, not the reader's.
 */
const OPEN_DOCUMENT: TransactionOptions = { fact: { code: "document.open", params: {} }, trigger: "project" };

/**
 * The choices a version 2 open passes on, those the caller set.
 * @param options - The open's options.
 * @returns The choices.
 */
function openChoicesOf(options: ProjectOpenOptions): OpenChoices {
    const { sections, rerun, runs, dataMode, styleMode, bindOtherData, applyRecipe, columns } = options;
    return Object.fromEntries(
        Object.entries({ sections, rerun, runs, dataMode, styleMode, bindOtherData, applyRecipe, columns }).filter(
            ([, value]) => value !== undefined,
        ),
    );
}

/**
 * Delete every row of the style tree, folders with their layers; the element's own layers stay.
 * @param tx - The transaction.
 */
export async function clearStyleRows(tx: TransactionScope): Promise<void> {
    for (const row of tx.styles.tree()) {
        await tx.styles.deleteRow(row.id);
    }
}

/**
 * Hide again the nodes a saved `visibility` hid that the graph holds.
 * @param opening - The open.
 * @param visibility - The member's `visibility`.
 * @param nodeIds - The node ids the graph holds.
 */
async function restoreHidden(opening: Opening, visibility: unknown, nodeIds: ReadonlySet<NodeId>): Promise<void> {
    const hidden = (visibility as { hidden?: unknown } | undefined)?.hidden;
    if (Array.isArray(hidden)) {
        await attempt(opening, "visibility", () =>
            // An integer id may be saved in either spelling, as `hidden.add` takes it.
            opening.tx.hidden.add(
                (hidden as NodeId[]).filter((id) => {
                    const other = otherIdSpelling(id);
                    return nodeIds.has(id) || (other !== undefined && nodeIds.has(other));
                }),
            ),
        );
    }
}

/**
 * Empty the session, through the transaction.
 * @param tx - The transaction.
 * @param playback - The timeline settings the session held, which go too.
 */
async function clearInto(tx: TransactionScope, playback: unknown): Promise<void> {
    for (const note of tx.notes.list()) {
        tx.notes.remove(note.id);
    }

    await clearStyleRows(tx);

    // So no saved palette carries from one project into the next.
    for (const palette of tx.styles.savedPalettes()) {
        await tx.styles.removeSavedPalette(palette.id);
    }

    for (const set of tx.sets.list()) {
        tx.sets.remove(set.id);
    }

    for (const run of tx.runs.list()) {
        tx.runs.remove(run.id);
    }

    if (tx.views.size > 0) {
        await tx.views.remove([...tx.views.keys()]);
    }

    // So no tour carries from one project into the next.
    if (tx.tours.size > 0) {
        await tx.tours.remove([...tx.tours.keys()]);
    }

    if (tx.visibility.filter !== null) {
        await tx.visibility.set(null);
    }

    if (tx.visibility.window !== null) {
        await tx.visibility.setWindow(null);
    }

    // Every condition, select ones included, so none survives into the project opened.
    if (tx.visibility.conditions.length > 0) {
        await (tx.visibility as SessionVisibilityApi).restoreConditions([]);
    }

    if (playback !== undefined && playback !== null) {
        await (tx.visibility as SessionVisibilityApi).restorePlayback(null);
    }

    if (tx.hidden.ids.size > 0) {
        await tx.hidden.remove([...tx.hidden.ids]);
    }

    await tx.data.clear();
}

/**
 * Add a data member's graph, and the source it records.
 * @param tx - The transaction.
 * @param graph - The graph.
 * @param source - The member's `source`: where the graph was loaded from, when the file says.
 * @param sources - The member's `sources`: every load the graph held, when the file says.
 * @param provenance - The member's `provenance`: what each load supplied, edges by position.
 * @param linkAt - Where each of the file's edges is in `graph.links`, when some were dropped.
 * @returns The edge ids this session gave the file's edges, by the file's position.
 */
async function importInto(
    tx: TransactionScope,
    graph: NodeLink,
    source: unknown,
    sources: unknown,
    provenance?: unknown,
    linkAt?: readonly (number | undefined)[],
): Promise<(EdgeId | undefined)[]> {
    const before = tx.data.edges({ scope: "graph" }).length;
    await tx.execute({ op: "data.apply", mutation: { kind: "add-nodes", records: graph.nodes, idPath: "id" } });
    await tx.execute({
        op: "data.apply",
        mutation: {
            kind: "add-edges",
            records: graph.links,
            source: "source",
            target: "target",
            ...(typeof graph.directed === "boolean" ? { directed: graph.directed } : {}),
        },
    });
    const added = tx.data
        .edges({ scope: "graph" })
        .slice(before)
        .map((edge) => edge.id);
    const edgeIds = linkAt === undefined ? added : linkAt.map((at) => (at === undefined ? undefined : added[at]));
    if (isObject(source)) {
        // A list with an entry not shaped like a load is left out whole, as an older file has none.
        const loads = Array.isArray(sources) && sources.every(isLoadedSource) ? sources : undefined;
        const supplied = loads === undefined ? undefined : provenanceInto(provenance, edgeIds);
        await tx.execute({
            op: "data.setSource",
            source,
            ...(loads === undefined ? {} : { sources: loads }),
            ...(supplied === undefined ? {} : { provenance: supplied }),
        });
    }

    return edgeIds;
}

/**
 * A saved `provenance` member, its edges named by position, as this session's edge ids.
 * @param saved - What the file holds.
 * @param edgeIds - The ids this session gave the file's edges, by position.
 * @returns The provenance, or undefined when the file holds none or one not shaped like it.
 */
function provenanceInto(saved: unknown, edgeIds: readonly (EdgeId | undefined)[]): Provenance | undefined {
    if (!isProvenance(saved)) {
        return undefined;
    }

    return Object.freeze(
        Object.fromEntries(
            Object.entries(saved).map(([key, supplied]) => [
                key,
                Object.freeze({
                    nodes: Object.freeze([...supplied.nodes]),
                    edges: Object.freeze(
                        (supplied.edges as readonly unknown[])
                            .map((at) => (typeof at === "number" ? edgeIds[at] : undefined))
                            .filter((id): id is EdgeId => id !== undefined),
                    ),
                    // a file's `held` is checked as unknown: narrowing it in place would leave an any[]
                    ...(Array.isArray(supplied.held as unknown)
                        ? { held: Object.freeze([...(supplied.held ?? [])]) }
                        : {}),
                }),
            ]),
        ),
    );
}

/**
 * Each load's facts, those of the references an open could not read kept as the file held them,
 * so a save writes the reference back unchanged.
 * @param facts - The facts as read.
 * @param unread - The ids of the entries that could not be read.
 * @param member - The sources member.
 * @returns The facts.
 */
function withKeptEntries(
    facts: ReadonlyMap<SourceKey, LoadFacts>,
    unread: ReadonlySet<string>,
    member: Record<string, unknown> | undefined,
): Map<SourceKey, LoadFacts> {
    const entries = (Array.isArray(member?.loads) ? (member.loads as unknown[]) : []).filter(isObject);
    const raw = new Map(entries.map((entry) => [String(entry.id), entry]));
    return new Map(
        [...facts].map(([key, each]): [SourceKey, LoadFacts] => {
            const entry = raw.get(key);
            return [key, unread.has(key) && entry !== undefined ? { ...each, kept: structuredClone(entry) } : each];
        }),
    );
}

/** What a load's entry in the data member's `sources` holds that the sources member does not. */
const HELD_CHOICES = ["join", "choices", "mapping", "leftOut"] as const;

/**
 * Where the data came from: what a read sources member says, with the join, choices and mapping
 * the data member holds for each load; else the data member's own fields.
 * @param loads - What the sources member held.
 * @param legacy - The data member.
 * @returns The source, the loads and what each supplied.
 */
function openedLoads(loads: SourcesRead, legacy: Record<string, unknown>): Record<string, unknown> {
    return loads.graph === undefined
        ? legacy
        : { ...loads.graph, sources: withHeldChoices(loads.graph.sources, legacy.sources) };
}

/**
 * The loads a sources member lists, each with the join, choices and mapping the data member's
 * `sources` holds for the same key, which the sources member does not record.
 * @param listed - The loads the sources member lists.
 * @param held - The data member's `sources`.
 * @returns The loads, with what the data member held for each.
 */
function withHeldChoices(listed: unknown, held: unknown): unknown {
    if (!Array.isArray(listed) || !Array.isArray(held)) {
        return listed;
    }

    const byKey = new Map(held.filter(isObject).map((each) => [each.key, each]));
    return listed.map((each: unknown) => {
        const saved = isObject(each) ? byKey.get(each.key) : undefined;
        if (saved === undefined) {
            return each;
        }

        const kept = HELD_CHOICES.filter((name) => saved[name] !== undefined).map((name): [string, unknown] => [
            name,
            saved[name],
        ]);
        return { ...(each as Record<string, unknown>), ...Object.fromEntries(kept) };
    });
}

/**
 * Whether a saved value is shaped like one entry of `data.sources()`.
 * @param value - The saved value.
 * @returns True when it is.
 */
function isLoadedSource(value: unknown): value is LoadedSource {
    if (!isObject(value) || !Array.isArray(value.tables) || !isObject(value.added)) {
        return false;
    }

    const { leftOut, tableRows, join } = value;
    return (
        // A joined table's join carries the table it joins again from.
        (join === undefined ||
            (isObject(join) && isObject(join.table) && Array.isArray(join.table.rows) && isObject(join.choices))) &&
        (tableRows === undefined ||
            (Array.isArray(tableRows) && tableRows.every((rows) => rows === "nodes" || rows === "edges"))) &&
        typeof value.added.nodes === "number" &&
        typeof value.added.edges === "number" &&
        (leftOut === undefined ||
            (isObject(leftOut) &&
                typeof leftOut.rows === "number" &&
                typeof leftOut.values === "number" &&
                (leftOut.endColumns === undefined ||
                    (isObject(leftOut.endColumns) &&
                        typeof leftOut.endColumns.source === "string" &&
                        typeof leftOut.endColumns.target === "string")) &&
                (leftOut.edges === undefined ||
                    (Array.isArray(leftOut.edges) &&
                        leftOut.edges.every(
                            (edge) =>
                                isObject(edge) &&
                                isObject(edge.values) &&
                                (edge.line === undefined || typeof edge.line === "number") &&
                                (edge.missingEnds === undefined ||
                                    (Array.isArray(edge.missingEnds) &&
                                        edge.missingEnds.every((end) => end === "source" || end === "target"))),
                        )))))
    );
}

/** What one open is doing. */
interface Opening {
    readonly tx: TransactionScope;
    readonly problems: ProjectProblem[];
    readonly restored: Set<ProjectSlice>;
    /** The timeline settings the session held before this open, which it clears. */
    readonly playback?: unknown;
    /** The dispatcher's services, which let this open restore saved file style values. */
    readonly services: Dispatcher["services"];
    /** Marks a restored run as one whose id the element minted. */
    readonly restoreDerived: (id: RunId) => void;
    /** How many elements a run over a scope (absent: the default run scope) would hold now. */
    readonly scopeCountOf: (spec?: Scope) => ElementCount | null;
    /** Where each of the file's edges is among those opened, when a changed reference dropped some. */
    readonly linkAt?: readonly (number | undefined)[];
    /** The session's starting cameras, written once into a project that never had them. */
    readonly starting?: readonly StartingCamera[] | null;
    /** Whether the session runs the `source-steps` experiment. */
    readonly steps?: boolean;
}

/**
 * Do one part, recording it as restored, or its failure as a problem rather than failing the open.
 * @param opening - The open.
 * @param slice - The part.
 * @param work - The work.
 * @param id - What it was about, when one thing.
 */
async function attempt(
    opening: Opening,
    slice: ProjectSlice,
    work: () => Promise<unknown>,
    id?: string,
): Promise<void> {
    try {
        await work();
        opening.restored.add(slice);
    } catch (error) {
        opening.problems.push({
            code: isGraphtyError(error) ? error.code : "E_INTERNAL",
            params: { slice, ...(id === undefined ? {} : { id }) },
        });
    }
}

/**
 * Copy in the catalog's text for each shader id a file names but does not carry, where the project
 * does not hold it either. Files saved before files carried their shaders named presets by id
 * alone, and meant the catalog's shader: this keeps their look. A file saved since carries every
 * shader it names, so for it this copies nothing.
 * @param opening - The open.
 * @param styles - The file's style members.
 * @param config - The file's saved settings, for the background's shader.
 */
async function addLegacyShaders(
    opening: Opening,
    styles: readonly Record<string, unknown>[],
    config: unknown,
): Promise<void> {
    const carried = new Set(
        styles.flatMap((style) =>
            Array.isArray(style.shaders) ? (style.shaders as { id?: unknown }[]).map((entry) => entry.id) : [],
        ),
    );
    const named = shaderIdsIn([
        styles.map((style) => style.layers),
        (config as { background?: unknown } | undefined)?.background,
    ]);
    const shaders: { id: string; text: string }[] = [];
    for (const id of named) {
        if (carried.has(id) || opening.services.shaderReadable?.(id) === true) {
            continue;
        }

        const text = await opening.services.legacyShaderText?.(id);
        if (text !== undefined) {
            shaders.push({ id, text });
        }
    }

    if (shaders.length > 0) {
        await attempt(opening, "styles", async () => {
            await opening.tx.styles.applyTemplate({ version: 1, layers: [], shaders });
        });
    }
}

/**
 * Saved settings without a background shader the project cannot read (its file does not carry it,
 * or its text does not parse): that shader is dropped and reported, and the rest of the
 * background opens.
 * @param opening - The open.
 * @param config - The saved settings.
 * @returns The settings to write.
 */
function withReadableBackground(opening: Opening, config: Record<string, unknown>): Record<string, unknown> {
    const background = config.background as { shader?: { id?: unknown } } | undefined;
    const id = background?.shader?.id;
    if (id === undefined || (typeof id === "string" && opening.services.shaderReadable?.(id) === true)) {
        return config;
    }

    const { shader: _shader, ...rest } = background as Record<string, unknown>;
    opening.problems.push({
        code: "shader.unknown",
        params: { slice: "config", channel: "background", shader: typeof id === "string" ? id : JSON.stringify(id) },
    });
    return { ...config, background: rest };
}

/**
 * Add the style and notes members.
 * @param opening - The open.
 * @param members - The document's members.
 * @param remap - Rewrites the set ids a member names to the ones this session gave.
 * @param notesName - What to call the source of the notes.
 * @param keepEnabled - Whether a layer that reads nothing keeps its own `enabled`: a project's
 *     layers come back as they were left, a bare style document's are added disabled.
 */
async function addStylesAndNotes(
    opening: Opening,
    members: ReadDocument["members"],
    remap: <T>(value: T) => T,
    notesName: string | null,
    keepEnabled: boolean,
): Promise<void> {
    const { tx, problems } = opening;
    for (const { kind: _kind, ...style } of members.get("graphty-style") ?? []) {
        await attempt(opening, "styles", async () => {
            const report = await tx.styles.applyTemplate(remap(style) as never, { keepEnabled });
            for (const fact of report.shaders ?? []) {
                if (fact.code === "shader.unknown") {
                    const { layer, channel, shader } = fact.params;
                    problems.push({ code: "shader.unknown", params: { slice: "styles", id: layer, channel, shader } });
                }
            }

            for (const unbound of report.unbound) {
                problems.push({
                    code: "E_UNKNOWN_ATTRIBUTE",
                    params: { slice: "styles", id: unbound.layerId, needs: [...unbound.needs] },
                });
            }
        });
    }

    for (const notes of members.get("graphty-notes") ?? []) {
        await attempt(opening, "notes", () => {
            const report = tx.notes.mergeDocument(notes, notesName === null ? {} : { name: notesName });
            for (const skipped of report.skipped) {
                problems.push({ code: skipped.code, params: { slice: "notes", pointer: skipped.what } });
            }

            return Promise.resolve();
        });
    }
}

/**
 * Put the saved positions and pins back, for the nodes the opened graph holds.
 * @param opening - The open.
 * @param arrangement - The file's arrangement member, if it has one.
 * @param nodeIds - The opened graph's nodes.
 */
async function readArrangement(
    opening: Opening,
    arrangement: Record<string, unknown> | undefined,
    nodeIds: ReadonlySet<NodeId>,
): Promise<void> {
    if (arrangement === undefined) {
        return;
    }

    const { tx } = opening;
    await attempt(opening, "arrangement", async () => {
        const ids = arrangement.ids as NodeId[];
        const [xs, ys, zs] = [arrangement.x, arrangement.y, arrangement.z].map((column) =>
            decodeColumn(column, ids.length),
        );
        await tx.positions.set(
            ids.flatMap((id, at) =>
                nodeIds.has(id) ? [{ id, x: xs[at] as number, y: ys[at] as number, z: zs[at] as number }] : [],
            ),
        );
        await tx.positions.pin((arrangement.pins as NodeId[]).filter((id) => nodeIds.has(id)));
        opening.restored.add("pins");
    });
}

/**
 * Put the saved selection back, for the elements the opened graph holds; a refusal is a problem.
 * @param opening - The open.
 * @param saved - The view-state member's selection, if it has one.
 * @param nodeIds - The opened graph's nodes.
 * @param edgeIds - The opened graph's edge ids, by the file's edge position.
 */
async function readSelection(
    opening: Opening,
    saved: unknown,
    nodeIds: ReadonlySet<NodeId>,
    edgeIds: readonly (EdgeId | undefined)[],
): Promise<void> {
    const view = saved as { nodes?: NodeId[]; edges?: number[] } | undefined;
    if (view === undefined) {
        return;
    }

    try {
        await opening.tx.selection.apply({
            nodes: (view.nodes ?? []).filter((node) => nodeIds.has(node)),
            edges: (view.edges ?? []).flatMap((at) => edgeIds[at] ?? []),
        });
    } catch (error) {
        opening.problems.push({
            code: isGraphtyError(error) ? error.code : "E_INTERNAL",
            params: { kind: "graphty-view-state" },
        });
    }
}

/**
 * Whether a file's project has had its Timeline Hidden row written, as the session member says. A
 * file saved before the row came only with the timeline says nothing: then every project with the
 * starting rows got the row, so one holding a style tree had it (and a reader who deleted it meant
 * it), and the timeline turning on never adds another. Such a file does not say whether the starting
 * rows were on, and a tree that never had the row reads the same as one whose reader deleted it, so
 * both count as having had it. A file with neither had no row to keep: false, so the project before
 * it never decides.
 * @param doc - The read document.
 * @returns Whether the row was written.
 */
function timelineRowWritten(doc: ReadDocument): boolean {
    const saved = doc.members.get("graphty-session")?.[0]?.timelineHiddenAdded;
    return typeof saved === "boolean" ? saved : doc.members.has("graphty-style");
}

/**
 * Write a file's Timeline Hidden record once its style tree is back: a tree that never had the row
 * gets it now when the project has the starting rows and a time field, as the timeline turning on
 * would add it, and otherwise the record stays false for when it does.
 * @param opening - The open.
 * @param doc - The read document.
 */
async function addTimelineRowAfterTree(opening: Opening, doc: ReadDocument): Promise<void> {
    if (doc.members.has("graphty-style") && !timelineRowWritten(doc)) {
        await attempt(opening, "config", () => opening.tx.config.set({ timelineHiddenAdded: false }));
    }
}

/**
 * The saved views as the file keeps them, in project order.
 * @param views - The session's saved views.
 * @param camera - The renderer's camera, which computes a followed view's pose; absent headless.
 * @returns The entries.
 */
function viewEntriesOf(
    views: Iterable<[string, SavedView]>,
    camera: CameraService | undefined,
): Record<string, unknown>[] {
    // One reader for every view: the drawing is measured once, not once a following view (#10314).
    const poseOf = camera?.poser?.();
    return [...views].map(([name, view]) => viewEntryOf(name, view, poseOf));
}

/**
 * One saved view as the file keeps it: `{ name, camera?, follows?, key? }`. A following view also
 * carries the pose it gives now as `camera`, so a reader that does not know `follows` gets a usable
 * fixed camera; one that knows it ignores that camera.
 * @param name - The view's name.
 * @param view - The view.
 * @param poseOf - Gives a followed view's pose now; absent headless.
 * @returns The entry.
 */
function viewEntryOf(
    name: string,
    view: SavedView,
    poseOf: ((follows: string) => CameraState | undefined) | undefined,
): Record<string, unknown> {
    const pose = view.follows === undefined ? view.camera : poseOf?.(view.follows);
    return {
        name,
        ...(pose === undefined ? {} : { camera: pose }),
        ...(view.follows === undefined ? {} : { follows: view.follows }),
        ...(view.key === undefined ? {} : { key: view.key }),
        ...(view.filters === undefined ? {} : { filters: view.filters }),
        ...(view.layers === undefined ? {} : { layers: view.layers }),
        ...(view.hidden === undefined ? {} : { hidden: view.hidden }),
        // NaN, a node nothing had placed, is written as null, which JSON can hold.
        ...(view.positions === undefined
            ? {}
            : {
                  positions: {
                      order: view.positions.order,
                      xyz: view.positions.xyz.map((value) => (Number.isFinite(value) ? value : null)),
                  },
              }),
        ...(view.legend === undefined ? {} : { legend: view.legend }),
    };
}

/**
 * Restore the saved views a file holds, in its order, each on its own so one the session refuses
 * is reported alone. A following view whose camera view is not registered here falls back to the
 * pose saved beside it; an entry with neither is reported and skipped. An older fixed state gets
 * its `mode` from the members it holds.
 * @param opening - The open.
 * @param views - The session member's `views` field.
 */
async function readViews(opening: Opening, views: unknown): Promise<void> {
    for (const entry of (Array.isArray(views) ? (views as unknown[]) : []).filter(isObject)) {
        const name = typeof entry.name === "string" ? entry.name : "";
        const view = savedViewOf(entry);
        if (view === null) {
            opening.problems.push({
                code: typeof entry.follows === "string" ? "E_UNKNOWN_CAMERA" : "E_BAD_DOCUMENT",
                params: { slice: "views", id: name },
            });
        } else {
            await attempt(opening, "views", () => opening.tx.views.save([{ name, ...view }]), name);
        }
    }
}

/**
 * One file entry as the view to save: following its camera view when that is registered here, else
 * its fixed camera, with its key.
 * @param entry - The entry.
 * @returns The view, or null when it has neither.
 */
function savedViewOf(entry: Record<string, unknown>): SavedView | null {
    const key = typeof entry.key === "string" && entry.key !== "" ? { key: entry.key } : {};
    // The parts kept beside the camera; a file from before they existed has none.
    const positions = isObject(entry.positions) ? entry.positions : undefined;
    const kept = {
        ...key,
        ...(Array.isArray(entry.filters) ? { filters: entry.filters as SavedView["filters"] } : {}),
        ...(isObject(entry.layers) ? { layers: entry.layers as unknown as SavedView["layers"] } : {}),
        ...(Array.isArray(entry.hidden) ? { hidden: entry.hidden as NodeId[] } : {}),
        ...(positions !== undefined && Array.isArray(positions.order) && Array.isArray(positions.xyz)
            ? {
                  positions: {
                      order: positions.order as NodeId[],
                      xyz: (positions.xyz as unknown[]).map((value) =>
                          typeof value === "number" ? value : Number.NaN,
                      ),
                  },
              }
            : {}),
        ...(typeof entry.legend === "boolean" ? { legend: entry.legend } : {}),
    };
    if (typeof entry.follows === "string" && isCameraViewName(entry.follows)) {
        return { follows: entry.follows, ...kept };
    }
    return isObject(entry.camera) ? { camera: withStateMode(entry.camera), ...kept } : null;
}

/**
 * Write the session's starting cameras into the project being opened, inside its opening step,
 * when the project has never had them.
 * @param opening - The open.
 */
async function seedStartingCameras(opening: Opening): Promise<void> {
    const starting = opening.starting ?? null;
    if (starting === null || opening.tx.config.startingCamerasWritten) {
        return;
    }

    await attempt(opening, "views", async () => {
        await opening.tx.execute({ op: "view.starting", views: starting });
    });
}

/**
 * Read a project's settings: the style member's shaders first, so the background never names one
 * the project lacks, then the settings themselves.
 * @param opening - The open.
 * @param doc - The read document.
 * @param config - The session member's saved settings.
 * @param name - The project's name.
 */
async function readSettings(opening: Opening, doc: ReadDocument, config: unknown, name: string | null): Promise<void> {
    const { tx } = opening;
    await addLegacyShaders(opening, doc.members.get("graphty-style") ?? [], config);
    // The style member's shaders first, so the background never names one the project lacks.
    for (const style of doc.members.get("graphty-style") ?? []) {
        if (Array.isArray(style.shaders)) {
            await attempt(opening, "styles", async () => {
                await tx.styles.applyTemplate({
                    version: 1,
                    layers: [],
                    shaders: style.shaders as StyleDocument["shaders"],
                });
            });
        }
    }

    // The settings just read write the default rows when they turn `startingRows` on, and Timeline
    // Hidden while the timeline is on and the file never had it. A file that holds a style tree comes
    // back with exactly that tree, so those rows go again: otherwise the tree's own copies land beside
    // them and every starting row is there twice (issue #7843). Its Timeline Hidden row waits for the
    // tree (`addTimelineRowAfterTree`), so the record says true only when the row is there.
    const tree = doc.members.has("graphty-style");
    await attempt(opening, "config", () =>
        tx.config.set({
            ...withReadableBackground(opening, withAddedDefaults(config)),
            name,
            timelineHiddenAdded: tree || timelineRowWritten(doc),
            // Written from the file, false when it says nothing: a project saved before the starting
            // cameras were written gets them after its own views.
            startingCamerasWritten: doc.members.get("graphty-session")?.[0]?.startingCamerasWritten === true,
        }),
    );
    if (tree) {
        await clearStyleRows(tx);
    }
}

/**
 * Carry the looks an older session member kept beside its data (`fileStyles`, `styleValues`) onto
 * the opened nodes and edges as ordinary columns, named as a load names them, reporting what could
 * not be carried over; the version 2 migration names the same columns.
 * @param opening - The open.
 * @param state - The `graphty-session` member.
 * @param nodeIds - The opened graph's nodes.
 * @param edgeIds - The opened graph's edge ids, by the file's edge position.
 * @returns Each path an older layer read, and the `data.` path that reads its column now.
 */
async function readOldLooks(
    opening: Opening,
    state: Readonly<Record<string, unknown>>,
    nodeIds: ReadonlySet<NodeId>,
    edgeIds: readonly (EdgeId | undefined)[],
): Promise<ReadonlyMap<string, string>> {
    const { tx } = opening;
    const nodes = tx.data.nodes({ scope: "graph" });
    const edges = tx.data.edges({ scope: "graph" });
    const namesOf = (records: readonly Readonly<Record<string, unknown>>[]): Set<string> =>
        new Set(records.flatMap((record) => Object.keys(record)));
    const looks = oldLookColumns(state, {
        node: (id) => {
            if (typeof id !== "string" && typeof id !== "number") {
                return undefined;
            }

            const other = otherIdSpelling(id);
            return [id, other].find((each): each is NodeId => each !== undefined && nodeIds.has(each));
        },
        edge: (position) => (typeof position === "number" ? edgeIds[position] : undefined),
        taken: { node: namesOf(nodes), edge: namesOf(edges) },
    });
    for (const [target, columns] of [
        ["node", looks.node],
        ["edge", looks.edge],
    ] as const) {
        const rows = new Map<NodeId | EdgeId, Record<string, unknown>>();
        for (const [name, cells] of columns as Map<string, Map<NodeId | EdgeId, unknown>>) {
            for (const [id, value] of cells) {
                rows.set(id, { ...rows.get(id), [name]: value });
            }
        }

        if (rows.size > 0) {
            await attempt(opening, "graph", () =>
                tx.execute({
                    op: "data.apply",
                    mutation: { kind: "update-rows", target, rows: [...rows].map(([id, values]) => ({ id, values })) },
                }),
            );
        }
    }

    for (const pointer of looks.leftOut) {
        opening.problems.push({ code: "W_MEMBER_LEFT_OUT", params: { slice: "graph", pointer } });
    }

    return looks.paths;
}

/**
 * Read a project into the session, in place of what it holds.
 * @param opening - The open.
 * @param doc - The document.
 * @param graph - Its data, checked.
 * @param name - The project's name.
 * @param loads - What the file's sources member held.
 */
async function readProject(
    opening: Opening,
    doc: ReadDocument,
    graph: NodeLink,
    name: string | null,
    loads: SourcesRead,
): Promise<void> {
    // A sources member that was read says where the data came from; else the data member's own fields do.
    const legacy = doc.members.get("graphty-data")?.[0] ?? {};
    const opened = openedLoads(loads, legacy);
    const { sources, provenance } = opened;
    // Sources and steps name every source, so the graph's own source is the one the file saved.
    const source = loads.steps === undefined ? opened.source : legacy.source;
    const { tx, problems } = opening;
    const first = (kind: MemberKind): Record<string, unknown> => doc.members.get(kind)?.[0] ?? {};
    const state = first("graphty-session");

    await clearInto(tx, opening.playback);
    await readSettings(opening, doc, state.config, name);
    const records =
        loads.graph === undefined ? graph : { ...graph, nodes: loads.graph.nodes, links: loads.graph.links };
    const edgeIds = await importWithSteps(opening, loads.steps, records, () =>
        importInto(tx, records, source, sources, provenance, opening.linkAt),
    );
    opening.restored.add("graph");
    const nodeIds = new Set(tx.data.nodes({ scope: "graph" }).map((node) => node.id));
    const lookPaths = await readOldLooks(opening, state, nodeIds, edgeIds);
    await readDeclarations(opening, state.declarations);
    await readColumnSettings(opening, state.columns);

    const annotations = drawnAnnotationsOf(state[ANNOTATIONS_VALUE]);
    if (annotations !== null && annotations.annotations.length > 0) {
        await attempt(opening, "graph", () =>
            tx.execute({ op: "annotations.set", annotations: annotations.annotations, scale: annotations.scale }),
        );
    }

    const layout = state.layout as
        { id: string; engine: string; options: Record<string, unknown>; dimension: "2d" | "3d" } | undefined;
    if (layout !== undefined) {
        await attempt(opening, "layout", async () => {
            await tx.layout.set(layout.id, { engine: layout.engine, options: layout.options });
            await tx.layout.setDimension(layout.dimension);
        });
    }

    await readArrangement(opening, doc.members.get("graphty-arrangement")?.[0], nodeIds);
    await restoreHidden(opening, state.visibility, nodeIds);

    // Before the runs: a run saved without its live scope reads the selection. The selection is
    // not project state.
    const savedSelection = doc.members.get("graphty-view-state")?.[0]?.selection;
    await readSelection(opening, savedSelection, nodeIds, edgeIds);

    // Sets before the runs, so a run over a set finds it. A set is minted a new id when the session
    // has already issued its old one, so every `{ set }` the file names is rewritten to the new id.
    const setIds = new Map<string, string>();
    const remap = <T>(value: T): T =>
        JSON.parse(JSON.stringify(value), (key, held: unknown) =>
            key === "set" && typeof held === "string" ? (setIds.get(held) ?? held) : held,
        ) as T;
    type SavedSet = { id: string; name: string; definition: unknown };
    // An older timed file's "ghosted" meant the window, as its layers are told (`outsideWindowLayers`).
    const oldGhosted = savedBeforeOutsideWindow(tx, state.visibility as Readonly<Record<string, unknown>> | undefined);
    const createSet = (set: SavedSet): void => {
        const definition = remap(ghostedSetOutside(set.definition, oldGhosted));
        setIds.set(set.id, tx.sets.create(definition as SetDefinitionInput, { name: set.name }));
    };
    // A set that reads a result cannot be made until its run is back; it is tried again after them.
    const waiting = ((state.sets ?? []) as SavedSet[]).filter((set) => {
        try {
            createSet(set);
            opening.restored.add("sets");
            return false;
        } catch {
            return true;
        }
    });

    // A run from a file that saved its element count (ranOn) but not its live scope is reopened
    // as that file was: one whose scope held as many elements as it holds with no filter ran
    // before the filter, so it is computed before the filter is back and comes back out of date.
    const results = first("graphty-results");
    const runs = (results.runs ?? []) as SavedRun[];
    const ranBefore = (run: SavedRun): boolean =>
        run.live === undefined &&
        run.ranOn !== undefined &&
        sameCount(run.ranOn, opening.scopeCountOf(remap(run).scope));
    const before = new Set(runs.filter(ranBefore));
    for (const run of before) {
        await attempt(opening, "runs", () => readRun(opening, run, remap, () => Promise.resolve()), run.id);
    }

    // The filter and window before the other runs, for a run saved without its live scope. Each run
    // saved with one is computed under the filter or selection it ran under, and the project's own
    // are restored after them all, where a failure is reported.
    const visibility = state.visibility as Record<string, unknown> | undefined;
    // Its problems are reported by that restore, so this try keeps none.
    await readFilter({ ...opening, problems: [] }, visibility ?? {}, remap).catch(() => undefined);

    let selectionMoved = false;
    const underLive = async (run: SavedRun): Promise<void> => {
        const { live, id } = run;
        try {
            if (live?.visible !== undefined) {
                const conditions = { version: CONDITIONS_VERSION, list: live.visible.conditions };
                await readFilter(opening, { ...live.visible, conditions }, remap);
            }

            if (live?.selection !== undefined) {
                selectionMoved = true;
                await tx.selection.apply({ nodes: live.selection.filter((node) => nodeIds.has(node)), edges: [] });
            }
        } catch (error) {
            // The run is still computed, under what is in force, and the reader is told.
            problems.push({ code: isGraphtyError(error) ? error.code : "E_INTERNAL", params: { slice: "runs", id } });
        }
    };

    for (const run of runs.filter((saved) => !before.has(saved))) {
        await attempt(opening, "runs", () => readRun(opening, run, remap, underLive), run.id);
    }

    if (selectionMoved) {
        await readSelection(opening, savedSelection, nodeIds, edgeIds);
    }

    // After the runs, whose results a computed column may read; before what may read it.
    await readDerived(opening, state.derived);

    // A set the session refuses (a kept set reading a live state, say) is left out, and the reader
    // is told its id and the refusal's reason; the rest of the project opens.
    for (const set of waiting) {
        try {
            createSet(set);
            opening.restored.add("sets");
        } catch (error) {
            problems.push(setRefused(set.id, error));
        }
    }

    // The collapses, made again once the runs they group by are back, inside the open's own step.
    await readGroups(opening, state.groups);

    await readPlayback(opening, visibility, () => readFilter(opening, visibility ?? {}, remap));

    // A layer that read an older load's looks reads the columns they are carried into.
    // A project gives every layer back as it was left, on or off (#10843).
    await addStylesAndNotes(opening, doc.members, (value) => rewriteOldPaths(remap(value), lookPaths), name, true);
    await addTimelineRowAfterTree(opening, doc);
    await attempt(opening, "styles", () =>
        outsideWindowLayers(tx, state.visibility as Readonly<Record<string, unknown>> | undefined),
    );

    const attributes = tx.data.attributes();
    for (const named of (state.valueLabels ?? []) as { path: string; value: LabelledValue; label: string }[]) {
        const type = attributes.find((each) => each.path === named.path)?.type;
        const value = valueFromText(named.value, type);
        await attempt(opening, "valueLabels", () => tx.data.setValueLabel(named.path, value, named.label));
    }

    await readIssues(opening, state.issues);

    await readViews(opening, state.views);
    await readTours(opening, state.tours);
    // The session's starting cameras, after the project's own views, in the same opening step.
    await seedStartingCameras(opening);
}

/**
 * Restore the tours the session member saved, after the views their stops name. A file written
 * before tours were saved has none; a newer version of the field is reported and skipped.
 * @param opening - The open.
 * @param tours - The session member's `tours` field.
 */
async function readTours(opening: Opening, tours: unknown): Promise<void> {
    if (!isObject(tours)) {
        return;
    }

    if (tours.version !== TOURS_VERSION) {
        opening.problems.push({
            code: "E_UNSUPPORTED_VERSION",
            params: { slice: "tours", found: tours.version as number },
        });
        return;
    }

    const list = (Array.isArray(tours.list) ? (tours.list as unknown[]) : []).filter(isObject).map((entry) => {
        const { name, ...tour } = entry as unknown as { name: string } & Tour;
        return { name, tour };
    });
    if (list.length > 0) {
        await attempt(opening, "tours", () => opening.tx.tours.save(list));
    }
}

/**
 * The graph as a reader reads it, to compare: each node and edge record, without `_source.loads`,
 * its keys sorted.
 * @param tx - The transaction.
 * @returns The text.
 */
function readGraphText(tx: TransactionScope): string {
    const sorted = (record: Readonly<Record<string, unknown>>): Record<string, unknown> =>
        Object.fromEntries(
            Object.entries(record)
                .filter(([key]) => key !== SOURCE_LOADS)
                .sort(([a], [b]) => a.localeCompare(b)),
        );
    return JSON.stringify([
        tx.data.nodes({ scope: "graph" }).map((node) => sorted(node)),
        tx.data.edges({ scope: "graph" }).map((edge) => sorted(edge)),
    ]);
}

/** The column a record's loads are saved in. */
const SOURCE_LOADS = "_source.loads";

/**
 * Put the embedded graph in, then the sources and steps the file saved (the `source-steps`
 * experiment) over it. A file saved without them, opened with the experiment on, has its embedded
 * graph made into one source of kind `derived` and its step, as `nodeData` is (design 9.1), so a
 * staged file can be matched and joined onto it (issue #11459).
 * @param opening - The open.
 * @param steps - The sources and steps the file saved, if any were read.
 * @param graph - The embedded graph.
 * @param importGraph - Puts the embedded graph in and gives its edge ids by position.
 * @returns The edge ids this session gave the file's edges, by position.
 */
async function importWithSteps(
    opening: Opening,
    steps: SourcesRead["steps"],
    graph: NodeLink,
    importGraph: () => Promise<(EdgeId | undefined)[]>,
): Promise<(EdgeId | undefined)[]> {
    const edgeIds = await importGraph();
    const adopting = steps === undefined && opening.steps === true && graph.nodes.length + graph.links.length > 0;
    const restoring = adopting ? adoptedSteps(graph) : steps;
    if (restoring === undefined || (await restoreSteps(opening.tx, restoring))) {
        return edgeIds;
    }
    // The embedded graph is newer than the steps (a release without the experiment edited it and
    // wrote the member back as read), or one the derived step does not build as embedded: it
    // applies, and the steps are left out.
    await opening.tx.execute({ op: "data.steps-set", edit: { kind: "set", value: EMPTY_STEPS } });
    if (!adopting) {
        opening.problems.push({
            code: "W_SOURCE_STEPS_IGNORED",
            params: { kind: SOURCE_RECORD_MEMBER, pointer: "/members", graph: null },
        });
    }
    return importGraph();
}

/**
 * An embedded graph as one `derived` source and its `join.add`, as `nodeData` is (design 9.1).
 * @param graph - The embedded graph.
 * @returns The sources and steps, and their rows as read.
 */
function adoptedSteps(graph: NodeLink): NonNullable<SourcesRead["steps"]> {
    const [step] = compileRecords(
        { nodes: graph.nodes, edges: graph.links },
        new Map(),
        { nodeIdPath: "id", source: "source", target: "target" },
        false,
    ).steps as [DataStepsSetCommand];
    const copies = step.copies ?? {};
    return { value: applyEdit(EMPTY_STEPS, step.edit, copies), copies };
}

/**
 * Put back the sources and steps a project file saved (the `source-steps` experiment) over the
 * graph it embeds, and check that their build is the part of that graph they own. The records no
 * step builds (those an older file brought in before the experiment was on) stay as they were.
 * @param tx - The transaction, the embedded graph already in.
 * @param steps - The sources and steps, and their rows as read.
 * @returns True when the build is the graph as embedded; false when it differs, the build applied.
 */
async function restoreSteps(tx: TransactionScope, steps: NonNullable<SourcesRead["steps"]>): Promise<boolean> {
    const embedded = readGraphText(tx);
    await tx.execute({
        op: "data.steps-set",
        edit: { kind: "restore", value: steps.value },
        copies: steps.copies,
    });
    return readGraphText(tx) === embedded;
}

/**
 * A rule tree with every `"ghosted"` state leaf reading `"outsideWindow"`, however deep.
 * @param rule - The rule.
 * @returns The rule rewritten, or the same object when it reads no `"ghosted"` leaf.
 */
function ghostedLeavesOutside(rule: RuleTree): RuleTree {
    switch (rule.kind) {
        case "state":
            return rule.state === "ghosted" ? { ...rule, state: "outsideWindow" } : rule;
        case "all":
        case "any": {
            const of = rule.of.map((each) => ghostedLeavesOutside(each));
            return of.every((each, at) => each === rule.of[at]) ? rule : { ...rule, of };
        }
        case "not": {
            const of = ghostedLeavesOutside(rule.of);
            return of === rule.of ? rule : { ...rule, of };
        }
        case "union": {
            let moved = false;
            const branches = rule.branches.map((branch) => ({
                ...branch,
                steps: branch.steps.map((step) => {
                    const next = ghostedLeavesOutside(step.rule);
                    moved ||= next !== step.rule;
                    return next === step.rule ? step : { ...step, rule: next };
                }),
            }));
            return moved ? { ...rule, branches } : rule;
        }
        default:
            return rule;
    }
}

/**
 * A layer's selector with what it read as `"ghosted"` reading `"outsideWindow"`.
 * @param selector - The selector.
 * @returns It rewritten, or the same object when it reads no `"ghosted"`.
 */
function outsideSelector(selector: Selector): Selector {
    if (selector.match === "state" && selector.state === "ghosted") {
        return { match: "state", state: "outsideWindow" };
    }

    if (selector.match === "rule") {
        const where = ghostedLeavesOutside(selector.where);
        return where === selector.where ? selector : { ...selector, where };
    }

    return selector;
}

/**
 * Bring a timed project saved before what lies outside the time window had a state of its own up
 * to date: called only for a file without the session member's `outsideByLayers` mark, which every
 * save writes, and with a playback or a window saved, so a layer a reader points at `"ghosted"` today is never
 * rewritten. Its layers and sets reading `"ghosted"` (as a state selector or a rule leaf) meant
 * what lay outside the window, so they read `"outsideWindow"` now, and the saved `outside` (hidden
 * unless it says `"ghost"`; hidden when absent, as that was the default) is written to the style
 * layers the way `time.setSettings` writes it, as the window hid them then.
 * @param tx - The transaction.
 * @param visibility - The session member's `visibility`.
 */
async function outsideWindowLayers(
    tx: TransactionScope,
    visibility: Readonly<Record<string, unknown>> | undefined,
): Promise<void> {
    if (!savedBeforeOutsideWindow(tx, visibility)) {
        return;
    }

    const playback = visibility?.playback;
    await ghostedLayersOutside(tx);

    // Saved before the drawing lived in the layers, when what lay outside was hidden unless the
    // playback said "ghost": the layers selecting it are written to draw it that way.
    const saved =
        typeof playback === "object" && playback !== null && "outside" in playback ? playback.outside : undefined;
    await tx.time.setSettings({ outside: saved === "ghost" ? "ghost" : "hide" });
}

/**
 * Rewrite every layer reading `"ghosted"` to read `"outsideWindow"`.
 * @param tx - The transaction.
 */
async function ghostedLayersOutside(tx: TransactionScope): Promise<void> {
    for (const layer of tx.styles.list()) {
        const selector = layer.source.by === "element" ? layer.selector : outsideSelector(layer.selector);
        if (selector !== layer.selector) {
            await tx.styles.update(layer.id, { selector });
        }
    }
}

/**
 * Whether a file is a timed one saved before what lies outside the time window had a state of its
 * own: no `outsideByLayers` mark (every save writes it), a time field, and a playback or a window
 * saved. A file saved with the timeline off holds no playback and no window of instants
 * (`windowRaw` marked one of values), and its `"ghosted"` meant a held filter condition.
 * @param tx - The transaction, its settings read.
 * @param visibility - The session member's `visibility`.
 * @returns True when it is.
 */
function savedBeforeOutsideWindow(
    tx: TransactionScope,
    visibility: Readonly<Record<string, unknown>> | undefined,
): boolean {
    const playback = visibility?.playback;
    const played =
        (playback !== undefined && playback !== null) ||
        (visibility?.window !== undefined && visibility.window !== null && visibility.windowRaw !== true);
    return visibility?.outsideByLayers !== true && played && tx.time.field !== null;
}

/**
 * A saved set's definition with what its rule read as `"ghosted"` reading `"outsideWindow"`, for
 * a file {@link savedBeforeOutsideWindow}; read before the set is made, so it is checked as rewritten.
 * @param definition - The saved definition.
 * @param older - Whether the file is one.
 * @returns It rewritten, or the same value when it reads no `"ghosted"` or the file is not one.
 */
function ghostedSetOutside(definition: unknown, older: boolean): unknown {
    if (!older || !isObject(definition) || definition.kind !== "rule" || !isObject(definition.where)) {
        return definition;
    }

    const where = ghostedLeavesOutside(definition.where as unknown as RuleTree);
    return where === definition.where ? definition : { ...definition, where };
}

/**
 * The problem an open reports for a saved set the session refuses: its code, the set's id and,
 * when the refusal gives one, its reason (`"live-selection"` for a kept set reading a live state).
 * @param id - The saved set's id.
 * @param error - What the session threw.
 * @returns The problem.
 */
function setRefused(id: string, error: unknown): ProjectProblem {
    const reason = isGraphtyError(error) ? error.details.reason : undefined;
    return {
        code: isGraphtyError(error) ? error.code : "E_INTERNAL",
        params: { slice: "sets", id, ...(typeof reason === "string" ? { reason } : {}) },
    };
}

/**
 * Collapse again the groups a `graphty-session` member's `groups` names, in order, putting each
 * node standing in for one where it stood, and add back the edges that were added to a collapsed
 * node. A file without the field, or of a later version, collapses
 * nothing.
 * @param opening - The open.
 * @param saved - The member's `groups`.
 */
async function readGroups(opening: Opening, saved: unknown): Promise<void> {
    if (!isObject(saved) || saved.version !== GROUPS_VERSION || !Array.isArray(saved.collapsed)) {
        return;
    }

    const { tx } = opening;
    for (const decision of saved.collapsed as SavedCollapse[]) {
        await attempt(opening, "graph", async () => {
            const node = await tx.groups.collapse({ groupBy: decision.groupBy, group: decision.group });
            // Where the node standing in was left, when it was moved by hand, and its pin.
            if (decision.position !== undefined) {
                await tx.positions.set([{ id: node, ...decision.position }]);
            }

            if (decision.pinned === true) {
                await tx.positions.pin([node]);
            }
        });
    }

    if (Array.isArray(saved.added) && saved.added.length > 0) {
        const records = saved.added as Record<string, unknown>[];
        await attempt(opening, "graph", () =>
            tx.execute({
                op: "data.apply",
                mutation: { kind: "add-edges", records, source: "source", target: "target" },
            }),
        );
    }
}

/**
 * Put in force the filter, time window and filter conditions a `graphty-session` member's
 * `visibility` (or a saved run's live scope) holds, clearing each it does not hold.
 * @param opening - The open.
 * @param visibility - The member's `visibility`.
 * @param remap - Rewrites the set ids a rule names to the ones this session gave.
 */
async function readFilter(
    opening: Opening,
    visibility: Readonly<Record<string, unknown>>,
    remap: <T>(value: T) => T,
): Promise<void> {
    const shown = opening.tx.visibility as SessionVisibilityApi;
    const filter = visibility.filter ?? null;
    if (filter !== null || shown.filter !== null) {
        await shown.set(remap(filter) as never);
    }

    if (visibility.window !== null && visibility.window !== undefined) {
        await shown.restoreWindow(visibility.window as TimeWindow);
    } else if (shown.window !== null) {
        await shown.setWindow(null);
    }

    await readFilterConditions(opening, visibility, remap);
}

/**
 * Finish a `graphty-session` member's `visibility` after the runs: the project's own filter, which
 * the runs may have moved, then the playback and context, read on their own so a filter that
 * cannot be read never loses them.
 * @param opening - The open.
 * @param visibility - The member's `visibility`, or undefined for none.
 * @param restoreFilter - Restores the filter, or clears it for none.
 */
async function readPlayback(
    opening: Opening,
    visibility: Record<string, unknown> | undefined,
    restoreFilter: () => Promise<void>,
): Promise<void> {
    if (visibility === undefined) {
        // Cleared, should a run have put its own in force.
        await restoreFilter();
        return;
    }

    const { tx } = opening;
    await attempt(opening, "visibility", restoreFilter);

    await attempt(opening, "visibility", async () => {
        if (typeof visibility.playback === "object" && visibility.playback !== null) {
            // How what lies outside the window draws lives in the style layers now
            // (`outsideWindowLayers`).
            const { outside: _outside, ...playback } = visibility.playback as Record<string, unknown>;
            await (tx.visibility as SessionVisibilityApi).restorePlayback(
                Object.keys(playback).length === 0 ? null : playback,
            );
        }

        // Dispatched and awaited, not set through `showContext`, whose setter cannot hand back its
        // promise: an open aborted meanwhile (the element disposed) left that promise rejected
        // with no one to catch it.
        const show = visibility.showContext === true;
        if (tx.visibility.showContext !== show) {
            await tx.execute({ op: "visibility.context", show });
        }
    });
}

/**
 * Read the filter steps and conditions of a `graphty-session` member's `visibility`: the
 * conditions when the file holds ones this reader can read, else the steps, as every writer since
 * the steps were added writes them (`readSavedConditions`).
 * @param opening - The open.
 * @param visibility - The member's `visibility`.
 * @param remap - Rewrites the set ids a rule names to the ones this session gave.
 */
async function readFilterConditions(
    opening: Opening,
    visibility: Readonly<Record<string, unknown>>,
    remap: <T>(value: T) => T,
): Promise<void> {
    const { tx } = opening;
    // A malformed step is passed on as it is, for setSteps to refuse with its reason.
    const steps = (Array.isArray(visibility.steps) ? visibility.steps : []).map((step: unknown) =>
        typeof step === "object" && step !== null ? { ...step, rule: remap((step as { rule?: unknown }).rule) } : step,
    ) as FilterStep[];
    const read = readSavedConditions(
        visibility.conditions,
        steps,
        remap,
        (rule) => {
            assertVisibility(rule, null);
        },
        Array.isArray(visibility.steps),
    );
    opening.problems.push(...read.problems);
    if (read.conditions !== null) {
        await (tx.visibility as SessionVisibilityApi).restoreConditions(read.conditions);
    } else if (steps.length > 0) {
        await tx.visibility.setSteps(steps);
    } else if (tx.visibility.conditions.length > 0) {
        await (tx.visibility as SessionVisibilityApi).restoreConditions([]);
    }
}

/** The version of the session member's `derived` field. */
const DERIVED_VERSION = 1;

/**
 * Add back the computed columns the session member saved, working their values out from what the
 * project holds now. A newer version of the field is reported and skipped; a column that can no
 * longer be worked out (its run did not come back) is reported and skipped.
 * @param opening - The open.
 * @param derived - The session member's `derived` field.
 */
async function readDerived(opening: Opening, derived: unknown): Promise<void> {
    if (!isObject(derived)) {
        return;
    }

    if (derived.version !== DERIVED_VERSION) {
        opening.problems.push({
            code: "E_UNSUPPORTED_VERSION",
            params: { slice: "graph", found: derived.version as number },
        });
        return;
    }

    for (const column of Array.isArray(derived.columns) ? (derived.columns as unknown[]) : []) {
        const { kind, name, expression, score } = isObject(column) ? column : {};
        const options = { kind: kind as "node" | "edge" };
        await attempt(
            opening,
            "graph",
            () =>
                score === undefined
                    ? opening.tx.data.derive(name as string, expression as string, options)
                    : opening.tx.data.deriveScore(name as string, score as ScoreTerm[], options),
            `${String(kind)}:${String(name)}`,
        );
    }
}

/** The version of the session member's `issues` field. */
const ISSUES_VERSION = 1;

/**
 * Restore the data issues the session member saved: what the loads saw, the ignored issues and
 * the kept repeats. A newer version of the field is reported and skipped.
 * @param opening - The open.
 * @param issues - The session member's `issues` field.
 */
async function readIssues(opening: Opening, issues: unknown): Promise<void> {
    if (!isObject(issues)) {
        return;
    }

    if (issues.version !== ISSUES_VERSION) {
        opening.problems.push({
            code: "E_UNSUPPORTED_VERSION",
            params: { slice: "graph", found: issues.version as number },
        });
        return;
    }

    const { facts, ignored, kept, fixed } = issues;
    await attempt(opening, "graph", () =>
        opening.tx.execute({
            op: "data.issues",
            state: { facts, ignored, kept, ...(fixed === undefined ? {} : { fixed }) } as IssueState,
        }),
    );
}

/**
 * Declare the columns the session member says were declared. A file written before declarations
 * were saved has none; a newer version of the field is reported and skipped.
 * @param opening - The open.
 * @param declarations - The session member's `declarations` field.
 */
async function readDeclarations(opening: Opening, declarations: unknown): Promise<void> {
    if (!isObject(declarations)) {
        return;
    }

    if (declarations.version !== DECLARATIONS_VERSION) {
        opening.problems.push({
            code: "E_UNSUPPORTED_VERSION",
            params: { slice: "attributes", found: declarations.version as number },
        });
        return;
    }

    for (const column of Array.isArray(declarations.columns) ? (declarations.columns as unknown[]) : []) {
        const { kind, name, ...declaration } = (isObject(column) ? column : {}) as {
            kind?: unknown;
            name?: unknown;
        } & Record<string, unknown>;
        await attempt(
            opening,
            "attributes",
            () => opening.tx.data.declare({ kind, name } as never, declaration as never),
            `${String(kind)}:${String(name)}`,
        );
    }
}

/**
 * Restore the column settings the session member saved: the hidden columns, the types and the
 * renames. The saved rows already hold the converted values and the new names, so only the
 * settings are restored. A newer version of the field is reported and skipped.
 * @param opening - The open.
 * @param columns - The session member's `columns` field.
 */
async function readColumnSettings(opening: Opening, columns: unknown): Promise<void> {
    if (!isObject(columns)) {
        return;
    }

    if (columns.version !== COLUMNS_VERSION) {
        opening.problems.push({
            code: "E_UNSUPPORTED_VERSION",
            params: { slice: "attributes", found: columns.version as number },
        });
        return;
    }

    const { hidden, types, renamed } = columns;
    await attempt(opening, "attributes", () =>
        opening.tx.execute({
            op: "data.columns",
            settings: { hidden, types, renamed } as unknown as ColumnSettings,
        }),
    );
}

/**
 * Run one saved run again, then give it back its reader's name. A file written before runs were
 * saved as commands also holds the run's result; it is not read: the run is computed again
 * (design/owner-standing-rules.md, rule 6).
 * @param opening - The open.
 * @param run - The saved run.
 * @param remap - Rewrites the set ids a run names to the ones this session gave.
 * @param underLive - Puts in force the filter or selection the run ran under, when it saved one.
 */
async function readRun(
    opening: Opening,
    run: SavedRun,
    remap: <T>(value: T) => T,
    underLive: (run: SavedRun) => Promise<void>,
): Promise<void> {
    const { tx } = opening;
    await underLive(run);
    const { algorithm, params, scope, seed, sample, exact } = remap(run);
    const restoring = tx.runs.start(algorithm, params, {
        as: run.id,
        style: false,
        ...(scope === undefined ? {} : { scope }),
        ...(seed === undefined ? {} : { seed }),
        ...(sample === undefined ? {} : { sample }),
        ...(exact === undefined ? {} : { exact }),
    });
    // Before it is recorded: a minted id stays minted, so a later start of the
    // same question answers to it rather than minting a second one (#6227).
    if (run.derived === true) {
        opening.restoreDerived(run.id);
    }

    await restoring;
    // A file written before runs carried the reader's name has none to give back.
    if (typeof run.name === "string") {
        await tx.runs.rename(run.id, run.name);
    }
}

/** How many nodes and edges a scope holds. */
interface ElementCount {
    readonly nodes: number;
    readonly edges: number;
}

/**
 * Whether two counts are the same.
 * @param a - One.
 * @param b - The other, or null for a scope that does not resolve.
 * @returns True when both sides agree.
 */
function sameCount(a: ElementCount, b: ElementCount | null): boolean {
    return b !== null && a.nodes === b.nodes && a.edges === b.edges;
}

/** One finished run as a results member keeps it: the command that started it. */
interface SavedRun {
    readonly id: RunId;
    /** Whether the element minted the id rather than the author naming it. */
    readonly derived?: boolean;
    readonly algorithm: string;
    readonly params?: Readonly<Record<string, unknown>>;
    readonly scope?: never;
    readonly seed?: number;
    readonly sample?: number;
    readonly exact?: boolean;
    /**
     * How many elements its scope held when it ran: written by files from #6201 until runs saved
     * their live scope, and read only for a run with no `live`.
     */
    readonly ranOn?: ElementCount;
    /** The reader's own name for the run (`runs.rename`); absent in older files and unnamed runs. */
    readonly name?: string;
    /** What its live keywords stood for when it ran; absent in older files and other scopes. */
    readonly live?: RunLiveScope;
}

export { PROJECT_FILE } from "../catalog/types";
export { DOCUMENT_SECTIONS } from "./document2/types";

/**
 * The file name the element gives a project: `<name>.graphty.json`, or `project.graphty.json`
 * for a project with no name. Opening a file with that name gives a named project its name back.
 * A version 2 section file (`save({ format: 2, form: "section" })`) is `<name>.graphty-<section>.json`.
 * @param name - The project's name, such as `session.project.name`; blank or null for none.
 * @param options - `section`: the one section of a version 2 section file.
 * @param options.section - The section.
 * @returns The file name.
 */
export function projectFileName(
    name: string | null | undefined,
    options: { readonly section?: DocumentSection } = {},
): string {
    const stem = name === null || name === undefined || name.trim() === "" ? "project" : name;
    return options.section === undefined
        ? `${stem}${PROJECT_FILE.extension}`
        : stem + PROJECT_FILE.extension.replace(/\.json$/, `-${options.section}.json`);
}

/**
 * Refuses to open a project over unsaved changes unless the caller discards them.
 * @param dirty - The session has unsaved changes.
 * @param discard - The caller's `discard` option.
 * @throws {GraphtyError} E_UNSAVED_CHANGES when there are changes to lose.
 */
function refuseUnsaved(dirty: boolean, discard: boolean | undefined): void {
    if (dirty && discard !== true) {
        throw new GraphtyError({
            code: "E_UNSAVED_CHANGES",
            message: "The session has unsaved changes. Pass { discard: true } to open the project over them.",
            source: "data",
        });
    }
}

/**
 * The project's name from a file's name: without `.graphty.json` or `.json`.
 * @param fileName - The file's name.
 * @returns The name, or null for none.
 */
function nameOfFile(fileName: string | undefined): string | null {
    const name = fileName?.replace(/(\.graphty)?\.json$/i, "").trim();
    return name === undefined || name === "" ? null : name;
}

// ---------------------------------------------------------------------------------------------
// The API
// ---------------------------------------------------------------------------------------------

/** Each session's way to mark its project unsaved; see {@link markProjectUnsaved}. */
const UNSAVED = new WeakMap<object, () => void>();

/**
 * Mark a session's project as holding work never saved to a file, whatever its history says: an
 * autosave restore puts back the `dirty` flag the work had, after `open()` made it clean. Internal.
 * @param session - The session.
 */
export function markProjectUnsaved(session: GraphSession): void {
    UNSAVED.get(session)?.();
}

/**
 * A saved project id, when it is one: a string of 1 to 128 letters, digits, `-` and `_`.
 * @param value - What the file holds.
 * @returns The id, or undefined.
 */
function projectIdOf(value: unknown): string | undefined {
    return typeof value === "string" && /^[\w-]{1,128}$/.test(value) ? value : undefined;
}

/**
 * Build a session's project API.
 * @param session - The session.
 * @param dispatcher - Its dispatcher.
 * @param canned - Where saved results wait for the runs an open starts; the session's executor
 *     answers from it.
 * @param hooks - What the session lends it.
 * @param hooks.announce - Publishes `project:status`.
 * @param hooks.isDerived - Whether the element minted a run's id.
 * @param hooks.restoreDerived - Marks a restored run's id as minted by the element.
 * @param hooks.scopeCountOf - How many elements a run over a scope would hold now.
 * @param hooks.sources - Writes and restores the loads from network sources.
 * @param hooks.projectChanged - Called once an open has read the project's id, before anything is
 *     fetched, and again once its source loads are restored.
 * @param hooks.scratch - A new session with this one's experiments, to read a referenced source in.
 * @returns The API.
 */
export function projectOf(
    session: GraphSession,
    dispatcher: Dispatcher,
    canned: CannedOutcomes,
    hooks: {
        readonly announce: (change: ProjectStatus) => void;
        readonly isDerived: (id: RunId) => boolean;
        readonly restoreDerived: (id: RunId) => void;
        readonly scopeCountOf: (spec?: Scope) => ElementCount | null;
        readonly sources?: NetworkSourceRecords;
        readonly projectChanged?: () => void;
        /** A new session with this one's experiments, to read a referenced source in. */
        readonly scratch: () => GraphSession;
    },
): ProjectApi {
    const {
        announce,
        isDerived,
        restoreDerived,
        scopeCountOf,
        sources: networkSources,
        projectChanged,
        scratch,
    } = hooks;
    const network = (): NetworkApiInternal | undefined =>
        (session as Partial<Pick<GraphSession, "network">>).network as NetworkApiInternal | undefined;
    let id = newDocumentId();
    // Clean means: the history's cursor is on the save point's step (null: the baseline), and
    // nothing has been merged into that step or cleared from under it. A save made with
    // `markSaved: false` keeps its own point, followed the same way, until `markSaved` adopts it.
    let point: SavePoint = { step: null, lost: false, seq: 0 };
    // Unmarked saves: the point alone is followed, and the SavedProject (with its text) is held
    // only weakly, so a write that failed and is never marked keeps no copy of the file alive.
    const waiting = new Set<SavePoint>();
    const pointOf = new WeakMap<SavedProject, SavePoint>();
    // An unmarked save's asset choices, remembered when it is marked saved.
    const rememberOf = new WeakMap<SavedProject, () => void>();
    let seq = 0;
    let top: string | null = null;
    let last: ProjectStatus = { name: null, dirty: false };
    // One step, not the published list, which every change rebuilds.
    const topNow = (): string | null => dispatcher.history.stepAt(dispatcher.history.position - 1)?.id ?? null;
    const isDirty = (): boolean => point.lost || topNow() !== point.step;
    const nameNow = (): string | null => session.config.name ?? null;
    const tell = (): void => {
        const now = { name: nameNow(), dirty: isDirty() };
        if (now.name !== last.name || now.dirty !== last.dirty) {
            last = now;
            announce(now);
        }
    };
    const pointNow = (): SavePoint => ({ step: topNow(), lost: false, seq: ++seq });
    const adopt = (next: SavePoint): void => {
        point = next;
        for (const each of waiting) {
            if (each.seq <= next.seq) {
                waiting.delete(each);
            }
        }

        tell();
    };

    UNSAVED.set(session, () => {
        point.lost = true;
        tell();
    });
    // How a save keeps a load is saved with the project, outside the history.
    session.on("source:copy", () => {
        point.lost = true;
        tell();
    });

    // Until the project is saved, opened or changed, the step holding its first `data.import`
    // (alone, or in a transaction with what the load sets up) is its baseline: a graph read from a
    // sample or a file is not an unsaved change. Undoing past it is.
    let fresh = true;
    // Whether the project was ever saved or opened: until then, clearing the history of a session
    // that holds no graph makes it new again, so the next first import is its baseline (an
    // application's own setup steps before a load, cleared, do not make the load an unsaved change).
    let settled = false;
    const isFirstImport = (): boolean => {
        const { history } = dispatcher;
        const first = history.stepAt(0);
        return (
            fresh &&
            history.length === 1 &&
            history.position === 1 &&
            first !== undefined &&
            first.ops.includes("data.import") &&
            (point.step === null || point.step === first.id) &&
            !point.lost
        );
    };

    session.on("history:changed", ({ reason }) => {
        if (reason === "pending" && fresh) {
            // Still loading: the step it records decides.
            return;
        }

        // A load that starts the history clears it too, holding its graph: that load is the baseline.
        // Read from the records, never by freezing a snapshot: a clear of the data clears the history,
        // and a snapshot frozen of the emptied store is one an accelerator would be told to release.
        if (reason === "clear" && !settled && dispatcher.state.graph.nodes.size === 0) {
            fresh = true;
            point = { step: null, lost: false, seq: ++seq };
            top = topNow();
            tell();
            return;
        }

        if ((reason === "record" || reason === "merge") && isFirstImport()) {
            point = pointNow();
            top = topNow();
            tell();
            return;
        }

        if (reason !== "size") {
            fresh = false;
        }

        for (const each of [point, ...waiting.values()]) {
            if (reason === "merge" && topNow() === each.step) {
                each.lost = true;
            } else if (reason === "clear") {
                each.lost ||= top !== each.step;
                each.step = null;
            } else if (reason === "evict" && each.step === null) {
                each.lost = true;
            }
        }

        top = topNow();
        tell();
    });

    /**
     * Open a project over the session: its graph and slices in one transaction, its network
     * loads waiting, and a fresh history.
     * @param doc - the read document
     * @param fileName - the file's name, if it had one
     * @param discard - whether unsaved changes may be lost
     * @param problems - collects what could not be restored
     * @param restored - collects the slices that were
     * @param ownWork - whether the file is the reader's own work (`ProjectOpenOptions.ownWork`)
     */
    const openProject = async (
        doc: ReadDocument,
        fileName: unknown,
        discard: boolean,
        problems: ProjectProblem[],
        restored: Set<ProjectSlice>,
        ownWork: boolean,
    ): Promise<void> => {
        refuseUnsaved(isDirty(), discard);

        const data = doc.members.get("graphty-data")?.[0];
        const member = doc.members.get(SOURCE_RECORD_MEMBER)?.[0];
        if (data === undefined) {
            throw member?.data === "steps" ? stepsOnly() : badDocument({ member: "graphty-data" });
        }

        const graph = withoutTypes(nodeLinkOf(data), member);
        const state = doc.members.get("graphty-session")?.[0];
        // A file cannot approve its own fetches: an older one's saved network policy is ignored.
        if (state?.network !== undefined) {
            problems.push({ code: "W_NETWORK_POLICY_IGNORED", params: { kind: "graphty-session" } });
        }
        // How the project it replaces kept its URLs is not this project's.
        (session.assets as AssetsApiInternal).forgetProjectStorage();
        await restoreAssetsOf(session, doc, problems);
        const name = doc.name ?? nameOfFile(typeof fileName === "string" ? fileName : undefined);
        // A project opens with a fresh history: its opened state is the baseline, and the steps
        // before it go when it is in. Undo pressed while it opens never cancels it, and work the
        // reader starts meanwhile stays theirs to undo.
        const opening: TransactionOptions = {
            fact: { code: "project.open", params: { name: name ?? null } },
            starts: true,
            trigger: "project",
        };
        projectBoundary(session, "open");
        // After the boundary, which keeps the work it replaces under its own id; before anything
        // the project names is fetched, so the page's remembered hosts for it apply.
        const before = id;
        id = projectIdOf(state?.id) ?? newDocumentId();
        projectChanged?.();
        // The loads saved as references are read again, through the network gate, and their
        // rows take the placeholders' places before anything binds to the graph.
        const filled = await fillReferences({
            session,
            nodes: graph.nodes,
            links: graph.links,
            data,
            member,
            scratch,
            network: network(),
        });
        problems.push(...filled.problems);
        const opened: NodeLink = { ...graph, nodes: filled.nodes, links: filled.links };
        const read: SourcesRead = readSourcesMember(member, {
            pointer: `/members/${String(member === undefined ? -1 : doc.positions.get(member))}`,
            data,
            nodes: opened.nodes,
            links: opened.links,
            isRegistered: (id) => sourceDescriptors().some((entry) => entry.id === id),
            isGenerator: (generator) => GENERATOR_CATALOG.some((entry) => entry.name === generator),
            now: new Date().toISOString(),
            steps: session.features.has("source-steps"),
        });
        problems.push(...read.problems);
        // A reference that could not be read is written back as the file held it.
        const loads: SourcesRead =
            filled.unread.size === 0 ? read : { ...read, facts: withKeptEntries(read.facts, filled.unread, member) };
        try {
            await session.transaction(
                "Open project",
                (tx) =>
                    readProject(
                        {
                            tx,
                            problems,
                            restored,
                            playback: dispatcher.state.visibility.playback,
                            services: dispatcher.services,
                            restoreDerived,
                            scopeCountOf,
                            ...(filled.linkAt === undefined ? {} : { linkAt: filled.linkAt }),
                            starting: startingCamerasOf(dispatcher),
                            steps: session.features.has("source-steps"),
                        },
                        doc,
                        opened,
                        name,
                        loads,
                    ),
                opening,
            );
        } catch (error) {
            id = before;
            projectChanged?.();
            throw error;
        }
        // The network loads wait, fetching nothing, until the application runs them.
        networkSources?.restore(member === undefined ? undefined : loads, ownWork);
        // A reference read again from a URL can be read again, as the load it was.
        (session.data as Partial<Pick<SessionData, "keepOpenedInputs">>).keepOpenedInputs?.(filled.inputs ?? new Map());
        // Its restored source loads on the hosts remembered for it run now.
        projectChanged?.();
        fresh = false;
        settled = true;
        // Saved at the baseline: anything the reader did while it opened is a change.
        adopt({ ...pointNow(), step: null });
    };

    /**
     * Open a plain graphty document into the session: its graph when the session is empty, its
     * styles and notes, and a problem for each project slice it cannot hold.
     * @param doc - the read document
     * @param problems - collects what could not be restored
     * @param restored - collects the slices that were
     * @param starts - whether it starts the history (`ProjectOpenOptions.history`)
     */
    const openDocument = async (
        doc: ReadDocument,
        problems: ProjectProblem[],
        restored: Set<ProjectSlice>,
        starts: boolean,
    ): Promise<void> => {
        const data = doc.members.get("graphty-data")?.[0];
        const graph =
            data === undefined || session.data.nodes({ scope: "graph" }).length > 0 ? undefined : nodeLinkOf(data);
        await restoreAssetsOf(session, doc, problems);
        fresh = false;
        settled = true;
        await session.transaction(
            "Open document",
            async (tx) => {
                const opening = {
                    tx,
                    problems,
                    restored,
                    services: dispatcher.services,
                    restoreDerived,
                    scopeCountOf,
                    steps: session.features.has("source-steps"),
                };
                if (graph !== undefined) {
                    await importWithSteps(opening, undefined, graph, () =>
                        importInto(tx, graph, data?.source, data?.sources),
                    );
                    restored.add("graph");
                }

                for (const kind of [
                    "graphty-session",
                    "graphty-arrangement",
                    "graphty-results",
                    "graphty-view-state",
                    SOURCE_RECORD_MEMBER,
                ] as const) {
                    if (doc.members.has(kind)) {
                        problems.push({ code: "E_UNSUPPORTED", params: { kind } });
                    }
                }

                await addLegacyShaders(opening, doc.members.get("graphty-style") ?? [], undefined);
                await addStylesAndNotes(opening, doc.members, (value) => value, doc.name ?? null, false);
            },
            starts ? { ...OPEN_DOCUMENT, starts } : OPEN_DOCUMENT,
        );
    };

    /**
     * Freeze a written document into the file `save` returns, and move the save point.
     * @param document - The document.
     * @param written - The member kinds or section keys written, in file order.
     * @param leftOut - What the save could not write.
     * @param options - The save's options.
     * @param copy - Whether the file is a copy (a section file or a subset of sections), which never
     *     moves the save point.
     * @returns The file and its report.
     */
    const finishSave = (
        document: Record<string, unknown>,
        written: readonly string[],
        leftOut: readonly ProjectProblem[],
        options: ProjectSaveOptions,
        copy = false,
    ): SavedProject => {
        // What this save was told is how the next save without a choice keeps the same URL,
        // once its file is written: now, or at `markSaved` for a save that waits on its write.
        // A copy that is never marked saved, or a write that failed, changes nothing.
        const remember = (): void => {
            for (const [url, storage] of Object.entries(options.assets ?? {})) {
                (session.assets as AssetsApiInternal).rememberStorage(url, storage);
            }
        };

        const text = JSON.stringify(document);
        const saved: SavedProject = Object.freeze({
            text,
            report: Object.freeze({ bytes: new TextEncoder().encode(text).length, written, leftOut }),
        });
        if (copy) {
            // A section file or a subset of sections is a copy: it is not the project, so it never
            // moves the save point, now or at `markSaved`.
            return saved;
        }

        if (options.markSaved === false) {
            // Not saved until it is marked (a copy the element keeps for itself never is), so the
            // first import after it can still be where the project starts.
            const waited = pointNow();
            waiting.add(waited);
            pointOf.set(saved, waited);
            rememberOf.set(saved, remember);
        } else {
            fresh = false;
            settled = true;
            adopt(pointNow());
            remember();
        }

        return saved;
    };

    /**
     * Run a save's read on the committed project: a source draft's After drawn on the graph is not
     * part of it.
     * @param read - The read.
     * @returns What it returned.
     */
    const committedOnly = <T>(read: () => T): T => {
        const data = session.data as Partial<Pick<SessionData, "withoutDrawnDraft">>;
        return data.withoutDrawnDraft === undefined ? read() : data.withoutDrawnDraft(read);
    };

    /**
     * Save the session as a version 2 document.
     * @param options - The save's options.
     * @returns The file and its report.
     */
    const saveVersion2 = async (options: ProjectSaveOptions): Promise<SavedProject> => {
        const extensions = checkedExtensions(options.extensions ?? {});
        const { isWholeSave, saveDocument2, SECTION_CODECS } = await import("./document2/onDemand");
        const { document, written, problems } = await saveDocument2(
            session,
            SECTION_CODECS,
            {
                ...(options.sections === undefined ? {} : { sections: options.sections }),
                ...(options.form === undefined ? {} : { form: options.form }),
                ...(options.results === undefined ? {} : { results: options.results }),
                ...(options.embed === undefined ? {} : { embed: options.embed }),
                ...(options.paths === undefined ? {} : { paths: options.paths }),
                ...(options.rewriteRecipe === undefined ? {} : { rewriteRecipe: options.rewriteRecipe }),
                ...(options.handles === undefined ? {} : { handles: options.handles }),
                ...(options.location === undefined ? {} : { location: options.location }),
                ...(options.assets === undefined ? {} : { assets: options.assets }),
                extensions,
            },
            isDerived,
        );
        // Only a full file of every default section, the data included, is the project.
        const whole = isWholeSave(written, options.form);
        return finishSave(
            document,
            written,
            [...problems, ...(written.includes("data") ? leftOutOfVersion2(session, dispatcher, written) : [])],
            options,
            !whole,
        );
    };

    /**
     * Open a version 2 document over the session: a data section
     * in replace mode opens a project, with a fresh history; anything else is one undoable step.
     * @param value - The parsed file.
     * @param options - The open's options.
     * @param fileName - The file's name, if it had one.
     * @param before - What a migration to version 2 reported.
     * @returns The report.
     */
    const openVersion2 = async (
        value: Record<string, unknown>,
        options: ProjectOpenOptions,
        fileName: unknown,
        before: readonly DocumentProblem[],
    ): Promise<ProjectOpenReport> => {
        // Fetched before the section is built, which builds it synchronously; an abort rejects
        // here, before anything is applied. A file cannot approve its own fetches, and never makes
        // one for a data section the open would not build.
        checkColumns(options.columns);
        const fetches = options.fetchSources ?? options.ownWork === true;
        const { isJsonObject, openDocument2, parseDocument, refetchSources, rememberRefetch, SECTION_CODECS } =
            await import("./document2/onDemand");
        const limit = options.limits?.fileBytes ?? DEFAULT_FILE_BYTES;
        await refetchSources(value, {
            ...(options.location === undefined ? {} : { location: options.location }),
            ...(options.files === undefined ? {} : { files: options.files }),
            ...(options.signal === undefined ? {} : { signal: options.signal }),
            fetch: fetches,
            limit,
            builds: () =>
                !fetches ||
                ((options.sections?.includes("data") ?? true) &&
                    parseDocument(value, SECTION_CODECS).sections.has("data")),
            scratch,
        });
        const parsed = parseDocument(value, SECTION_CODECS);
        const wrapperId = projectIdOf(parsed.wrapper.id);
        const wrapperName = typeof parsed.wrapper.name === "string" ? parsed.wrapper.name : null;
        const outcome = await openDocument2(session, SECTION_CODECS, parsed, openChoicesOf(options), {
            canned,
            restoreDerived,
            isDerived,
            beforeReplace: () => {
                refuseUnsaved(isDirty(), options.discard);
                (session.assets as AssetsApiInternal).forgetProjectStorage();
                projectBoundary(session, "open");
                id = wrapperId ?? newDocumentId();
                projectChanged?.();
            },
            name: wrapperName ?? nameOfFile(typeof fileName === "string" ? fileName : undefined),
            clear: (tx) => clearInto(tx, dispatcher.state.visibility.playback),
            // `data.refresh` reads a held source again from where this open read it, and a
            // save writes every path read relative to it.
            opened: () => {
                rememberRefetch(session, openedHow(options, limit));
            },
        });
        fresh = false;
        settled = true;
        if (outcome.replaced) {
            // Saved at the baseline: anything the reader did while it opened is a change.
            adopt({ ...pointNow(), step: null });
        }

        const { extensions } = parsed.wrapper;
        return Object.freeze({
            opened: outcome.replaced ? ("project" as const) : ("document" as const),
            name: nameNow(),
            restored: Object.freeze(outcome.restored),
            problems: Object.freeze([...before, ...outcome.problems]),
            extensions: isJsonObject(extensions) ? extensions : {},
        });
    };

    /**
     * Write a version 1 file and move the save point, as `save` does once it knows what to leave out.
     * @param options - What `save` was given.
     * @param references - The rows of loads kept as references that the file leaves out.
     * @returns The file.
     */
    const saveNow = (options: ProjectSaveOptions, references?: LeaveOut): SavedProject => {
        const { document, leftOut } = committedOnly(() =>
            write({ session, dispatcher, isDerived }, options, references),
        );
        return finishSave(
            document,
            (document.members as { kind: string }[]).map((member) => member.kind),
            leftOut,
            options,
        );
    };

    return {
        get name() {
            return nameNow();
        },
        get id() {
            return id;
        },
        get dirty() {
            return isDirty();
        },
        rename(name) {
            return session.config.set({ name });
        },
        assetChoices() {
            return assetChoices(session);
        },
        async describe(options = {}) {
            const { describeSave, SECTION_CODECS } = await import("./document2/onDemand");
            return describeSave(session, SECTION_CODECS, isDerived, {
                ...(options.sections === undefined ? {} : { sections: options.sections }),
                ...(options.form === undefined ? {} : { form: options.form }),
                ...(options.paths === undefined ? {} : { paths: options.paths }),
                ...(options.handles === undefined ? {} : { handles: options.handles }),
                ...(options.location === undefined ? {} : { location: options.location }),
            });
        },
        async inspect(source, options = {}) {
            checkColumns(options.columns);
            const limit = options.limits?.fileBytes ?? DEFAULT_FILE_BYTES;
            if (!(await mayBeDocument(source))) {
                refuseOverLimit(source, limit);
                return undefined;
            }

            const text = await textOf(source, limit);
            const read = await version2Of(text, options.migrate === true);
            if (read === undefined || !("value" in read)) {
                return undefined;
            }

            const { describeFile, parseDocument, SECTION_CODECS } = await import("./document2/onDemand");
            const parsed = parseDocument(read.value, SECTION_CODECS);
            return describeFile(session, SECTION_CODECS, parsed, [...read.problems, ...parsed.problems], {
                ...(options.sections === undefined ? {} : { sections: options.sections }),
                ...(options.dataMode === undefined ? {} : { dataMode: options.dataMode }),
                ...(options.columns === undefined ? {} : { columns: options.columns }),
            });
        },
        save(options = {}) {
            const versionTwoOnly = (
                ["sections", "form", "results", "embed", "paths", "handles", "location", "rewriteRecipe"] as const
            ).find((key) => options[key] !== undefined);
            if (options.format !== 2 && versionTwoOnly !== undefined) {
                // Never ignored: a version 1 file cannot hold what the option asks for.
                return Promise.reject(
                    new GraphtyError({
                        code: "E_BAD_COMMAND",
                        message: `The save option ${versionTwoOnly} needs format: 2.`,
                        source: "data",
                        details: { key: versionTwoOnly, format: options.format ?? 1 },
                    }),
                );
            }

            if (options.format === 2) {
                return committedOnly(() => saveVersion2(options));
            }

            const referenced = (session.data as Partial<Pick<SessionData, "referenceLoads">>).referenceLoads?.() ?? [];
            // A load kept as a reference is read once to tell which rows the file can leave out;
            // with a group collapsed the file holds the expanded graph, so it keeps copies.
            if (referenced.length === 0 || expandedGraph(session) !== null) {
                return Promise.resolve(saveNow(options));
            }

            const derived = session.data.derivedColumns();
            const named = (kind: "node" | "edge"): ReadonlySet<string> =>
                new Set(derived.filter((column) => column.kind === kind).map((column) => column.name));
            return planLeaveOut({
                session,
                loads: referenced,
                computed: { node: named("node"), edge: named("edge") },
                scratch,
                network: network(),
            }).then((plan) => {
                // Worked out now, in the tick the file is written, from the graph as it is now.
                const still = (session.data as SessionData).referenceLoads().map((each) => each.key);
                return expandedGraph(session) === null ? saveNow(options, plan(new Set(still))) : saveNow(options);
            });
        },
        markSaved(saved) {
            rememberOf.get(saved)?.();
            rememberOf.delete(saved);
            const waited = pointOf.get(saved);
            if (waited !== undefined && waiting.has(waited)) {
                fresh = false;
                settled = true;
                adopt(waited);
            }
        },
        async open(source, options = {}) {
            /**
             * A data file, loaded at once when it is a graph file the `load` option asks for, else read
             * into a draft, as `session.data.prepare` reads it, that loads when its caller loads it.
             * @param input - The file, as `session.data` takes it.
             * @param asked - The open's options.
             * @returns The report.
             */
            const openData = async (input: DataSourceInput, asked: ProjectOpenOptions): Promise<ProjectOpenReport> => {
                const data = session.data as SessionData;
                const loaded = asked.load !== undefined && (await data.readsAsGraph(input));
                if (loaded) {
                    await session.data.import(input, asked.load);
                }
                const draft = loaded ? undefined : await session.data.prepare(input, asked.draft);
                return Object.freeze({
                    opened: "graph" as const,
                    ...(draft === undefined ? { loaded: true } : { draft }),
                    name: nameNow(),
                    restored: Object.freeze([]),
                    problems: Object.freeze([]),
                    extensions: Object.freeze({}),
                });
            };

            // Its place in the session's load line is taken now, before the file is read, so a
            // load asked for before the open lands before it, and one asked for after lands after
            // it, whichever read finishes first (issue #3525). The autosave restore opens here too.
            const line = loadLineOf(dispatcher);
            const turn = line.join();
            const limit = options.limits?.fileBytes ?? DEFAULT_FILE_BYTES;
            let opened: Awaited<ReturnType<typeof readOpened>>;
            try {
                opened = await readOpened(source, limit, options.migrate === true);
            } catch (error) {
                // An unreadable or refused file gives its place up, so nothing waits behind it.
                turn.leave();
                throw error;
            }
            const { text, doc, version2 } = opened;
            const fileName = options.fileName ?? (source as { name?: unknown }).name;
            if (doc !== undefined || version2 !== undefined) {
                // A draft of the sources and steps drafts over the project this replaces. A data
                // file replaces nothing: its draft stays, and a write the file leads to meets it.
                (session.data as Partial<Pick<SessionData, "discardDraft">>).discardDraft?.();
            }
            if (version2 !== undefined) {
                const { value, problems } = version2;
                return line.opening(turn, () => openVersion2(value, options, fileName, problems));
            }

            if (doc === undefined) {
                // Not a graphty document: a data file, read the way session.data.prepare reads one, or
                // loaded as session.data.import loads it. Either load takes a place of its own.
                turn.leave();
                return openData(await dataSourceOf(source, () => text ?? textOf(source, limit), fileName), options);
            }

            const isProject = doc.members.has("graphty-session");
            const problems = [...doc.problems];
            const restored = new Set<ProjectSlice>();

            await line.opening(turn, () =>
                isProject
                    ? openProject(doc, fileName, options.discard === true, problems, restored, options.ownWork === true)
                    : openDocument(doc, problems, restored, options.history === "start"),
            );

            return Object.freeze({
                opened: isProject ? "project" : "document",
                name: nameNow(),
                restored: Object.freeze([...restored]),
                problems: Object.freeze(problems),
                extensions: doc.extensions,
            });
        },
    };
}
