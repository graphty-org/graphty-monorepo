/**
 * How data opens: a sample, or a file the reader chose or dropped, into the project or as a new
 * one. Either way the data goes through graphty-element's ordinary import, so the import report and
 * Undo work as for any file, and nothing is run on it.
 */

import { pickFiles as pickFromBrowser, useFileDrop } from "@graphty/compact-mantine";
import {
    DATASET_DESCRIPTORS,
    type DatasetMeta,
    DEFAULT_DATASET_BASE_URL,
    GENERATOR_DESCRIPTORS,
    type GeneratorDescriptor,
    type GeneratorParams,
} from "@graphty/graphty-element/catalog";
import type {
    DataSourceInput,
    GraphSession,
    HistoryStepId,
    LoadChoices,
    LoadDraft,
} from "@graphty/graphty-element/session";
import { useCallback, useRef } from "react";

import type { StartSample } from "../../data/sampleManifest";
import { APP_CALLER_KEY } from "../../lib/analytics";
import { siteConfig } from "../../siteConfig";
import type { CommandContext } from "../commands/registry";
import { refusalFor } from "../data-page/words";
import { fileStylesOn, sourceStepsOn } from "../features";
import { focusOpenedGraphLater } from "../frame/focus";
import { openProjectFile } from "../project/actions";
import { notReadWords } from "../project/words";
import { replaceWith } from "../replace/commands";
import { addDefaultStyle, readDefaultStyle } from "../settings/defaultStyle";
import { FILE_STYLE_OPTIONS, fileStylesChoice } from "../settings/preferences";
import { askIfDraftOpen } from "../source-steps/preview";
import { newProjectId, type Opener, startOpening, useStoreValue, type WorkspaceStore } from "../state/store";
import { labelRow, writeLine } from "../style/row";
import { noticeFileStyles } from "../styles/noticeFileStyles";
import { panelsInView } from "../time/timeActions";

/**
 * How a sample opens a new project: as one undo step, as an imported file is, so Undo takes the
 * opening back (owner, issue #796), and drawn where its data placed every node (graphty-element's
 * `layout: "placed"`), else with the layout the file asks for (a DOT file's Graphviz program), else on the
 * layout the project starts with.
 */
export const OPENING = { layout: "placed" } as const;

/**
 * How a file opened from the start screen is read: where its history starts, so Undo never
 * unloads it, and drawn as a sample is.
 */
const FILE_OPENING = { ...OPENING, history: "start" } as const;

/**
 * How a new project's first source is read.
 * @param origin - "sample" for one of the app's own samples.
 * @returns a sample's opening or a file's.
 */
function openingOf(origin?: "sample"): typeof OPENING | typeof FILE_OPENING {
    return origin === "sample" ? OPENING : FILE_OPENING;
}

/**
 * Opens a new project and hands its load to the workspace, which runs it once the project's
 * element has come up. A sample's load is one undo step that takes the opening back, the project's
 * name with it; a file's load starts the history (`history: "start"`), so Undo never unloads it.
 * Either way the opening is where the project starts, not an unsaved change. The store's `opened`
 * settles once the load is read and focus handed on.
 * @param workspace - the workspace store.
 * @param name - the project's name.
 * @param load - what to load into the new element.
 * @param file - whether the load is a file's, which starts the history; a sample's by default.
 */
export function openProject(
    workspace: WorkspaceStore,
    name: string,
    load: (session: GraphSession) => Promise<void>,
    file = false,
): void {
    // The name is the project's in graphty-element too, so its autosave entry carries it. A step
    // marked as the app's own, so it is not counted as the reader's.
    const naming = (session: GraphSession, after?: HistoryStepId): Promise<void> =>
        session.transaction("Name the project", (tx) => tx.config.set({ name }), {
            callerKey: APP_CALLER_KEY,
            ...(after === undefined ? {} : { after }),
        });
    workspace.set((state) => ({
        project: { name, id: newProjectId(state) },
        page: "panels",
        place: "graph",
        inspected: null,
        dialog: null,
        // A failure of an earlier try says nothing about this one.
        notice: null,
        ...startOpening({
            name,
            load: async (session) => {
                if (file) {
                    // Named before the load, which starts the history, so Undo never takes the name back.
                    await naming(session);
                    await load(session);
                    return;
                }
                // The app's own setup (its starting settings) is never a step Undo takes back, and the
                // load after it is where the project starts.
                session.history.clear({ pending: "keep" });
                await load(session);
                // Named in the load's own step, so that step stays where the project starts (graphty-element's
                // first import) and one Undo takes the whole opening back (issue #796).
                await naming(session, session.history.steps.at(session.history.position - 1)?.id);
            },
        }),
        ends: null,
        stagedEnds: null,
        draftOpen: null,
        pickedSource: null,
        dataTab: "loaded",
    }));
}

/**
 * Opens a new project and, once its load is in, the Style panel on the row that paints the whole
 * graph. Where a network sample lands. Inside the load because opening clears what is inspected
 * and the row exists only once the project's element is up.
 * @param workspace - the workspace store.
 * @param name - the project's name.
 * @param load - what to load into the new element.
 */
function openWithStylePanel(
    workspace: WorkspaceStore,
    name: string,
    load: (session: GraphSession) => Promise<void>,
): void {
    openProject(workspace, name, async (session) => {
        await load(session);
        workspace.set({ inspected: { ...labelRow(session, null).inspected, tab: "style" } });
    });
}

/**
 * Reads one of a network source's examples with no project open, and only then opens the app on
 * it with the Style panel up. A refused read leaves the reader on the start page with a notice.
 * @param workspace - the workspace store.
 * @param name - the project's name.
 * @param source - the source id.
 * @param example - the example's id within that source.
 * @param signal - stops the read; a stopped read opens nothing and says nothing.
 * @param callerKey - the load's `callerKey`: `"reopen"` for a reload.
 * @returns settles once the read has opened the app or failed.
 */
export async function openNetworkSample(
    workspace: WorkspaceStore,
    name: string,
    source: string,
    example: string,
    signal: AbortSignal,
    callerKey?: string,
): Promise<void> {
    workspace.set({ notice: null });
    // Loaded on first use rather than with the start page, which does not need a session to show.
    // Through a module of the app's own: the start page imports graphty-element's session entry
    // statically, and a dynamic import of a module already in the first load brings all of it.
    const { createGraphSession } = await import("./scratchSession");
    const scratch = createGraphSession({ features: [...siteConfig().features] });
    try {
        const read = await scratch.data.readExample(source, example, { signal });
        openWithStylePanel(workspace, name, async (session) => {
            await session.data.import(read, {
                ...OPENING,
                origin: "sample",
                ...(callerKey === undefined ? {} : { callerKey }),
            });
        });
        remember(workspace, { kind: "network", name, source, example });
    } catch (error) {
        if (!signal.aborted) {
            workspace.set({ notice: { message: notReadWords(name, error, "opened"), error: true } });
        }
    } finally {
        scratch.dispose();
    }
}

/**
 * This machine's copy, on the dev server and in the tests (vite.sample-data.ts) and in a built
 * Storybook (its staticDirs), which never read the network.
 */
const LOCAL_DATASETS =
    import.meta.env.DEV || import.meta.env.VITE_LOCAL_SAMPLE_DATA === "true"
        ? new URL(`${import.meta.env.BASE_URL}data/graph-samples/v1/`, globalThis.location.href).href
        : undefined;
/** The copy datasets are read from; none reads the site's own. */
let localDatasets = LOCAL_DATASETS;

/**
 * Reads the site's own datasets, as a deployed site does, even where this machine has a copy; or
 * this machine's copy again. For tests of how the site's configuration moves the datasets.
 * @param prefer - whether to read this machine's copy.
 */
export function preferLocalDatasets(prefer: boolean): void {
    localDatasets = prefer ? LOCAL_DATASETS : undefined;
}

/**
 * Where the datasets are read from: this machine's copy where there is one, else the site's own
 * (its site.json's `datasets`), else graph-samples' default. graphty-element has no default of
 * its own, so every load names one.
 * @returns the options naming it.
 */
export function datasetBase(): { readonly baseUrl: string } {
    return { baseUrl: localDatasets ?? siteConfig().datasets ?? DEFAULT_DATASET_BASE_URL };
}

/**
 * The address of the picture graph-samples publishes of a dataset or a generator, beside the
 * datasets' files.
 * @param entry - the dataset's metadata or the generator's descriptor, from graph-samples' catalog.
 * @param entry.thumbnail - the picture's file name, when it has one.
 * @returns the address, or undefined when it has no picture.
 */
export function pictureOf(entry: Pick<DatasetMeta | GeneratorDescriptor, "thumbnail">): string | undefined {
    return entry.thumbnail === undefined ? undefined : new URL(entry.thumbnail, datasetBase().baseUrl).href;
}

/** The graph-samples dataset each of the app's own four sample files is a copy of, by sample id. */
export const OWN_COPIES: Readonly<Record<string, string>> = {
    "les-miserables": "les-miserables",
    karate: "karate",
    "college-football": "football",
    florentine: "florentine-families",
};

/**
 * The graph-samples dataset one of the app's own samples is a copy of.
 * @param sample - the app's sample.
 * @returns the dataset's metadata, or undefined when it is not a copy of one.
 */
export function copyOf(sample: Pick<StartSample, "id">): DatasetMeta | undefined {
    return DATASET_DESCRIPTORS.find((dataset) => dataset.name === OWN_COPIES[sample.id]);
}

/**
 * The address of the picture of one of the app's own samples: graph-samples' picture of the dataset
 * it is a copy of, else the app's own picture of it. The start page's tile and the Samples dialog
 * both show this one.
 * @param sample - the app's sample.
 * @returns the address, or undefined when it has no picture.
 */
export function samplePicture(sample: Pick<StartSample, "id" | "picture">): string | undefined {
    const copy = copyOf(sample);
    return copy === undefined ? sample.picture : pictureOf(copy);
}

/**
 * Opens one of graph-samples' datasets as a new project named after it, with nothing run: the
 * element downloads it and loads it.
 * @param workspace - the workspace store.
 * @param dataset - the dataset's metadata, from graph-samples' catalog.
 * @param callerKey - the load's `callerKey`: `"reopen"` for a reload.
 */
export function openDataset(workspace: WorkspaceStore, dataset: DatasetMeta, callerKey?: string): void {
    openProject(workspace, dataset.title, (session) =>
        session.data.loadDataset(dataset.name, {
            ...OPENING,
            ...datasetBase(),
            ...(callerKey === undefined ? {} : { callerKey }),
        }),
    );
    remember(workspace, { kind: "dataset", dataset: dataset.name });
}

/**
 * Opens a generated graph as a new project named after its generator, with nothing run.
 * @param workspace - the workspace store.
 * @param generator - the generator, from graph-samples' catalog.
 * @param params - its parameters.
 * @param callerKey - the load's `callerKey`: `"reopen"` for a reload.
 */
export function openGenerated(
    workspace: WorkspaceStore,
    generator: GeneratorDescriptor,
    params: GeneratorParams,
    callerKey?: string,
): void {
    openProject(workspace, generator.plainName, (session) =>
        session.data.generate(generator.name, params, {
            ...OPENING,
            ...(callerKey === undefined ? {} : { callerKey }),
        }),
    );
    remember(workspace, { kind: "generator", generator: generator.name, params });
}

/**
 * Notes on the project just opened how to open it again, for a reload that finds nothing kept.
 * @param workspace - the workspace store.
 * @param opened - how it was opened.
 */
function remember(workspace: WorkspaceStore, opened: Opener): void {
    workspace.set((state) => (state.project === null ? {} : { project: { ...state.project, opened } }));
}

/**
 * Opens again the project this tab had open, the way it was opened: for a reload that came before
 * graphty-element's autosave wrote anything, when the project held nothing but what was opened.
 * Every load carries `callerKey: "reopen"`, so a reload is not counted as a new load.
 * @param workspace - the workspace store.
 * @param opened - how it was opened.
 */
export function openAgain(workspace: WorkspaceStore, opened: Opener): void {
    const callerKey = "reopen";
    if (opened.kind === "sample") {
        openSample(workspace, opened.sample, callerKey);
        return;
    }
    if (opened.kind === "network") {
        void openNetworkSample(
            workspace,
            opened.name,
            opened.source,
            opened.example,
            new AbortController().signal,
            callerKey,
        );
        return;
    }
    if (opened.kind === "dataset") {
        const dataset = DATASET_DESCRIPTORS.find((each) => each.name === opened.dataset);
        if (dataset !== undefined) {
            openDataset(workspace, dataset, callerKey);
        }
        return;
    }
    const generator = GENERATOR_DESCRIPTORS.find((each) => each.name === opened.generator);
    if (generator !== undefined) {
        openGenerated(workspace, generator, opened.params, callerKey);
    }
}

/** A file, a node file and an edge file, pasted text or an address, and the name the reader knows it by. */
export interface Incoming {
    readonly name: string;
    readonly source: DataSourceInput;
    /** One of the app's own samples, read from its web address. */
    readonly origin?: "sample";
    /**
     * The load's `callerKey`, echoed on graphty-element's `source:loaded` for usage counts:
     * `"sample:<StartSample.id>"` for one of the app's own samples, `"reopen"` for a reload.
     */
    readonly callerKey?: string;
}

/**
 * The files the reader dropped or picked, as one source: one file, or the first two as a node file
 * and an edge file, which graphty-element reads as one load and tells apart by their columns,
 * named after both.
 * @param files - the files, at least one.
 * @returns the source.
 */
export function incomingFiles(files: readonly File[]): Incoming {
    const [first] = files;
    const second = files.at(1);
    if (second === undefined) {
        return { name: first.name, source: { config: { file: first }, name: first.name } };
    }
    const name = `${first.name} + ${second.name}`;
    return { name, source: { config: { nodeFile: first, edgeFile: second }, name } };
}

/**
 * How a graph's first source loads: with its file's styles when the reader asked for them (laid out
 * as graphty-element recommends, so a file that stores its drawing opens where its program put its
 * nodes, issue #9297), and, for a new project, where its history starts.
 * @param session - the project's session.
 * @param fresh - whether it is a new project's first load.
 * @param origin - "sample" for one of the app's own samples.
 * @param callerKey - the load's `callerKey` (see {@link Incoming.callerKey}).
 * @returns the load's choices.
 */
function firstLoadChoices(session: GraphSession, fresh: boolean, origin?: "sample", callerKey?: string): LoadChoices {
    const styled = fileStylesOn(session);
    const styles = styled ? fileStylesChoice() : "none";
    return {
        ...(styled ? { styles, styleOptions: FILE_STYLE_OPTIONS } : {}),
        ...(styles === "file" ? { layout: "recommended" as const } : {}),
        ...(fresh ? openingOf(origin) : {}),
        ...(origin === undefined ? {} : { origin }),
        ...(callerKey === undefined ? {} : { callerKey }),
    };
}

/**
 * Draws the first source of a graph at once (spec section 2.1). graphty-element guesses the roles,
 * reading the values where no header names them. A table it reads as edges without finding their
 * ends cannot load as edges, so its rows load as nodes and Fields opens on Rows are: edges with
 * Source and Target to pick, which reads the load again as edges. A file with problems, or with
 * ends to pick, opens the table dock: maximized only when the load could not draw (ends to pick),
 * beside the Data place; a file that drew with problems opens it docked, its warnings in the
 * headers.
 * @param workspace - the workspace store.
 * @param session - the project's session.
 * @param incoming - what to load, and where it came from.
 * @param fresh - whether it is a new project's first load, which starts its history.
 * @param read - the source already read into a draft (by `project.open`), else it is read here.
 * @param loaded - whether `project.open` loaded it already, as a graph file (its `load` option).
 */
async function drawFirst(
    workspace: WorkspaceStore,
    session: GraphSession,
    incoming: Pick<Incoming, "source" | "origin" | "callerKey">,
    fresh = false,
    read?: LoadDraft,
    loaded = false,
): Promise<void> {
    const { source, origin, callerKey } = incoming;
    // A graph file keeps the roles its format sets, so one loaded already was ready to draw.
    let fixed = true;
    let ready = true;
    let lone = false;
    if (!loaded) {
        const draft = read ?? (await session.data.prepare(source, { guess: "values" }));
        fixed = draft.tables.every((table) => table.fixed);
        ready = Object.values(draft.missing()).every((roles) => roles.length === 0);
        lone = draft.tables.length === 1 && !ready;
        const mapping = lone ? { rowsAre: "nodes" as const } : draft.mapping;
        await draft.load({ ...firstLoadChoices(session, fresh, origin, callerKey), ...(fixed ? {} : { mapping }) });
    }
    const styled = fileStylesOn(session);
    if (styled) {
        noticeFileStyles(workspace, session);
    }
    const load = session.data.sources().at(-1);
    if (lone && load !== undefined) {
        workspace.set({ ends: { load: load.key, source: null, target: null } });
    }
    if (!ready) {
        workspace.set({ dockOpen: true, dockMaximized: true, place: "data", ...panelsInView() });
    } else if (
        // A graph file's repeated edges are its own parallel edges (Cytoscape draws them side by side), not a problem
        // to show at once (issue #9297); the Data panel still lists them.
        session.data.issues().some((issue) => !(fixed && issue.code === "repeated-edge"))
    ) {
        workspace.set({ dockOpen: true });
    }
}

/**
 * A second source while the graph holds data (spec sections 2.1, 3.6 and 3.7): a copy of a loaded
 * source replaces it; anything else is read as a table to join and waits for the join screen. With
 * the source-steps experiment on, every second source is staged and then added, so it is drawn at
 * once as its own nodes (issue #10364).
 * @param workspace - the workspace store.
 * @param session - the project's session.
 * @param incoming - the source.
 * @param read - the source already read into a draft onto the graph (by `project.open`).
 */
async function takeIn(
    workspace: WorkspaceStore,
    session: GraphSession,
    incoming: Incoming,
    read?: LoadDraft,
): Promise<void> {
    if (sourceStepsOn(session)) {
        // Sources and steps: every loaded source is drawn at once, as its own nodes (the owner,
        // 2026-11-27: "all loaded data should show up in the graph"); a join then connects or merges it.
        // Its key is guessed as a first source's is. Staging is no undo step; adding it is one, and
        // undoing that leaves it waiting.
        read?.dispose();
        let key = "";
        const stage = async (): Promise<void> => {
            key = await session.data.stage(incoming.source, { guess: "values" });
            workspace.set({ place: "data", dataTab: "loaded" });
        };
        // Retried on its own, so a refused add never stages the file twice.
        const add = async (): Promise<void> => {
            if (key === "") {
                return;
            }
            await session.data.add(key).catch((error: unknown) => {
                if (!askIfDraftOpen(workspace, error, add)) {
                    throw error;
                }
            });
        };
        // An open source card's draft refuses either: the reader commits or discards the draft first.
        await stage().catch((error: unknown) => {
            if (!askIfDraftOpen(workspace, error, () => stage().then(add))) {
                throw error;
            }
        });
        await add();
        return;
    }
    // The same columns: the same file again replaces at once; another file (next month's) opens
    // the join screen on Replace, with Add as rows beside it.
    const matches = await session.data.matchesSource(incoming.source);
    const held = session.data.sources().find((each) => each.key === matches);
    if (held !== undefined && (held.fileName ?? held.name) === incoming.name) {
        await replaceWith(workspace, session, held.key, incoming);
        read?.dispose();
        return;
    }
    const draft = read ?? (await session.data.prepare(incoming.source, { onto: "graph", guess: "values" }));
    workspace.set({
        joining: {
            name: incoming.name,
            draft,
            source: incoming.source,
            ...(incoming.origin === undefined ? {} : { origin: incoming.origin }),
            ...(incoming.callerKey === undefined ? {} : { callerKey: incoming.callerKey }),
            ...(held === undefined ? {} : { matches: held.key }),
        },
    });
}

/**
 * Opens a source as a new project of its own, drawn as a first file is (the join screen's Open as
 * a separate graph).
 * @param workspace - the workspace store.
 * @param incoming - the source.
 * @param labels - the values its nodes are labeled with once it is in (a sample's `labels`), in the same step.
 */
export function openSeparate(workspace: WorkspaceStore, incoming: Incoming, labels?: readonly string[]): void {
    openProject(
        workspace,
        incoming.name.replace(/\.[^.]*$/, "") || incoming.name,
        async (next) => {
            await drawFirst(workspace, next, incoming, true);
            if (labels !== undefined) {
                await labelNodes(next, labels);
            }
        },
        incoming.origin !== "sample",
    );
}

/**
 * Labels the nodes with values, one label line each, in the step that loaded them, so one Undo takes the opening back
 * with its labels.
 * @param session - the element's session.
 * @param values - the values' paths (`"data.name"`).
 * @returns when it is written.
 */
async function labelNodes(session: GraphSession, values: readonly string[]): Promise<void> {
    const row = labelRow(session, null);
    const after = session.history.steps.at(session.history.position - 1)?.id;
    await session.transaction(
        "Label the nodes",
        (tx) =>
            writeLine(tx, row.row, "node", "node.label", { template: values.map((path) => `{${path}}`) }, row.fresh),
        { callerKey: APP_CALLER_KEY, ...(after === undefined ? {} : { after }) },
    );
}

/**
 * The `callerKey` a load of one of the app's own samples carries, which usage counts read back.
 * @param sample - the sample.
 * @returns `"sample:<id>"`.
 */
export function sampleKey(sample: Pick<StartSample, "id">): string {
    return `sample:${sample.id}`;
}

/**
 * One of the app's own samples as a source: its address and the reader options it opens with.
 * @param sample - the sample.
 * @returns the source.
 */
export function sampleSource(sample: Pick<StartSample, "name" | "url" | "options">): DataSourceInput {
    return { config: { ...sample.options, url: sample.url }, name: sample.name };
}

/**
 * Opens one of the app's own samples as a new project named after it, drawn as a first file is.
 * @param workspace - the workspace store.
 * @param sample - the sample.
 * @param callerKey - the load's `callerKey`; the sample's own by default, `"reopen"` for a reload.
 */
export function openSample(workspace: WorkspaceStore, sample: StartSample, callerKey = sampleKey(sample)): void {
    openSeparate(
        workspace,
        {
            name: sample.name,
            source: sampleSource(sample),
            origin: "sample",
            callerKey,
        },
        sample.labels,
    );
    remember(workspace, { kind: "sample", sample });
}

/**
 * The graph file at a web address as a source, named after the file (or the host when the address
 * names no file).
 * @param url - the address.
 * @returns the source.
 */
export function urlSource(url: string): Incoming {
    const name = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "") || new URL(url).hostname;
    return { name, source: { config: { url }, name } };
}

/**
 * Loads a source the reader brought by any door (drop, File..., Paste, Samples): from the start
 * screen as a new project named after it; into an empty project as its first source; into a graph
 * that holds data as a replacement or a join.
 * @param ctx - the command context.
 * @param ctx.workspace - the workspace store.
 * @param ctx.session - the open project's session, or null.
 * @param incoming - the source.
 * @param read - the source already read into a draft by the project's session (`project.open`):
 *     onto the graph when the graph holds data.
 */
export function addSource({ workspace, session }: CommandContext, incoming: Incoming, read?: LoadDraft): void {
    if (workspace.get().project === null || session === null) {
        read?.dispose();
        openSeparate(workspace, incoming);
        return;
    }
    const first = session.data.sources().length === 0;
    const work = first
        ? drawFirst(workspace, session, incoming, false, read)
        : takeIn(workspace, session, incoming, read);
    if (first) {
        // The project's first graph: an open, which `opened` follows as a new project's.
        workspace.set({ opened: work });
    }
    work.catch((error: unknown) => {
        workspace.set({ notice: { message: refusalFor(error, incoming.name).what } });
    });
}

/**
 * Loads a file opened from the start screen into its new project, drawn as a first file is. The
 * graph starts its history (Undo never unloads it) and focus goes to its heading, as for a sample.
 * A file the element refuses was never really opened: back to the start screen, with the reason
 * staying until it is dismissed.
 * @param ctx - the command context, with the new project's session.
 * @param ctx.workspace - the workspace store.
 * @param ctx.session - the new project's session.
 * @param incoming - the source.
 * @param read - the source already read into a draft by the new project's session (`project.open`).
 * @param refused - the element's refusal when `project.open` could not read it: not read again.
 * @param loaded - whether `project.open` loaded it already, as a graph file.
 */
async function openFirst(
    { workspace, session }: CommandContext,
    incoming: Incoming,
    read?: LoadDraft,
    refused?: unknown,
    loaded = false,
): Promise<void> {
    if (session === null) {
        return;
    }
    const backToStart = (error: unknown): void => {
        workspace.set({
            project: null,
            page: "panels",
            inspected: null,
            dialog: null,
            renaming: false,
            notice: { message: refusalFor(error, incoming.name).what, error: true },
        });
    };
    if (refused !== undefined) {
        backToStart(refused);
        return;
    }
    const focusLater = focusOpenedGraphLater();
    try {
        if (!loaded) {
            // A new project read from a file is data, not a saved project: it starts with the reader's default style.
            // A file loaded at once was opened only when no default style is kept (openFiles).
            await addDefaultStyle(session);
        }
        await drawFirst(workspace, session, incoming, true, read, loaded);
        focusLater();
    } catch (error) {
        focusLater(false);
        backToStart(error);
    }
}

/**
 * How a whole graph loads into a session: replacing what it holds, or added to it, and, for a new
 * project, as where its history starts.
 */
export type GraphLoad = (
    session: GraphSession,
    load: { readonly mode: "replace" | "merge"; readonly history?: "start"; readonly layout?: "placed" },
) => Promise<void>;

/**
 * Adds a whole graph (a server sample, a dataset, a generated graph) by the same rule as
 * {@link addSource}: from the start screen as a new project named after it; into an empty project
 * as its first source; into a graph that holds data as one more source, added to it.
 * @param ctx - the command context.
 * @param ctx.workspace - the workspace store.
 * @param ctx.session - the open project's session, or null.
 * @param name - the graph's name.
 * @param load - loads it.
 */
export function addGraph({ workspace, session }: CommandContext, name: string, load: GraphLoad): void {
    if (workspace.get().project === null || session === null) {
        openProject(workspace, name, (next) => load(next, { mode: "replace", ...OPENING }));
        return;
    }
    const first = session.data.sources().length === 0;
    const work = load(session, first ? { mode: "replace", layout: OPENING.layout } : { mode: "merge" });
    if (first) {
        // The project's first graph: an open, which `opened` follows as a new project's.
        workspace.set({ opened: work });
    }
    work.catch((error: unknown) => {
        workspace.set({ notice: { message: refusalFor(error, name).what } });
    });
}

/**
 * Opens dropped or picked files. One file goes through graphty-element's `project.open`, which
 * decides what it is: a saved project opens as the project (in place of the open one, asking
 * first over unsaved changes), and a data file loads as any source does (see {@link addSource}).
 * Two files are a node file and an edge file.
 * @param ctx - the command context.
 * @param files - the files; nothing happens without one.
 */
export function openFiles(ctx: CommandContext, files: readonly File[]): void {
    const incoming = files.length > 0 ? incomingFiles(files) : undefined;
    if (files.length === 1 && incoming !== undefined) {
        void openProjectFile(ctx, files[0], {
            name: incoming.name.replace(/\.[^.]*$/, "") || incoming.name,
            // From the start screen a graph file loads as it is read, its first nodes drawn before the rest is in. A kept
            // default style replaces the style tree, so it must go in before the data: such a file is read into a draft
            // first, and openFirst adds the style before it loads.
            ...(readDefaultStyle() === null
                ? {
                      loadAtOnce: (session: GraphSession) =>
                          firstLoadChoices(session, true, incoming.origin, incoming.callerKey),
                  }
                : {}),
            onData: (next, fresh, draft, refused, loaded) => {
                if (fresh) {
                    return openFirst(next, incoming, draft, refused, loaded);
                }
                if (refused !== undefined) {
                    next.workspace.set({ notice: { message: refusalFor(refused, incoming.name).what } });
                    return Promise.resolve();
                }
                addSource(next, incoming, draft);
                return Promise.resolve();
            },
        });
    } else if (incoming !== undefined) {
        addSource(ctx, incoming);
    }
    if (files.length > 2) {
        // A load reads one node file and one edge file; the rest are named, not dropped silently.
        const rest = files.slice(2).map((file) => file.name);
        ctx.workspace.set({ notice: { message: `Not added: ${rest.join(", ")}` } });
    }
}

/**
 * Asks the browser for files: one, or a node file and an edge file.
 * @returns the files, empty when the reader cancels.
 */
export function pickFiles(): Promise<File[]> {
    return pickFromBrowser({ multiple: true });
}

/**
 * Asks the browser for one file.
 * @returns the file, or undefined when the reader cancels.
 */
export async function pickFile(): Promise<File | undefined> {
    const [file] = await pickFiles();
    return file;
}

/**
 * A file's contents as a `data:` address, for a setting that takes an image address (a background,
 * a map), so an image from this computer is kept in the project with it.
 * @param file - the file.
 * @returns the address.
 */
export function readDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener("load", () => {
            resolve(typeof reader.result === "string" ? reader.result : "");
        });
        reader.addEventListener("error", () => {
            reject(reader.error ?? new Error(`${file.name} could not be read`));
        });
        reader.readAsDataURL(file);
    });
}

/**
 * Open project or file... and File...: the browser's file picker, then the files open.
 * @param ctx - the command context.
 */
export async function chooseAndOpenFile(ctx: CommandContext): Promise<void> {
    openFiles(ctx, await pickFiles());
}

/** What Paste read from the clipboard: a web address, or text to read as data. */
export type Pasted = { readonly kind: "url"; readonly url: string } | { readonly kind: "text"; readonly text: string };

/**
 * Paste, wherever it is offered: the clipboard's text, as a web address when it is one (the graph
 * file there opens), else as data graphty-element reads as any file (CSV, TSV, JSON, a graph format).
 * @returns what was pasted, or the notice to show when nothing was: the clipboard holds no text, or
 * the browser refused to read it (a dismissed Paste prompt, a denied permission).
 */
export async function readPasted(): Promise<Pasted | string> {
    let text: string;
    try {
        text = await navigator.clipboard.readText();
    } catch {
        return "Clipboard not readable";
    }
    const pasted = text.trim();
    if (pasted === "") {
        return "Clipboard empty";
    }
    return /^https?:\/\/\S+$/.test(pasted) ? { kind: "url", url: pasted } : { kind: "text", text };
}

/**
 * Paste on the Sources "+": what {@link readPasted} read, added as a source.
 * @param ctx - the command context.
 */
export async function pasteSource(ctx: CommandContext): Promise<void> {
    const pasted = await readPasted();
    if (typeof pasted === "string") {
        ctx.workspace.set({ notice: { message: pasted } });
        return;
    }
    addSource(
        ctx,
        pasted.kind === "url"
            ? urlSource(pasted.url)
            : { name: "Pasted data", source: { config: { data: pasted.text }, name: "Pasted data" } },
    );
}

/**
 * Drop anywhere in a project: the same as File... (spec section 3.2). The start screen keeps its
 * own drop target; a drop a part of the page already took (the Data page's) is left to it.
 * @param ctx - the workspace context.
 */
export function useDropToOpen(ctx: CommandContext): void {
    const latest = useRef(ctx);
    latest.current = ctx;
    const inProject = useStoreValue(ctx.workspace, (state) => state.project !== null);
    const open = useCallback((files: File[]) => {
        openFiles(latest.current, files);
    }, []);
    useFileDrop("window", open, { disabled: !inProject });
}
