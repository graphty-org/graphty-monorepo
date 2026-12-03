/**
 * The Data page's one conversation with graphty-element: `session.data.prepare()` reads the
 * source once into a draft, `draft.report(choices)` says what a load with the reader's choices
 * would do, and `draft.rows()` pages the rows shown in the grid. Every count on the page comes
 * from these three calls.
 */

import type {
    DataSourceInput,
    DraftRow,
    GraphSession,
    LoadChoices,
    LoadDraft,
    LoadedChoices,
    LoadReport,
    ProgressChange,
    RecordPage,
    SourceKey,
} from "@graphty/graphty-element/session";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { fileStylesOn } from "../features";
import { useWorkspace } from "../state/WorkspaceContext";
import { carriedChoices, initialChoices as freshChoices, loadChoices, type PageChoices } from "./choices";
import type { DataPageRequest } from "./request";

/** What the reader handed over. */
export type PageSource =
    | { readonly kind: "files"; readonly files: readonly File[] }
    | { readonly kind: "url"; readonly url: string }
    | { readonly kind: "text"; readonly text: string };

/** File settings the reader set; absent means the element detects it. */
interface ReadSettings {
    /** A format id from the element's catalog. */
    readonly type?: string;
    /** A CSV separator. */
    readonly delimiter?: string;
    /** How many bad rows the source reads past before it stops. */
    readonly errorLimit?: number;
}

/** No file settings: the element detects them all. */
const NO_SETTINGS: ReadSettings = {};

/** How many rows the sample grid shows. */
const SAMPLE_ROWS = 50;

/**
 * What the reader calls a source: its file names, its address, or "Pasted text".
 * @param source - the source.
 * @returns the name.
 */
export function sourceName(source: PageSource): string {
    switch (source.kind) {
        case "files":
            return source.files.map((file) => file.name).join(" and ");
        case "url":
            return source.url;
        default:
            return "Pasted text";
    }
}

/**
 * The `DataSourceInput` for a source: one file, a node file and an edge file, a URL, or text.
 * @param source - the source.
 * @param settings - the reader's file settings.
 * @returns what `prepare` takes.
 */
export function sourceInput(source: PageSource, settings: ReadSettings): DataSourceInput {
    const extra = {
        ...(settings.delimiter === undefined ? {} : { delimiter: settings.delimiter }),
        ...(settings.errorLimit === undefined ? {} : { errorLimit: settings.errorLimit }),
    };
    const type = settings.type === undefined ? {} : { type: settings.type };
    switch (source.kind) {
        case "files": {
            const [first] = source.files;
            const second = source.files.at(1);
            // The element tells a pair's nodes file from its edges file by their columns; pick order
            // decides only when the columns do not say.
            const config = second === undefined ? { file: first } : { nodeFile: first, edgeFile: second };
            return { ...type, config: { ...config, ...extra }, name: second === undefined ? first.name : undefined };
        }
        case "url":
            return { ...type, config: { url: source.url, ...extra } };
        default:
            return { ...type, config: { data: source.text, ...extra }, name: "Pasted text" };
    }
}

/** Which rows the grid shows. */
export type RowFilter = "all" | "unmatched" | "rejected";

/**
 * What the reader made on the open Data page, kept in the workspace store (`dataPageWork`) so a
 * reload puts it back; each part absent is the page's default.
 */
export interface DataPageWork {
    /** The door the page was opened from. */
    readonly intent?: DataPageRequest["intent"];
    /** With `intent: "replace"`, the load the page's Load replaces. */
    readonly replaces?: SourceKey;
    /** The choices the load being replaced was read with. */
    readonly carried?: LoadedChoices;
    readonly settings?: ReadSettings;
    readonly choices?: PageChoices;
    readonly tableId?: string;
    readonly filter?: RowFilter;
    /** The From a URL pop-out is open. */
    readonly urlEntry?: boolean;
    /** File settings' Error limit as typed and not yet used. */
    readonly errorLimitTyped?: string | number;
}

/** The page's kept work and what changes it, as `useKeptEntry` hands them over. */
export type KeptWork = readonly [
    DataPageWork | undefined,
    (change: (was: DataPageWork | undefined) => DataPageWork | undefined) => void,
];

/**
 * The page's source from the source graphty-element's autosave kept for the last draft read.
 * @param input - what `prepare` was given.
 * @returns the source, or null when it is none the page reads.
 */
export function pageSourceOf(input: DataSourceInput): PageSource | null {
    const { file, nodeFile, edgeFile, url, data } = input.config;
    if (file instanceof File) {
        return { kind: "files", files: [file] };
    }
    if (nodeFile instanceof File && edgeFile instanceof File) {
        return { kind: "files", files: [nodeFile, edgeFile] };
    }
    if (typeof url === "string") {
        return { kind: "url", url };
    }
    if (data instanceof Uint8Array) {
        // A file graphty-element's autosave kept as its bytes.
        return { kind: "files", files: [new File([data.slice()], input.name ?? "data")] };
    }
    return typeof data === "string" ? { kind: "text", text: data } : null;
}

/** What the page reads. */
export interface LoadDraftState {
    readonly source: PageSource | null;
    readonly settings: ReadSettings;
    /** Reading the source. */
    readonly reading: boolean;
    /** How far the read has come, from 0 to 1, or null while the size is not known. */
    readonly readProgress: number | null;
    readonly draft: LoadDraft | null;
    /** What `prepare` refused with. */
    readonly readError: unknown;
    readonly choices: PageChoices;
    readonly report: LoadReport | null;
    /** What `report` refused with for these choices. */
    readonly reportError: unknown;
    /** The grid's table, by draft table id. */
    readonly tableId: string | null;
    readonly filter: RowFilter;
    readonly rows: RecordPage<DraftRow> | null;
    readonly loading: boolean;
    /** What the last `load` refused with, until the reader changes a choice or the source. */
    readonly loadError: unknown;
    setSource: (source: PageSource | null) => void;
    setSettings: (settings: ReadSettings) => void;
    setChoices: (choices: PageChoices) => void;
    setTableId: (id: string) => void;
    setFilter: (filter: RowFilter) => void;
    /**
     * Reads again the source a reload left, keeping the reader's kept settings, roles, table and
     * rows shown rather than starting them over.
     * @param source - the source graphty-element's autosave kept.
     */
    restore: (source: PageSource) => void;
    /**
     * Loads the draft with the reader's choices.
     * @param history - "start" when the load makes a new graph, which starts its history.
     * @returns true once the rows are in the graph; false when the element refused the load,
     *     which `loadError` then holds.
     */
    load: (history?: LoadChoices["history"]) => Promise<boolean>;
}

/**
 * Holds one draft for the page and keeps its report and sample rows current.
 * @param session - the element's session, or null before it has come up.
 * @param mode - "replace" for a new graph, "merge" to add to the open project.
 * @param initial - the source a door handed over, if any.
 * @param carried - the choices the load being replaced was read with (`LoadedSource.choices`),
 *     laid onto the draft while the page reads the source the door handed over with no file settings.
 * @param replacing - the load a Load replaces (`data.replaceSource`), when the page replaces one.
 * @param kept - the reader's kept work on the page (its settings, roles, table and rows shown).
 * @param restoring - whether the page opened on kept work a reload left, whose source
 *     {@link LoadDraftState.restore} hands over once graphty-element has it back.
 * @returns the page's state and setters.
 */
export function useLoadDraft(
    session: GraphSession | null,
    mode: "replace" | "merge",
    initial: PageSource | null,
    carried: LoadedChoices | undefined,
    replacing: SourceKey | undefined,
    kept: KeptWork,
    restoring: boolean,
): LoadDraftState {
    // on reload: fresh: read: graphty-element's autosave keeps the file, which the page reads again (restore)
    const [source, setSource] = useState<PageSource | null>(initial);
    // on reload: fresh: read: read again from graphty-element (prepare) once the source is back
    const [draft, setDraft] = useState<LoadDraft | null>(null);
    // on reload: fresh: in flight: a read under way
    const [reading, setReading] = useState(false);
    // on reload: fresh: in flight: how far a read under way has come
    const [readProgress, setReadProgress] = useState<number | null>(null);
    // on reload: fresh: read: what graphty-element's prepare refuses with, read again with the source
    const [readError, setReadError] = useState<unknown>(null);
    // on reload: fresh: read: graphty-element's report, read again for the kept choices
    const [report, setReport] = useState<LoadReport | null>(null);
    // on reload: fresh: read: what graphty-element's report refuses with, read again
    const [reportError, setReportError] = useState<unknown>(null);
    // on reload: fresh: read: the grid's rows, read again from graphty-element's draft
    const [rows, setRows] = useState<RecordPage<DraftRow> | null>(null);
    // on reload: fresh: in flight: a load under way, which a reload ends
    const [loading, setLoading] = useState(false);
    // on reload: fresh: notice: a refused load, said until the reader changes something
    const [loadError, setLoadError] = useState<unknown>(null);
    /** The draft a load was started on: leaving the page must not dispose it mid-load. */
    const loadingDraft = useRef<LoadDraft | null>(null);
    /** Whether loads carry a file's styles: a boolean, so the hooks below re-run only when it flips. */
    const fileStyles = fileStylesOn(session);
    // The reader's settings, roles, table and rows shown live in the workspace store, so a reload
    // puts them back; until a reload's source is read again they are not started over.
    const [work, change] = kept;
    const restored = useRef(restoring);
    const fresh = useMemo(() => freshChoices(fileStyles), [fileStyles]);
    const settings = work?.settings ?? NO_SETTINGS;
    const choices = work?.choices ?? fresh;
    const tableId = work?.tableId ?? null;
    const filter = work?.filter ?? "all";
    const setSettings = useCallback(
        (next: ReadSettings) => {
            change((was) => ({ ...was, settings: next }));
        },
        [change],
    );
    const setChoices = useCallback(
        (next: PageChoices) => {
            change((was) => ({ ...was, choices: next }));
        },
        [change],
    );
    const setTableId = useCallback(
        (next: string) => {
            change((was) => ({ ...was, tableId: next }));
        },
        [change],
    );
    const setFilter = useCallback(
        (next: RowFilter) => {
            change((was) => ({ ...was, filter: next }));
        },
        [change],
    );

    // A new source or new file settings say "reading" in the same render that takes away the
    // control that chose them, so the footer hands focus to Load in that commit: a frame later the
    // workspace's focus guard would find focus lost and send it back to "+" (#9005).
    const chooseSource = useCallback(
        (next: PageSource | null) => {
            restored.current = false;
            setSource(next);
            change((was) => ({ ...was, settings: undefined }));
            setReading(session !== null && next !== null);
        },
        [session, change],
    );
    const restore = useCallback(
        (next: PageSource) => {
            setSource(next);
            setReading(session !== null);
        },
        [session],
    );
    const chooseSettings = useCallback(
        (next: ReadSettings) => {
            restored.current = false;
            setSettings(next);
            setReading(session !== null && source !== null);
        },
        [session, source, setSettings],
    );

    // Whether the page is going away: with the workspace still on the Data page (a reload, which
    // ends the whole workspace), the draft stays with graphty-element, whose autosave keeps it.
    const { store } = useWorkspace();
    const ending = useRef(false);
    useEffect(() => {
        ending.current = false;
        return () => {
            ending.current = true;
        };
    }, []);

    // Read the source once per source and file settings; the element drops the draft before.
    useEffect(() => {
        setDraft(null);
        setReport(null);
        setReportError(null);
        setReadError(null);
        setRows(null);
        // The choices a door handed over hold for its own source, once its draft is read; any
        // other starts from the reader's preferences (whether a file's styles are imported).
        const carry = source === initial && Object.keys(settings).length === 0 ? carried : undefined;
        // A read a reload asked for keeps the reader's roles, table and rows shown.
        const keep = restored.current;
        if (!keep) {
            change((was) => ({ ...was, choices: undefined, filter: undefined }));
        }
        setLoadError(null);
        if (session === null || source === null) {
            setReading(false);
            return undefined;
        }
        const abort = new AbortController();
        let held: LoadDraft | null = null;
        setReading(true);
        setReadProgress(null);
        const onProgress = (change: ProgressChange): void => {
            if (!abort.signal.aborted) {
                setReadProgress(change.fraction);
            }
        };
        session.data.prepare(sourceInput(source, settings), { signal: abort.signal, onProgress }).then(
            (next) => {
                if (abort.signal.aborted) {
                    next.dispose();
                    return;
                }
                held = next;
                restored.current = false;
                change((was) => ({
                    ...was,
                    ...(carry === undefined ? {} : { choices: carriedChoices(next, carry, fileStylesOn(session)) }),
                    tableId:
                        keep && next.tables.some((table) => table.id === was?.tableId)
                            ? was?.tableId
                            : next.tables[0]?.id,
                }));
                setDraft(next);
                setReading(false);
            },
            (error: unknown) => {
                if (!abort.signal.aborted) {
                    setReadError(error);
                    setReading(false);
                }
            },
        );
        return () => {
            abort.abort();
            const kept = ending.current && store.get().page === "data-page";
            if (held !== null && held !== loadingDraft.current && !kept) {
                held.dispose();
            }
        };
    }, [session, source, settings, initial, carried, change, store]);

    // What a load with these choices would do: recomputed on the held rows, no I/O.
    useEffect(() => {
        if (draft === null) {
            return undefined;
        }
        let stale = false;
        setLoadError(null);
        draft.report(loadChoices(draft, choices, mode, fileStyles)).then(
            (next) => {
                if (!stale) {
                    setReport(next);
                    setReportError(null);
                }
            },
            (error: unknown) => {
                if (!stale) {
                    setReport(null);
                    setReportError(error);
                }
            },
        );
        return () => {
            stale = true;
        };
    }, [session, draft, choices, mode, fileStyles]);

    // The grid's rows. The unmatched and rejected filters are read under the same choices the
    // report counted with: without them the element reads a load that replaces the graph, so an
    // edge table added to a graph would list none of the rows the report calls unmatched.
    useEffect(() => {
        if (draft === null || tableId === null) {
            return undefined;
        }
        let stale = false;
        const only = filter === "all" ? {} : { only: filter, choices: loadChoices(draft, choices, mode, fileStyles) };
        // The match report's Unmatched rows shows all of them, not a sample (round 8).
        const limit = filter === "all" ? SAMPLE_ROWS : Infinity;
        draft.rows(tableId, { limit, ...only }).then(
            (page) => {
                if (!stale) {
                    setRows(page);
                }
            },
            () => {
                // A disposed draft (loaded or replaced) has no rows to show; the next draft reads its own.
            },
        );
        return () => {
            stale = true;
        };
    }, [session, draft, tableId, filter, choices, mode, fileStyles]);

    const load = useCallback(
        async (history?: LoadChoices["history"]): Promise<boolean> => {
            if (draft === null) {
                return false;
            }
            setLoading(true);
            loadingDraft.current = draft;
            try {
                const chosen = loadChoices(draft, choices, mode, fileStyles);
                if (replacing !== undefined && session !== null && source !== null) {
                    // The page's source in place of one load, by key: every other load stays.
                    await session.data.replaceSource(replacing, sourceInput(source, settings), chosen);
                } else {
                    await draft.load({ ...chosen, ...(history === undefined ? {} : { history }) });
                }
                return true;
            } catch (error: unknown) {
                setLoadError(error);
                return false;
            } finally {
                // A refused load leaves the draft on the page, which disposes it as usual.
                loadingDraft.current = null;
                setLoading(false);
            }
        },
        [draft, choices, mode, fileStyles, replacing, session, source, settings],
    );

    return {
        source,
        settings,
        reading,
        readProgress,
        draft,
        readError,
        choices,
        report,
        reportError,
        tableId,
        filter,
        rows,
        loading,
        loadError,
        setSource: chooseSource,
        setSettings: chooseSettings,
        setChoices,
        setTableId,
        setFilter,
        restore,
        load,
    };
}
