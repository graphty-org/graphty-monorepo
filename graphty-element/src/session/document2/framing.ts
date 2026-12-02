/**
 * @file Version 2 framing (spec 2, 3, 8.5, 9): what form a file is, the wrapper and the section
 * header, `$schema`, `created` and `modified`, kind and key agreement, and the sections a reader
 * cannot load, held verbatim and written back. Section content is the codecs'.
 *
 * The size and depth limits are today's open-time checks, applied by `project.open` before a file
 * reaches this module. Nothing here reaches Babylon.js, Lit or the DOM.
 */

import { GraphtyError } from "../../errors/GraphtyError";
import { upgradeStorePaths } from "../storePaths";
import type { GraphSession } from "../types";
import { projectMemory, watchBoundaries } from "./memory";
import { migrateSection } from "./migration";
import {
    type BindsTo,
    type CodecRegistry,
    DOCUMENT_SECTIONS,
    type DocumentProblem,
    type DocumentSection,
    HEADER_MEMBERS,
    type JsonObject,
    type ReadSection,
    type SectionCodec,
    type SectionHeader,
    type SectionWrite,
} from "./types";

/** The wrapper's kind and the only wrapper version this reader knows. */
const WRAPPER_KIND = "graphty-document";
const WRAPPER_VERSION = 2;

/** The first version of each section kind that is a version 2 section (spec 9 rule 2). */
const FIRST_VERSION: Readonly<Record<DocumentSection, number>> = {
    data: 2,
    style: 2,
    recipe: 2,
    settings: 1,
    results: 2,
    notes: 2,
    view: 1,
};

/**
 * Why a section is held (spec 8.4): a newer `version`, a required `extension`, `data` that cannot
 * be built whole, a known key holding another `kind`, an `unknown` `sections` key, and a
 * `malformed` value (not an object, or no integer version), kept the same way.
 */
type HeldReason = "version" | "extension" | "data" | "kind" | "unknown" | "malformed" | "graphs";

/**
 * The sections that describe one graph. A wrapper whose `graphs` member this reader cannot read
 * holds them all.
 */
const GRAPH_SECTIONS = new Set<string>(["data", "results", "notes", "view"]);

/** A graph id: `graph_` plus a ULID (spec 3.3). */
const GRAPH_ID = /^graph_[0-9A-HJKMNP-TV-Z]{26}$/;

/** The sections every graph of a file shares unless a later graph carries its own (spec 2.2 rule 4). */
const FILE_SECTIONS = ["style", "recipe", "settings"] as const;

/** One entry of a file's `graphs` list as read; a later graph's `sections` are present. */
export interface FileGraph {
    readonly id: string;
    readonly name: string;
    /** The entry as read, unknown members included. */
    readonly entry: JsonObject;
    readonly sections?: JsonObject;
}

/** The graphs of a file holding several: the first (top-level) one, the later ones, and the shared sections. */
export interface FileGraphs {
    readonly first: FileGraph;
    readonly later: readonly FileGraph[];
    /** The top-level `style`, `recipe` and `settings`, as read: a later graph without its own uses these. */
    readonly shared: JsonObject;
}

/**
 * The graphs of a file holding several (spec 2.2 rule 4): an ordered list of two or more
 * objects, each with a graph id and a string `name`, the ids distinct, the first naming the
 * top-level graph and holding no `sections`, each later one holding a `sections` object. An entry
 * is open: a member this reader does not know is kept.
 * @param graphs - The wrapper's `graphs` member.
 * @param top - The top-level `sections`.
 * @returns The graphs, or undefined when the member is not that.
 */
function fileGraphs(graphs: unknown, top: JsonObject): FileGraphs | undefined {
    if (!Array.isArray(graphs) || graphs.length < 2) {
        return undefined;
    }

    const ids = new Set<string>();
    const read: FileGraph[] = [];
    for (const [at, entry] of graphs.entries()) {
        const fits =
            isJsonObject(entry) &&
            typeof entry.id === "string" &&
            GRAPH_ID.test(entry.id) &&
            !ids.has(entry.id) &&
            typeof entry.name === "string" &&
            (at === 0 ? entry.sections === undefined : isJsonObject(entry.sections));
        if (!fits) {
            return undefined;
        }

        ids.add(entry.id as string);
        read.push({
            id: entry.id as string,
            name: entry.name as string,
            entry,
            ...(at === 0 ? {} : { sections: entry.sections as JsonObject }),
        });
    }

    const shared = Object.fromEntries(FILE_SECTIONS.filter((key) => key in top).map((key) => [key, top[key]]));
    return { first: read[0], later: read.slice(1), shared };
}

/**
 * A later graph as a file of one graph: the file's wrapper, its own sections, and the file's shared
 * sections it does not carry itself (spec 2.2 rule 4).
 * @param wrapper - The file's wrapper members other than `sections` and `graphs`.
 * @param graph - The later graph.
 * @param shared - The file's shared sections.
 * @returns The file.
 */
export function graphFile(wrapper: Readonly<JsonObject>, graph: FileGraph, shared: Readonly<JsonObject>): JsonObject {
    return { ...wrapper, sections: { ...shared, ...graph.sections } };
}

/** A section kept verbatim and written back on save. */
export interface HeldSection {
    readonly value: unknown;
    readonly reason: HeldReason;
}

/** A file read as version 2: its form, its wrapper, the sections to load and the ones held. */
export interface ParsedDocument {
    readonly form: "full" | "section";
    /** A full file's wrapper members other than `sections`, in file order; empty for a section file. */
    readonly wrapper: Readonly<JsonObject>;
    /** The sections a codec can load, by name. */
    readonly sections: ReadonlyMap<DocumentSection, ReadSection>;
    /** The sections no codec loads, by key, verbatim. */
    readonly held: ReadonlyMap<string, HeldSection>;
    readonly problems: readonly DocumentProblem[];
    /** A full file's graphs, when it holds several and its `graphs` member reads. */
    readonly graphs?: FileGraphs;
}

/**
 * Whether a value is a plain JSON object.
 * @param value - The value.
 * @returns True for `{...}`.
 */
export function isJsonObject(value: unknown): value is JsonObject {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A value as JSON text with object members sorted, for comparing two values in memory only; never
 * written to a file.
 * @param value - The value.
 * @returns The text.
 */
export function canonicalText(value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map((each: unknown) => canonicalText(each ?? null)).join(",")}]`;
    }

    if (isJsonObject(value)) {
        const names = Object.keys(value)
            .filter((name) => value[name] !== undefined)
            .sort((a, b) => (a < b ? -1 : Number(a > b))); // code-unit order is all a comparison needs
        const members = names.map((name) => {
            const member = JSON.stringify(name);
            return `${member}:${canonicalText(value[name])}`;
        });
        return `{${members.join(",")}}`;
    }

    return JSON.stringify(value) ?? "null";
}

/**
 * A value with every number plain JSON cannot carry written as its string (spec 11): `Infinity`,
 * `-Infinity` and `NaN`. Every other value is the same; a copy is made only where one changed.
 * @param value - The value about to be written.
 * @returns The value, safe for `JSON.stringify`.
 */
export function plainNumbers<T>(value: T): T {
    if (typeof value === "number") {
        return (Number.isFinite(value) ? value : String(value)) as T;
    }

    if (Array.isArray(value)) {
        const out = value.map((each: unknown) => plainNumbers(each));
        return (out.some((each, at) => each !== value[at]) ? out : value) as T;
    }

    if (isJsonObject(value)) {
        let changed = false;
        const out: JsonObject = {};
        for (const [member, each] of Object.entries(value)) {
            out[member] = plainNumbers(each);
            changed ||= out[member] !== each;
        }

        return (changed ? out : value) as T;
    }

    return value;
}

/**
 * A number a file wrote as text because plain JSON cannot carry it (spec 11), read where the
 * declared type is number: `"Infinity"`, `"-Infinity"` and `"NaN"` become numbers, anything else
 * is returned as it is.
 * @param value - The value as read.
 * @returns The number, or the value.
 */
export function numberOf(value: unknown): unknown {
    return value === "Infinity" || value === "-Infinity" || value === "NaN" ? Number(value) : value;
}

/**
 * The first object member name a JSON text repeats within one object (I-JSON, RFC 7493, spec 1),
 * which `JSON.parse` cannot see: it keeps the last.
 * @param text - Text `JSON.parse` already accepted.
 * @returns The repeated name, or undefined when every object's names are unique.
 */
export function duplicateMember(text: string): string | undefined {
    // One entry per open container: an object's names so far, or null for an array.
    const open: (Set<string> | null)[] = [];
    let key = false;
    let at = 0;
    while (at < text.length) {
        const char = text[at];
        if (char === '"') {
            let end = at + 1;
            while (end < text.length && text[end] !== '"') {
                end += text[end] === "\\" ? 2 : 1;
            }

            const names = open.at(-1);
            if (key && names !== null && names !== undefined) {
                const name = JSON.parse(text.slice(at, end + 1)) as string;
                if (names.has(name)) {
                    return name;
                }

                names.add(name);
            }

            key = false;
            at = end;
        } else if (char === "{") {
            open.push(new Set());
            key = true;
        } else if (char === "[") {
            open.push(null);
        } else if (char === "}" || char === "]") {
            open.pop();
        } else if (char === ",") {
            key = open.at(-1) !== null;
        }

        at++;
    }

    return undefined;
}

/**
 * Refuse a text that is not I-JSON (spec 1): a duplicate member name in any object.
 * @param text - Text `JSON.parse` already accepted.
 * @throws A `GraphtyError` with `E_BAD_DOCUMENT` naming the member.
 */
export function assertIJson(text: string): void {
    const member = duplicateMember(text);
    if (member !== undefined) {
        throw badDocument({ duplicate: member });
    }
}

/**
 * The `$schema` a writer writes for a kind at a version (spec 3.2).
 * @param kind - The kind, `graphty-document` or `graphty-<section>`.
 * @param version - Its version.
 * @returns The URL.
 */
export function schemaUrl(kind: string, version: number): string {
    return `https://graphty.app/schema/documents/${kind}/v${String(version)}.json`;
}

/**
 * The section a kind names, when it names one of the seven.
 * @param kind - The kind.
 * @returns The section, or undefined.
 */
function sectionOfKind(kind: unknown): DocumentSection | undefined {
    if (typeof kind !== "string" || !kind.startsWith("graphty-")) {
        return undefined;
    }

    const name = kind.slice("graphty-".length);
    return (DOCUMENT_SECTIONS as readonly string[]).includes(name) ? (name as DocumentSection) : undefined;
}

/**
 * Whether a parsed file is a version 2 document: a version 2 wrapper, or a section file of a
 * section kind at a version 2 section version or later. Anything else (a version 1 document, a
 * version 1 member, a data file) is read as before.
 * @param value - The parsed file.
 * @returns True for a version 2 full or section file.
 */
export function isVersion2(value: unknown): value is JsonObject {
    if (!isJsonObject(value) || !Number.isInteger(value.version)) {
        return false;
    }

    if (value.kind === WRAPPER_KIND) {
        return (value.version as number) >= WRAPPER_VERSION;
    }

    const section = sectionOfKind(value.kind);
    return section !== undefined && (value.version as number) >= FIRST_VERSION[section];
}

/**
 * A JSON pointer token (RFC 6901).
 * @param name - The member name.
 * @returns The escaped token.
 */
export function token(name: string): string {
    return name.replaceAll("~", "~0").replaceAll("/", "~1");
}

/** An extension name: a reverse-domain name, or the reserved `graphty` (common schema `extensions`). */
const EXTENSION_NAME = /^([a-z0-9]+(-[a-z0-9]+)*)(\.[a-z0-9]+(-[a-z0-9]+)*)+$|^graphty$/;

/**
 * Whether a value is a well-formed `extensions` member (spec 3, 10): an object keyed by
 * reverse-domain names. Its values are never read.
 * @param value - The member.
 * @returns True when well formed.
 */
export function isExtensions(value: unknown): boolean {
    return isJsonObject(value) && Object.keys(value).every((name) => EXTENSION_NAME.test(name));
}

/**
 * A closed object's `ignorable` member (spec 10, "Must-understand members"): the names of the
 * members a reader that does not know them may ignore.
 * @param value - The member.
 * @returns The names; empty when absent; undefined when malformed (not a list of distinct
 *     non-empty strings), which counts as an unknown must-understand member.
 */
export function ignorableOf(value: unknown): ReadonlySet<string> | undefined {
    if (value === undefined) {
        return new Set();
    }

    if (!Array.isArray(value) || !value.every((name) => typeof name === "string" && name !== "")) {
        return undefined;
    }

    const names = new Set<string>(value as string[]);
    return names.size === value.length ? names : undefined;
}

/**
 * The refusal of a malformed document.
 * @param details - What was wrong.
 * @returns The error.
 */
function badDocument(details: Readonly<Record<string, unknown>>): GraphtyError {
    return new GraphtyError({
        code: "E_BAD_DOCUMENT",
        message: "The graphty document is malformed.",
        source: "data",
        details,
    });
}

/** What reading one section gave: a section to load or a section to hold. */
type SectionOutcome = { readonly load: ReadSection } | { readonly hold: HeldSection };

/**
 * The extension names a section's `dependencies.extensions` lists (spec 3.6 rule 4).
 * @param header - The section's header.
 * @returns The names; every one is one this reader lacks, since it knows none.
 */
function requiredExtensions(header: SectionHeader): string[] {
    const listed = header.dependencies?.extensions;
    if (!Array.isArray(listed)) {
        return [];
    }

    return listed.map((entry) => (isJsonObject(entry) && typeof entry.name === "string" ? entry.name : String(entry)));
}

/**
 * Check one section against its key and sort it: load, hold, or refuse.
 * @param name - The section it must be.
 * @param value - What the file holds.
 * @param pointer - Where it is in the file.
 * @param codec - The codec for its section.
 * @param problems - Collects the reports.
 * @returns What to do with it.
 */
function readSection(
    name: DocumentSection,
    value: unknown,
    pointer: string,
    codec: SectionCodec,
    problems: DocumentProblem[],
): SectionOutcome {
    if (!isJsonObject(value) || !Number.isInteger(value.version) || (value.version as number) < 1) {
        // Refused, and kept as it is: the next save writes it back rather than dropping it.
        problems.push({ code: "E_BAD_DOCUMENT", params: { section: name } });
        return { hold: { value, reason: "malformed" } };
    }

    if (value.kind !== `graphty-${name}`) {
        // The key decides (spec 2.2 rule 1): a known key holding another kind is held, never refused.
        problems.push({
            code: "W_SECTION_KEPT",
            params: { section: name, version: value.version as number, reason: "kind" },
        });
        return { hold: { value, reason: "kind" } };
    }

    if ((value.version as number) < Math.min(...codec.reads)) {
        const upgraded = migrateSection(name, value, problems);
        if (upgraded !== undefined && codec.reads.includes(upgraded.version as number)) {
            return readSection(name, upgraded, pointer, codec, problems);
        }
    }

    const header = value as unknown as SectionHeader;
    const { version } = header;
    if (value.$schema !== undefined && value.$schema !== schemaUrl(header.kind, version)) {
        problems.push({
            code: "W_SCHEMA_MISMATCH",
            params: {
                section: name,
                schema: typeof value.$schema === "string" ? value.$schema : JSON.stringify(value.$schema),
            },
        });
    }

    if (version > Math.max(...codec.reads) || !codec.reads.includes(version)) {
        // Newer than this reader knows, or an older version its migration did not upgrade: held
        // as it is.
        problems.push({ code: "W_SECTION_KEPT", params: { section: name, version, reason: "version" } });
        return { hold: { value, reason: "version" } };
    }

    const extensions = requiredExtensions(header);
    if (extensions.length > 0) {
        for (const extension of extensions) {
            problems.push({ code: "W_EXTENSION_REQUIRED", params: { section: name, extension } });
        }

        problems.push({ code: "W_SECTION_KEPT", params: { section: name, version, reason: "extension" } });
        return { hold: { value, reason: "extension" } };
    }

    // A path at an older address (`graphty.notes.count`) is read at its current one. Not the data
    // section's: a column may carry any name.
    const body = bodyOf(name, value, pointer, codec, problems);
    return { load: { header, body: name === "data" ? body : upgradeStorePaths(body), pointer } };
}

/**
 * A section's body: every member that is not a header member, the ones its codec does not know
 * reported as `W_UNKNOWN_MEMBER` and kept.
 * @param name - The section.
 * @param value - The section as read.
 * @param pointer - Where it is in the file.
 * @param codec - Its codec.
 * @param problems - Collects the reports.
 * @returns The body, in file order.
 */
function bodyOf(
    name: DocumentSection,
    value: Readonly<JsonObject>,
    pointer: string,
    codec: SectionCodec,
    problems: DocumentProblem[],
): JsonObject {
    const known = new Set<string>([...HEADER_MEMBERS, ...codec.members]);
    const body: JsonObject = {};
    for (const [member, each] of Object.entries(value)) {
        if ((HEADER_MEMBERS as readonly string[]).includes(member)) {
            continue;
        }

        body[member] = each;
        if (!known.has(member)) {
            problems.push({
                code: "W_UNKNOWN_MEMBER",
                params: { section: name, pointer: `${pointer}/${token(member)}` },
            });
        }
    }

    return body;
}

/**
 * A section's `version` as read, or null when it has none.
 * @param section - The section.
 * @returns The version.
 */
const versionOf = (section: unknown): number | null =>
    isJsonObject(section) && typeof section.version === "number" ? section.version : null;

/**
 * What a reader reports for each later graph's section keys it does not know: skipped
 * (`W_UNKNOWN_KIND`) and written back as read (spec 2.2 rule 4). Its graph sections are built when
 * the graph is shown (`session.graphs.switch`).
 * @param later - The later graphs.
 * @returns One problem per unknown key, naming its graph.
 */
function unknownGraphSections(later: readonly FileGraph[]): DocumentProblem[] {
    return later.flatMap(({ id, sections = {} }) =>
        Object.keys(sections)
            .filter((key) => !GRAPH_SECTIONS.has(key) && !(FILE_SECTIONS as readonly string[]).includes(key))
            .map((key): DocumentProblem => ({ code: "W_UNKNOWN_KIND", params: { section: key, graph: id } })),
    );
}

/**
 * Read a parsed version 2 file into the sections to load and the ones held (spec 2, 8.5).
 * @param value - The parsed file, already within the size and depth limits.
 * @param codecs - The codecs, by section.
 * @returns The document.
 * @throws A `GraphtyError` with `E_UNSUPPORTED_VERSION` for a wrapper newer than version 2, and
 *     `E_BAD_DOCUMENT` for a wrapper whose `sections` is not an object.
 */
export function parseDocument(value: JsonObject, codecs: CodecRegistry): ParsedDocument {
    const problems: DocumentProblem[] = [];
    const sections = new Map<DocumentSection, ReadSection>();
    const held = new Map<string, HeldSection>();
    const sort = (key: string, each: unknown, pointer: string): void => {
        const name = (DOCUMENT_SECTIONS as readonly string[]).includes(key) ? (key as DocumentSection) : undefined;
        const codec = name === undefined ? undefined : codecs[name];
        if (name === undefined || codec === undefined) {
            problems.push({ code: "W_UNKNOWN_KIND", params: { section: key } });
            held.set(key, { value: each, reason: "unknown" });
            return;
        }

        const outcome = readSection(name, each, pointer, codec, problems);
        if ("hold" in outcome) {
            held.set(key, outcome.hold);
        } else if (codec.holds?.(outcome.load, problems) === true) {
            // Known, but it cannot be applied whole (a data section this reader cannot build):
            // held before anything is applied, so an open never half-replaces the project.
            problems.push({
                code: "W_SECTION_KEPT",
                params: { section: name, version: outcome.load.header.version, reason: "data" },
            });
            held.set(key, { value: each, reason: "data" });
        } else {
            sections.set(name, outcome.load);
        }
    };

    if (value.kind !== WRAPPER_KIND) {
        const name = sectionOfKind(value.kind) ?? String(value.kind);
        sort(name, value, "");
        return { form: "section", wrapper: {}, sections, held, problems };
    }

    if (value.version !== WRAPPER_VERSION) {
        throw new GraphtyError({
            code: "E_UNSUPPORTED_VERSION",
            message: `This graphty document is version ${String(value.version)}; this graphty-element reads version ${String(WRAPPER_VERSION)}.`,
            source: "data",
            details: { kind: WRAPPER_KIND, found: value.version as number, reads: [1, WRAPPER_VERSION] },
        });
    }

    const { sections: listed, ...wrapper } = value;
    if (!isJsonObject(listed)) {
        throw badDocument({ member: "sections" });
    }

    // The top-level sections are the first graph; `session.graphs` holds the later ones. A `graphs`
    // this reader cannot read holds the first graph too, and is written back as read.
    const graphs = "graphs" in wrapper ? fileGraphs(wrapper.graphs, listed) : null;
    const later = graphs === undefined ? undefined : (graphs?.later ?? []);
    problems.push(...unknownGraphSections(later ?? []));

    for (const [key, each] of Object.entries(listed)) {
        if (later === undefined && GRAPH_SECTIONS.has(key)) {
            const version = versionOf(each);
            problems.push({ code: "W_SECTION_KEPT", params: { section: key, version, reason: "graphs" } });
            held.set(key, { value: each, reason: "graphs" });
        } else {
            sort(key, each, `/sections/${token(key)}`);
        }
    }

    return { form: "full", wrapper, sections, held, problems, ...(graphs ? { graphs } : {}) };
}

// ---------------------------------------------------------------------------------------------
// What a session remembers between an open and the next save
// ---------------------------------------------------------------------------------------------

/** When a section first existed and last changed, and a digest of its content then. */
interface Stamp {
    /** Absent for a section read without one: a write back does not invent it. */
    readonly created?: string;
    readonly modified: string;
    readonly digest: string;
}

/** What one session remembers of the version 2 files it opened and saved. */
export interface DocumentState {
    /** The open data's id (spec 3.3); minted on first need. */
    dataId?: string;
    /** Whether the file the project was opened from had a results section: a re-save keeps it (spec 8.1 rule 5). */
    hadResults?: boolean;
    /** Sections no codec loaded, by key, written back on save (spec 8.5). */
    readonly held: Map<string, HeldSection>;
    /** Each loaded section's unknown top-level members, written back after its body. */
    readonly kept: Map<DocumentSection, JsonObject>;
    /** Each loaded section's `extensions`, written back. */
    readonly extensions: Map<DocumentSection, JsonObject>;
    /** Each section's `created` and `modified`. */
    readonly stamps: Map<DocumentSection, Stamp>;
    /**
     * The opened project's wrapper members this writer does not write itself, its `created`, and
     * its `extensions`, written back under the caller's.
     */
    wrapper: { readonly created?: string; readonly kept: JsonObject; readonly extensions?: JsonObject };
    /**
     * Each section an open loaded: what its codec wrote right after the open (canonical JSON),
     * and the section as read. A save whose codec writes the same again writes the section as
     * read, so what this release cannot represent is not lost (`document.ts`).
     */
    readonly opened: Map<
        DocumentSection,
        { readonly baseline: string; readonly read: SectionWrite; readonly bindsTo?: BindsTo }
    >;
}

/**
 * Forgotten at every project boundary (`memory.ts`), so one project's state never reaches the next,
 * but for the data id a replacing load keeps (spec 3.3).
 */
const STATES = projectMemory<DocumentState>((state, reason) =>
    reason === "import" && state.dataId !== undefined ? { ...emptyState(), dataId: state.dataId } : undefined,
);

/**
 * A document state that holds nothing.
 * @returns The state.
 */
function emptyState(): DocumentState {
    return {
        held: new Map(),
        kept: new Map(),
        extensions: new Map(),
        stamps: new Map(),
        wrapper: { kept: {} },
        opened: new Map(),
    };
}

/**
 * A session's version 2 document state.
 * @param session - The session.
 * @returns Its state, created empty on first use.
 */
export function documentStateOf(session: GraphSession): DocumentState {
    watchBoundaries(session);
    let state = STATES.get(session);
    if (state === undefined) {
        state = emptyState();
        STATES.set(session, state);
    }

    return state;
}

/**
 * The hex SHA-256 of a text.
 * @param text - The text.
 * @returns The digest.
 */
async function digestOf(text: string): Promise<string> {
    const bytes = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Members that change on every save, or that the framing derives, and say nothing about content.
 */
const UNSTAMPED = new Set(["$schema", "kind", "version", "created", "modified", "generator"]);

/**
 * The digest of a section's content: every member but the ones a save always rewrites.
 * @param section - The section.
 * @returns The digest.
 */
function contentDigest(section: Readonly<JsonObject>): Promise<string> {
    // Canonical, so a member order a file chose does not count as a change.
    return digestOf(
        canonicalText(Object.fromEntries(Object.entries(section).filter(([member]) => !UNSTAMPED.has(member)))),
    );
}

/** Members wrapper code writes itself; any other wrapper member read is written back. */
const WRAPPER_OWN = new Set([
    "$schema",
    "kind",
    "version",
    "id",
    "name",
    "created",
    "modified",
    "generator",
    "sections",
    "extensions",
]);

/**
 * Remember what an open read, so the next save writes it back: each loaded section's unknown
 * members, extensions and times and, when the open replaced the project, the held and unknown
 * sections and the wrapper's own members. An additive open (a kit, a section file) reports what it
 * held and records none of it: a held section is never the project's own section of its kind.
 * @param state - The session's document state, fresh when the open replaced the project.
 * @param parsed - What was read.
 * @param loaded - The sections that loaded.
 * @param held - The sections the open holds as the project's, when it replaced the project.
 */
export async function rememberOpened(
    state: DocumentState,
    parsed: ParsedDocument,
    loaded: ReadonlySet<DocumentSection>,
    held?: ReadonlyMap<string, HeldSection>,
): Promise<void> {
    if (held !== undefined) {
        state.hadResults = parsed.sections.has("results") || parsed.held.has("results");
        state.held.clear();
        for (const [key, each] of held) {
            state.held.set(key, each);
        }

        if (parsed.form === "full") {
            const kept = Object.fromEntries(
                Object.entries(parsed.wrapper).filter(([member]) => !WRAPPER_OWN.has(member)),
            );
            const { created, extensions } = parsed.wrapper;
            state.wrapper = {
                ...(typeof created === "string" ? { created } : {}),
                kept,
                ...(isJsonObject(extensions) ? { extensions } : {}),
            };
        }
    }

    for (const name of loaded) {
        const section = parsed.sections.get(name);
        if (section === undefined) {
            continue;
        }

        state.held.delete(name);
        const { header } = section;
        state.extensions.set(name, header.extensions ?? {});
        const stampNow = new Date().toISOString();
        // The header is the section as read, body included: a save that writes it back unchanged
        // keeps its `modified`.
        state.stamps.set(name, {
            ...(header.created === undefined ? {} : { created: header.created }),
            modified: header.modified ?? stampNow,
            digest: await contentDigest(header as unknown as JsonObject),
        });
    }
}

/**
 * Remember which body members of a loaded section its codec did not know, to write them back.
 * @param state - The session's document state.
 * @param name - The section.
 * @param section - The section as read.
 * @param codec - Its codec.
 */
export function rememberUnknownMembers(
    state: DocumentState,
    name: DocumentSection,
    section: ReadSection,
    codec: SectionCodec,
): void {
    const known = new Set(codec.members);
    state.kept.set(name, Object.fromEntries(Object.entries(section.body).filter(([member]) => !known.has(member))));
}

/**
 * A section as a writer writes it: the header in spec order, then the codec's body, then the
 * members an earlier file held that this version does not know.
 * @param name - The section.
 * @param codec - Its codec.
 * @param written - What the codec wrote.
 * @param framed - The header members the framing owns.
 * @param framed.generator - The writing software.
 * @param framed.id - The section's id when the framing owns it (the data section's).
 * @param framed.bindsTo - The `bindsTo` of a bound section.
 * @param state - The session's document state, whose times it updates.
 * @param now - The time of this save.
 * @returns The section.
 */
export async function assembleSection(
    name: DocumentSection,
    codec: SectionCodec,
    written: SectionWrite,
    framed: { readonly generator: JsonObject; readonly id?: string; readonly bindsTo?: JsonObject },
    state: DocumentState,
    now: string,
): Promise<JsonObject> {
    const kind = `graphty-${name}`;
    const header: JsonObject = {
        ...written.header,
        ...(framed.id === undefined ? {} : { id: framed.id }),
        ...(framed.bindsTo === undefined ? {} : { bindsTo: framed.bindsTo }),
    };
    const extensions = state.extensions.get(name);
    if (extensions !== undefined && Object.keys(extensions).length > 0) {
        header.extensions = extensions;
    }

    const kept = state.kept.get(name) ?? {};
    const content: JsonObject = {};
    for (const member of HEADER_MEMBERS) {
        if (header[member] !== undefined) {
            content[member] = header[member];
        }
    }

    Object.assign(content, written.body);
    for (const [member, value] of Object.entries(kept)) {
        if (!(member in written.body)) {
            content[member] = value;
        }
    }

    const digest = await contentDigest(content);
    const was = state.stamps.get(name);
    const created = was === undefined ? now : was.created;
    const stamp: Stamp = {
        ...(created === undefined ? {} : { created }),
        modified: was?.digest === digest ? was.modified : now,
        digest,
    };
    state.stamps.set(name, stamp);

    return framedSection(content, {
        $schema: schemaUrl(kind, codec.version),
        kind,
        version: codec.version,
        created: stamp.created,
        modified: stamp.modified,
        generator: framed.generator,
    });
}

/**
 * A section in spec order: the header members, the framing's own in place, then the body.
 * @param content - The codec's header members and body, and the members kept from the open.
 * @param own - The header members the framing writes.
 * @returns The section.
 */
function framedSection(content: Readonly<JsonObject>, own: Readonly<JsonObject>): JsonObject {
    const section: JsonObject = {};
    for (const member of HEADER_MEMBERS) {
        const value = member in own ? own[member] : content[member];
        if (value !== undefined) {
            section[member] = value;
        }
    }

    for (const [member, value] of Object.entries(content)) {
        if (!(member in section)) {
            section[member] = value;
        }
    }

    return section;
}

/**
 * The wrapper's `extensions` member, absent when empty.
 * @param extensions - The opened file's extensions under the caller's.
 * @returns The member, or nothing.
 */
function extensionsOf(extensions: Readonly<JsonObject>): JsonObject {
    return Object.keys(extensions).length === 0 ? {} : { extensions };
}

/**
 * The full file around its sections (spec 2.2).
 * @param state - The session's document state, for the wrapper members an earlier file held.
 * @param members - The wrapper members this writer writes.
 * @param members.id - The project's id.
 * @param members.name - The project's name, or null.
 * @param members.generator - The writing software.
 * @param members.extensions - The caller's extensions.
 * @param sections - The sections, by key, in file order.
 * @param now - The time of this save.
 * @returns The wrapper.
 */
export function assembleWrapper(
    state: DocumentState,
    members: {
        readonly id: string;
        readonly name: string | null;
        readonly generator: JsonObject;
        readonly extensions: Readonly<JsonObject>;
    },
    sections: JsonObject,
    now: string,
): JsonObject {
    const created = state.wrapper.created ?? now;
    state.wrapper = { ...state.wrapper, created };
    return {
        $schema: schemaUrl(WRAPPER_KIND, WRAPPER_VERSION),
        kind: WRAPPER_KIND,
        version: WRAPPER_VERSION,
        id: members.id,
        ...(members.name === null ? {} : { name: members.name }),
        created,
        modified: now,
        generator: members.generator,
        ...state.wrapper.kept,
        sections,
        ...extensionsOf({ ...state.wrapper.extensions, ...members.extensions }),
    };
}
