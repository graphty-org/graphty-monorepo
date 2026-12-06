import type { DuplicatePolicy } from "@graphty/graph-format";
import { registry as sourceRegistry, SOURCE_FORMAT_PREFIX } from "@graphty/graph-io";
import { css, LitElement, type PropertyValues, ReactiveElement } from "lit";
import { property } from "lit/decorators.js";

import { type AccessibleAnnouncement, type AccessibleGraphFacts, graphFacts, ScreenReader } from "./a11y/ScreenReader";
import { type AccelerationController, type AccelerationPolicy, isAccelerationPolicy } from "./acceleration";
import { type AutosaveAtRisk, ElementAutosave, resolveAutosaveKey } from "./autosave/elementAutosave";
import { type PageSource, sourceSlot } from "./autosave/recovery";
import type {
    AutosaveApi,
    AutosaveAvailable,
    AutosaveOptions,
    AutosaveRestored,
    AutosaveStatus,
} from "./autosave/types";
import type { GraphOverview, OverviewOptions } from "./camera/overview";
import type { SkippedPreset } from "./camera/presets";
import type { CameraViewExtent, ViewInsets } from "./camera/types";
import type { CameraKeysRoot } from "./cameras/cameraKeysRoot";
import type { CanvasKeyAction } from "./catalog/canvasKeys";
import { layoutDescriptor, layoutIdForEngine } from "./catalog/layouts";
import type { AlgorithmKey, DrawnShaders, ElementAtResult, FormatId, Scope, ScopeInput } from "./catalog/types";
import type {
    ColorScheme,
    FitInsets,
    GraphBackgroundConfig,
    GraphBehaviorConfig,
    GraphSelectionStyleInput,
    ViewMode,
} from "./config";
import type { BasemapStatus, GlobeLook, MapFrameFact } from "./config/Basemap";
import { type AlgorithmOnLoad, parseAlgorithmsOnLoad, REPEATED_EDGE_POLICIES } from "./config/DataConfig";
import { DEFAULT_LIGHTING, type Lighting } from "./config/Lighting";
import type { PartialXRConfig } from "./config/xr-config-schema";
import { CredentialStore } from "./credentials/CredentialStore";
import { DataSource } from "./data/DataSource";
import type { ExportGraphOptions, ExportResult } from "./data/export";
import type { GraphtyWarningCode } from "./errors/codes";
import { isGraphtyError } from "./errors/GraphtyError";
import {
    type EdgeEventDetail,
    type GraphEvent,
    type GraphtyForwardedEventMap,
    isDomForwardableEvent,
    NODE_EVENT_DOM_NAMES,
    type NodeEventDetail,
    nodeEventDetail,
} from "./events";
import { type EnabledFeatures, featureOff, resolveFeatures } from "./features/resolve";
import {
    featuresFrom,
    type FileLoadOptions,
    Graph,
    loadSourcePair,
    type NodeScreenPosition,
    operationQueueOf,
    type StableFrameOptions,
    waitFirstFor,
} from "./Graph";
import { GraphtyLogger, type Logger } from "./logging";
import type { EdgeLabelCounts, NodeLabel, NodeLabelCounts } from "./managers/LabelDeclutter";
import type { PixelRatio, RendererRequest, RendererStatus } from "./managers/RenderManager";
import type { ModelCheck, ModelCheckOptions, ModelPreview, ModelPreviewOptions } from "./meshes/ModelPreview";
import type { RenderPath, RowCounts } from "./meshes/NodeBatch";
import type { ModelThumbnailOptions, NodeThumbnailOptions } from "./meshes/NodeThumbnail";
import { type Antialias, antialiasDefault } from "./meshes/PulledLineBatch";
import type { FigureOptions, FigureResult } from "./screenshot/figure.js";
import type { ScreenshotLegendPosition, ScreenshotOptions, ScreenshotResult } from "./screenshot/types.js";
import type { GraphSession } from "./session";
import {
    describeSource,
    type ImportSource,
    replaceEdgesCommand,
    replaceGraphCommand,
    replaceNodesCommand,
    SOURCE_VALUE,
} from "./session/commands/data";
import type { BatchCommand } from "./session/commands/index";
import { DEFAULT_LAYOUT, type LayoutSetCommand } from "./session/commands/layout";
import { recordsInRowOrder } from "./session/data";
import { dispatcherOf, DISPOSED_STATUS } from "./session/GraphSession";
import type { LimitsOption } from "./session/limits";
import { loadLineOf } from "./session/loadLine";
import type { NoteChange } from "./session/notes/types";
import { cancelReasonOf } from "./session/project/Dispatcher";
import type { GraphSlice } from "./session/project/state";
import {
    PROJECT_FILE,
    projectFileName,
    type ProjectSaveOptions,
    type ProjectSaveReport,
    type ProjectStatus,
} from "./session/projectFile";
import type { Run, RunChange, StartOptions } from "./session/runs";
import type { SelectionDelta, SelectionOp, SelectionTarget } from "./session/selection";
import { type RenderQuality, shadersControllerOf, type ShaderSettings } from "./session/shaders";
import type { CodedFact, ProgressChange } from "./session/shared";
import { attachCredentials } from "./session/sources/credentialLookup";
import { SOURCE_EVENT_DOM_NAMES } from "./session/sources/ids";
import { compileRecords } from "./session/sources/steps/compile";
import type { SourceExpanded, SourceExpandFailed, SourceExpandStart, SourceLoadOptions } from "./session/sources/types";
import type { DefaultPalettes } from "./session/styles";
import type {
    ModelChange,
    ProjectConfigPatch,
    SessionCapabilities,
    SessionEventMap,
    SourceLoaded,
    TransactionScope,
} from "./session/types";
import type { VisibilityChange } from "./session/visibility";
import { LegendOverlay } from "./ui/Legend";
import { Minimap } from "./ui/Minimap";
import { asError } from "./utils/asError";
import { downloadBlob } from "./utils/download";

/** What the element reports about its attributes and properties, through `GraphtyLogger`. */
const elementLogger: Logger = GraphtyLogger.getLogger(["graphty", "element"]);

/** Rows assigned to `nodeData` or `edgeData`, waiting for their step to be built. */
interface RowWrite {
    readonly rows: {
        nodes?: Record<string, unknown>[];
        nodeIdPath?: string;
        edges?: Record<string, unknown>[];
    };
    readonly setup: boolean;
    /** The load line's count of places just after this write took its own. */
    joined: number;
    /** Settles once the step is recorded, or failed and was reported. */
    done: Promise<void>;
}

/**
 * How often a run's progress may reach a DOM listener, in milliseconds.
 *
 * A long run reports progress far more often than anything needs to be redrawn, and a mirror
 * event is the cheapest place in the element to say so: ten a second is well under a frame and is
 * what a progress bar and a percentage both need. The three moments that are not progress --
 * queued, started, finished -- are never dropped, because each is a state change a consumer acts
 * on rather than a number it displays.
 */
const RUN_PROGRESS_INTERVAL_MS = 100;

/** The queued coalesce key of the `dataSource` / `dataSourceConfig` pair: one tick, one load. */
const ELEMENT_SOURCE = "element-source";

/**
 * The queued coalesce key of the `layout` / `layoutConfig` pair: two assignments in one tick are
 * one `layout.set`, one build and one step.
 */
const ELEMENT_LAYOUT = "element-layout";

/**
 * The `antialias` attribute's value: `"false"` turns multisampling off, `"at-rest"` multisamples
 * only the frame a still scene rests on, `"shader"` turns it off and smooths lines in their shader,
 * and any other value or no attribute leaves it on.
 * @param value - The attribute, or null when there is none.
 * @returns The setting.
 */
function antialiasFromAttribute(value: string | null): Antialias {
    if (value === null) {
        return antialiasDefault.value;
    }

    if (value === "at-rest" || value === "shader") {
        return value;
    }

    return value !== "false";
}

/**
 * A size threshold attribute's value: a count, or no attribute (or an empty one) for none.
 * @param value - The attribute, or null when there is none.
 * @returns The count, or undefined.
 */
function sizeThresholdFromAttribute(value: string | null): number | undefined {
    return value === null || value.trim() === "" ? undefined : Number(value);
}

/**
 * The `preserve-drawing-buffer` attribute's value: only `"false"` turns it off, and no attribute
 * leaves it on.
 * @param value - The attribute, or null when there is none.
 * @returns Whether the canvas keeps each drawn frame.
 */
function preserveDrawingBufferFromAttribute(value: string | null): boolean {
    return value !== "false";
}

/**
 * Whether two property values are the same: identical, or equal as JSON.
 * @param a - One value.
 * @param b - The other.
 * @returns True when they are the same.
 */
function sameValue(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) {
        return true;
    }

    try {
        return JSON.stringify(a) === JSON.stringify(b);
    } catch {
        return false;
    }
}

/**
 * A file name for an export in a format other than a project file: the project's name, or
 * "project" when it has none, and the format's extension.
 * @param name - the project's name.
 * @param extension - the format's first extension, such as ".graphml".
 * @returns the file name.
 */
function formatFileName(name: string | null | undefined, extension: string | undefined): string {
    return `${name?.trim() ? name : "project"}${extension ?? ""}`;
}

/**
 * Graphty creates a graph
 */
export class Graphty extends LitElement {
    /**
     * The host is a block that fills its parent's width. Its height is the parent's when the
     * parent has a definite height, the element's own when the page sets one, and otherwise half
     * its width: `aspect-ratio` only applies while the used height is `auto`, so a bare tag keeps
     * the 2:1 canvas it always had. `min-width: 0` keeps the ratio a preferred size and never a
     * minimum: without it, the automatic minimum width of an aspect-ratio box is twice its height,
     * so an auto grid column holding the element grew wider than the page (issue #3597). Every
     * rule here can be overridden from the page.
     */
    static styles = css`
        :host {
            display: block;
            position: relative;
            width: 100%;
            height: 100%;
            aspect-ratio: 2 / 1;
            min-width: 0;
        }

        /* The browser's own focus ring, drawn just inside the canvas: outside it, the ring is cut
           off whenever the page clips the box the element fills. */
        canvas:focus-visible {
            outline-offset: -2px;
        }

        /* The ring is for keyboard focus. A press focuses the canvas from script (its pointerdown
           default is prevented), and so does a dialog handing focus back as it closes; Chrome then
           draws the ring by its own reading of the input before. Hidden while the page's last
           input was a pointer press; see #watchInputKind. */
        [data-pointer-focus] canvas:focus-visible {
            outline: none;
        }

        /* The minimap's defaults: small, in a corner, plain. Restyle it from the page with
           ::part(minimap); its points and viewport rectangle are drawn in its color. */
        [part="minimap"] {
            position: absolute;
            right: 8px;
            bottom: 8px;
            width: 160px;
            height: 160px;
            box-sizing: border-box;
            border: 1px solid #888;
            background: rgb(255 255 255 / 75%);
            color: #444;
            touch-action: none;
        }
    `;

    /**
     * Focusing the host focuses the canvas inside it, so a page can hand keyboard focus to the
     * drawing with `element.focus()`, and a dialog opened from the drawing returns focus to it.
     */
    static override readonly shadowRootOptions: ShadowRootInit = {
        ...LitElement.shadowRootOptions,
        delegatesFocus: true,
    };

    /**
     * The host's standard `aria-label` is also watched, so it names the canvas that takes keyboard
     * focus: the drawing is announced by the page's own words rather than as an unnamed canvas.
     * @returns The attributes this element observes.
     */
    static override get observedAttributes(): string[] {
        return [...super.observedAttributes, "aria-label"];
    }

    #builtGraph: Graph | undefined;
    /** The `antialias` property as set before the engine was built; undefined when it was not. */
    #antialias: Antialias | undefined;
    /** The `preserveDrawingBuffer` property as set before the engine was built; undefined when it was not. */
    #preserveDrawingBuffer: boolean | undefined;
    readonly #element: Element;
    #resizeObserver: ResizeObserver | null = null;
    #capabilitiesMirrored = false;
    #unwatchRuns: (() => void) | null = null;
    #unwatchSelection: (() => void) | null = null;
    #unwatchVisibility: (() => void) | null = null;
    #unwatchHistory: (() => void) | null = null;
    #unwatchProjectStatus: (() => void) | null = null;
    /** Unsubscribes the three network-source expansion mirrors. */
    #unwatchSource: (() => void) | null = null;
    #unwatchSourceLoaded: (() => void) | null = null;
    #unwatchNotes: (() => void) | null = null;
    #unwatchModels: (() => void) | null = null;
    #unwatchProgress: (() => void) | null = null;
    /** Unsubscribes the three shader mirrors. */
    #unwatchShaders: (() => void) | null = null;
    /** Removes the page listeners that track whether the last input was a pointer or a key. */
    #unwatchInputKind: (() => void) | null = null;
    /** See {@link Graphty.accessibleDescription}. */
    #accessibleDescription: ((facts: AccessibleGraphFacts) => string) | undefined;
    /** See {@link Graphty.accessibleAnnouncement}. */
    #accessibleAnnouncement: ((announcement: AccessibleAnnouncement) => string) | undefined;
    /** See {@link Graphty.accessibleNodeList}. */
    #accessibleNodeList = false;
    /** The canvas's role and description, the selection's live region and the node list. */
    readonly #screenReader = new ScreenReader({
        session: () => this.#graph.getSession(),
        canvas: () => this.#graph.canvas,
        describe: () => this.#accessibleDescription,
        announce: () => this.#accessibleAnnouncement,
    });
    readonly #progressAt = new Map<string, number>();
    readonly #runProgressAt = new Map<string, number>();
    #reportedStrayAttributes = false;
    /**
     * Whether the connect path's wiring stands: set by `connectedCallback`, cleared when the
     * element is shut down. A move reconnects while it still stands, so nothing is wired twice.
     */
    #wired = false;

    /**
     * Every reactive property's value, read off the graph when the element was shut down. Set from
     * the shutdown until the element is inserted again, which builds a new graph and assigns it
     * those that differ from what the new graph starts with.
     */
    #carried: Map<string, unknown> | undefined;

    /**
     * Creates a new Graphty element instance.
     */
    constructor() {
        super();

        this.#element = document.createElement("div");
        // The container fills the host exactly. It is absolutely positioned so its size comes from
        // the host's box, never from the canvas's intrinsic 2:1 ratio; being positioned also
        // anchors the absolutely positioned XR UI overlay.
        this.#element.setAttribute("style", "position: absolute; inset: 0; display: block;");
    }

    /**
     * Hides the canvas's keyboard focus ring while the reader's last input anywhere on the page was
     * a pointer press, and shows it again after a key. Watched on the whole page, not the drawing:
     * a menu or dialog opened from the drawing takes focus and hands it back from script when it
     * closes, and Chrome would draw the ring on that return whenever the dialog's own field had
     * shown one (#10992). The flag sits on the container, so a replaced canvas is covered too.
     * @returns Removes the listeners.
     */
    #watchInputKind(): () => void {
        const view = this.ownerDocument.defaultView ?? globalThis;
        const pointer = (): void => {
            this.#element.toggleAttribute("data-pointer-focus", true);
        };
        const key = (): void => {
            this.#element.toggleAttribute("data-pointer-focus", false);
        };
        view.addEventListener("pointerdown", pointer, { capture: true });
        view.addEventListener("keydown", key, { capture: true });
        return () => {
            view.removeEventListener("pointerdown", pointer, { capture: true });
            view.removeEventListener("keydown", key, { capture: true });
        };
    }

    /**
     * The graph this element draws, built the first time anything needs it: being attached, or a
     * property, attribute, method or `session` reached before that. Building it opens a Babylon
     * engine and so a WebGL context, and a browser keeps only about 16 of those per page, evicting
     * the oldest live one -- so an element that is created and never used opens none.
     * @returns The graph.
     */
    get #graph(): Graph {
        if (this.#builtGraph === undefined) {
            // Read here, the one moment the engine is built: an attribute anywhere in the tag is
            // already present, though its own callback may not have run yet.
            const graph = new Graph(this.#element, {
                antialias: this.#antialias ?? antialiasFromAttribute(this.getAttribute("antialias")),
                preserveDrawingBuffer:
                    this.#preserveDrawingBuffer ??
                    preserveDrawingBufferFromAttribute(this.getAttribute("preserve-drawing-buffer")),
            });
            this.#builtGraph = graph;
            waitFirstFor(
                graph,
                () => this.#pageLoadsHeld(),
                () => this.#pageLoadsQueued(),
            );
            featuresFrom(graph, () => this.#featuresValue);
            // The graph is never rebuilt, so this subscription lives as long as the element.
            graph.onNodeLabelCounts.add((counts) => {
                this.dispatchEvent(
                    new CustomEvent("graphty-label-change", { detail: counts, bubbles: true, composed: true }),
                );
            });
        }

        return this.#builtGraph;
    }

    /**
     * The headless model this element draws.
     *
     * Everything about the graph that needs no screen is here: the data, the coordinates, the
     * statistics, the catalog, the runs and their results, which elements a piece of work may
     * look at (`scope`), what is selected (`selection`) and what is visible (`visibility`). The
     * camera, the canvas and the scene stay on the element, because two synchronized views of one
     * dataset disagree about those and agree about everything above.
     *
     * Read-only for now: a session built elsewhere cannot yet be attached to an element.
     * @returns The session.
     * @since 2.0.0
     * @example
     * ```html
     * <graphty-element id="g" data-source="url" data-source-config='{"url": "karate.json"}'></graphty-element>
     * <script type="module">
     *   const { session } = document.getElementById("g");
     *   await session.visibility.set({ kind: "degree", min: 3 });
     *   showing.textContent = `${session.status.counts.visibleNodes} of ${session.status.counts.nodes}`;
     * </script>
     * ```
     */
    get session(): GraphSession {
        return this.#graph.getSession();
    }

    /** Backing field of {@link credentials}; made on first use. */
    #credentials: CredentialStore | null = null;

    /**
     * The credentials this element remembers for the reader: AI provider keys (`credentials.ai`)
     * and network-source credentials, keyed by source and origin. A source load, a waiting load of
     * an opened project and a probe that are given no credential look here, by the origin about to
     * be contacted. Remembered only in memory unless the AI key manager's persistence is on.
     * Experimental.
     * @returns The store.
     * @example
     * ```ts
     * import { credentials } from "@graphty/graphty-element";
     * await element.credentials.remember({ source: "neo4j", endpoint }, credentials.basic("neo4j", password));
     * await element.session.data.import({ source: "neo4j", config: { query } }, { endpoint });
     * ```
     */
    get credentials(): CredentialStore {
        this.#credentials ??= new CredentialStore(Graph.createApiKeyManager());
        return this.#credentials;
    }

    /**
     * Load a graph from a network source (`sourceDescriptors()` in `./catalog` lists them), as one
     * undoable step: the source is read with the credential, which is never recorded, and the rows
     * are handed to the graph. The same as `session.data.import({ source, config: params }, options)`.
     * Experimental.
     * @param source - The source id.
     * @param params - The source's params.
     * @param options - The endpoint, the credential, caps, `mode` and the other load choices.
     * @returns The load's key in `session.data.loads()`.
     * @example
     * ```ts
     * await element.loadFromSource("ndex", { uuid: "86719f5b-1439-11f0-9806-005056ae3c32" });
     * ```
     */
    async loadFromSource(
        source: string,
        params: Readonly<Record<string, unknown>>,
        options: SourceLoadOptions = {},
    ): Promise<{
        /** The load's key in `session.data.loads()`. */
        key: string;
    }> {
        const { data } = this.session;
        await data.import({ source, config: params }, options);
        return { key: data.loads().at(-1)?.key ?? "" };
    }

    /**
     * The network source a `data-source` value names, or null for a data source: `source:<id>`
     * always names a source; a bare name is a source only when no data source has it. A bare
     * `"url"` stays the element's URL pair (it finds the file's format itself and reads `blob:` and
     * relative addresses), never graph-io's `url` network source, which `source:url` names.
     * @param type - The `data-source` value.
     * @returns The source id, or null.
     */
    static #sourceIdOf(type: string): string | null {
        if (type.startsWith(SOURCE_FORMAT_PREFIX)) {
            return type.slice(SOURCE_FORMAT_PREFIX.length);
        }
        if (type === "url") {
            return null;
        }
        return !DataSource.getRegisteredTypes().includes(type) && sourceRegistry.hasSource(type) ? type : null;
    }

    /**
     * Save the project (`session.project.save`) and hand it to the reader as a download named
     * `<project name>.graphty.json`, or `<project name>.graphty-<section>.json` for a version 2
     * section file (`form: "section"`). Lives on the element, not the session, because the session
     * also runs in Node, where there is nothing to download to.
     * @param options - What to leave out, your own extensions, how to keep models named by URL,
     *     the file's name, and `markSaved: false` for a copy that leaves `project.dirty` as it was.
     * @returns What the file holds.
     * @example
     * ```typescript
     * saveButton.onclick = () => element.downloadProject();
     * ```
     */
    async downloadProject(
        options: ProjectSaveOptions & { readonly fileName?: string } = {},
    ): Promise<ProjectSaveReport> {
        // The download is the write, and the caller never sees a SavedProject to mark, so this
        // save clears `dirty` unless the caller asked for a copy.
        const { fileName, ...saveOptions } = options;
        const { text, report } = await this.session.project.save({
            ...saveOptions,
            markSaved: options.markSaved !== false,
        });
        // A version 2 section file is named and typed by its section (spec 2.4).
        const section = options.form === "section" ? options.sections?.[0] : undefined;
        downloadBlob(
            new Blob([text], {
                type: section === undefined ? PROJECT_FILE.mediaType : `application/vnd.graphty.${section}+json`,
            }),
            fileName ?? projectFileName(this.session.project.name, section === undefined ? {} : { section }),
        );
        return report;
    }

    /**
     * Write the graph in a file format (`exportGraph`) and hand it to the reader as a download
     * named `<project name><the format's first extension>`, such as `Pioneers.graphml`; an unnamed
     * project downloads as `project.graphml`. `"graphty"` downloads the project file
     * (`<project name>.graphty.json`) without marking the project saved: it is a copy, and
     * `project.dirty` is left as it was. To save, use `downloadProject`. The file is assembled from
     * the export's UTF-8 chunks, never as one string.
     *
     * To look at an export's `losses` before deciding to save it, call `exportGraph` and hand its
     * result here in place of the format: the file is written from that result, so the graph is
     * exported once, not twice. Only `fileName` is read from the options then.
     * @param format - The format id, as `session.catalog.formats()` lists it, or a result
     *     `exportGraph` already returned.
     * @param options - The writer's options, as `exportGraph` takes them, and the file's name.
     * @returns The export, whose `losses` list everything the format could not hold.
     * @throws A `GraphtyError` (as a rejection), as `exportGraph` rejects.
     * @since 3.0.0
     * @example
     * ```typescript
     * const { losses } = await element.downloadGraph("graphml");
     * for (const loss of losses) console.warn(loss.code, loss.params);
     *
     * const result = await element.exportGraph("csv");
     * if (result.losses.length === 0 || confirm("Save anyway?")) await element.downloadGraph(result);
     * ```
     */
    async downloadGraph(
        format: FormatId | ExportResult,
        options: ExportGraphOptions & { readonly fileName?: string } = {},
    ): Promise<ExportResult> {
        const { fileName, ...exportOptions } = options;
        const result = typeof format === "string" ? await this.exportGraph(format, exportOptions) : format;
        const { format: id } = result;
        const chunks: BlobPart[] = [];
        for await (const chunk of result.bytes) {
            chunks.push(chunk.slice());
        }
        const { name } = this.session.project;
        const descriptor = this.session.catalog.formats().find((entry) => entry.id === id);
        downloadBlob(
            new Blob(chunks, { type: descriptor?.mimeTypes[0] ?? "application/octet-stream" }),
            fileName ?? (id === "graphty" ? projectFileName(name) : formatFileName(name, descriptor?.extensions[0])),
        );
        return result;
    }

    /**
     * Start an algorithm and get back something a caller can watch, stop and read.
     *
     * Forwarded from the session, so the first graph needs no session: a page with a tag and
     * three lines of script can run an analysis, await the result and read its ranking without
     * importing a module or learning what a session is.
     * @param algorithm - Which algorithm to run, by its catalog key such as "betweenness".
     * @param params - Its parameters, as the catalog declares them.
     * @param options - The scope, the seed, the id, the signal and the progress handler.
     * @returns The run. Awaiting it gives the result; every encoding helper takes the run itself.
     * @since 2.0.0
     * @example
     * ```html
     * <graphty-element id="g" data-source="url" data-source-config='{"url": "karate.json"}'></graphty-element>
     * <script type="module">
     *   const g = document.getElementById("g");
     *   const run = g.run("betweenness");
     *   g.addEventListener("graphty-run-change", (e) => bar.value = e.detail.run.status);
     *   console.log((await run).summary().top);
     * </script>
     * ```
     */
    run(algorithm: AlgorithmKey, params?: Record<string, unknown>, options?: StartOptions): Run {
        return this.#graph.run(algorithm, params, options);
    }

    /**
     * Change what is selected.
     *
     * Forwarded from the session, so the first graph needs no session: a page with a tag and two
     * lines of script can select a list of ids, add to that selection, invert it or take the top
     * twenty of a finished run, without importing a module.
     *
     * One selection per graph, shared by every surface reading it. The five operations are
     * `"replace"` (the default, and what a click does), `"add"`, `"remove"`, `"toggle"` and
     * `"intersect"`.
     * @param target - What to select: ids, a pasted list, a neighborhood, a scope, a run's top n.
     * @param op - What to do with it; replaces the selection when absent.
     * @returns What changed: what joined, what left, and what the selection holds now.
     * @since 2.0.0
     * @example
     * ```html
     * <graphty-element id="g" data-source="url" data-source-config='{"url": "karate.json"}'></graphty-element>
     * <script type="module">
     *   const g = document.getElementById("g");
     *   await g.select({ nodes: [1, 2, 3] });
     *   g.addEventListener("graphty-selection-change", (e) => count.textContent = e.detail.nodes);
     * </script>
     * ```
     */
    select(target: SelectionTarget, op?: SelectionOp): Promise<SelectionDelta> {
        return this.#graph.select(target, op);
    }

    /**
     * Choose the palette a color binding uses when it names none, one per palette kind.
     *
     * Forwarded from `session.styles.setDefaultPalettes`. A default is resolved when a style
     * layer is written, so a saved document always names a concrete palette: call it before
     * loading data or adding layers. A later call logs the layers that keep the previous
     * default, or with `reapply: true` repaints them with the new one.
     * @param palettes - A palette id per kind: `categorical`, `sequential` and `diverging`.
     * @param options - How a late call treats the layers already written.
     * @param options.reapply - True re-resolves the layers that took the previous default.
     * @returns Settles once the re-resolved layers are repainted; rejects when one could not be.
     * @since 3.40.0
     * @example
     * ```ts
     * import { definePalette } from "@graphty/graphty-element/extend";
     *
     * definePalette({ id: "acme-brand", kind: "categorical", colors: ["#0B1D51", "#1B7F79"] });
     * element.setDefaultPalettes({ categorical: "acme-brand" });
     * ```
     */
    setDefaultPalettes(palettes: DefaultPalettes, options?: { readonly reapply?: boolean }): Promise<void> {
        return this.session.styles.setDefaultPalettes(palettes, options);
    }

    /**
     * Mirror the session's click-to-expand events onto the DOM under their `graphty-source-*` names.
     * @param session - The session to watch.
     * @param session.on - Its event subscription.
     * @returns Unsubscribes all three.
     */
    #mirrorSourceEvents(session: { on: GraphSession["on"] }): () => void {
        const events = Object.keys(SOURCE_EVENT_DOM_NAMES) as (keyof typeof SOURCE_EVENT_DOM_NAMES)[];
        const offs = events.map((event) =>
            session.on(event, (detail) => {
                this.dispatchEvent(
                    new CustomEvent(SOURCE_EVENT_DOM_NAMES[event], { detail, bubbles: true, composed: true }),
                );
            }),
        );
        return () => {
            for (const off of offs) {
                off();
            }
        };
    }

    /**
     * Mirror the session's `source:loaded` onto the DOM as `graphty-source-loaded`: which source a
     * load a caller asked for added, never what it holds.
     * @param session - The session to watch.
     * @param session.on - Its event subscription.
     * @returns Unsubscribes.
     */
    #mirrorSourceLoaded(session: { on: GraphSession["on"] }): () => void {
        return session.on("source:loaded", (detail) => {
            this.dispatchEvent(new CustomEvent("graphty-source-loaded", { detail, bubbles: true, composed: true }));
        });
    }

    /**
     * Mirror the session's shader events onto the DOM as `graphty-shader-status`,
     * `graphty-shader-held`, `graphty-shader-approved` and `graphty-render-quality`.
     * @param session - The session to watch.
     * @param session.on - Its event subscription.
     * @returns Unsubscribes all four.
     */
    #mirrorShaderEvents(session: { on: GraphSession["on"] }): () => void {
        const names = {
            "shader:status": "graphty-shader-status",
            "shader:held": "graphty-shader-held",
            "shader:approved": "graphty-shader-approved",
            "render:quality": "graphty-render-quality",
        } as const;
        const offs = (Object.keys(names) as (keyof typeof names)[]).map((event) =>
            session.on(event, (detail) => {
                this.dispatchEvent(new CustomEvent(names[event], { detail, bubbles: true, composed: true }));
            }),
        );
        return () => {
            for (const off of offs) {
                off();
            }
        };
    }

    /**
     * Mirror one run notification onto the DOM, so a consumer holding only the tag can follow it.
     *
     * The detail carries the run's RECORD rather than the run: a `CustomEvent` detail crosses to
     * listeners that may structure-clone it, and a live object with a `cancel()` on it cannot go
     * there. A consumer that wants to cancel looks the run up by `detail.run.id`.
     * @param change - The run's record, and which moment it reached.
     */
    #mirrorRunChange(change: RunChange): void {
        if (change.phase === "progress") {
            const now = Date.now();
            // Per run, not per element: two runs coalesced against one clock would take turns
            // suppressing each other, and a consumer would see one bar move and the other freeze.
            const last = this.#runProgressAt.get(change.run.id) ?? 0;

            if (now - last < RUN_PROGRESS_INTERVAL_MS) {
                return;
            }

            this.#runProgressAt.set(change.run.id, now);
        }

        if (change.phase === "end") {
            this.#runProgressAt.delete(change.run.id);
        }

        this.dispatchEvent(
            new CustomEvent("graphty-run-change", {
                detail: { run: change.run, phase: change.phase } satisfies GraphtyRunChangeDetail,
                bubbles: true,
                composed: true,
            }),
        );
    }

    /**
     * Mirror one progress report onto the DOM as `graphty-progress-change`.
     *
     * Steps are coalesced per task, at the run mirror's interval, so a fast load does not flood
     * the page; the end of a task always arrives.
     * @param change - What moved on, or stopped.
     */
    #mirrorProgressChange(change: ProgressChange): void {
        const key = `${change.task}:${change.run ?? ""}`;
        if (change.phase === "end") {
            this.#progressAt.delete(key);
        } else {
            // The first change of a task is never held back (nothing was sent before it); only
            // the steps after it are.
            const now = Date.now();
            if (now - (this.#progressAt.get(key) ?? 0) < RUN_PROGRESS_INTERVAL_MS) {
                return;
            }

            this.#progressAt.set(key, now);
        }

        this.dispatchEvent(
            new CustomEvent("graphty-progress-change", { detail: change, bubbles: true, composed: true }),
        );
    }

    /**
     * Mirror one selection change onto the DOM.
     *
     * The detail carries IDS, never node or edge objects. A `CustomEvent` detail crosses to
     * listeners that may structure-clone it or post it to a worker, and a render object holding a
     * mesh, a material and a scene cannot go there -- it would throw on the way out, or, worse,
     * hand a listener a live handle on something the renderer is about to dispose. A consumer
     * that wants the record looks the id up.
     * @param delta - What joined, what left, and what the selection holds now.
     */
    #mirrorSelectionChange(delta: SelectionDelta): void {
        this.dispatchEvent(
            new CustomEvent("graphty-selection-change", {
                detail: delta,
                bubbles: true,
                composed: true,
            }),
        );
    }

    /**
     * Mirror one visibility change onto the DOM.
     *
     * Four counts, the paths nothing answered and what produced the change: everything "showing
     * 1,204 of 50,000" needs, and nothing that cannot be serialized. Every producer arrives here
     * -- a filter, the time window and the context flag -- because a status bar has to update for
     * all three and must not learn about them in three different ways.
     * @param change - The counts, the unresolved paths and what produced them.
     */
    #mirrorVisibilityChange(change: VisibilityChange): void {
        this.dispatchEvent(
            new CustomEvent("graphty-visibility-change", {
                detail: change,
                bubbles: true,
                composed: true,
            }),
        );
    }

    /**
     * Mirror one history change onto the DOM, so an Undo button beside the tag can follow it.
     *
     * The detail is the cursor and what the next undo and redo would do, all plain values; a
     * history panel reads `session.history` for the steps themselves.
     * @param reason - Why the history changed.
     */
    #mirrorHistoryChange(reason: SessionEventMap["history:changed"]["reason"]): void {
        const session = this.#graph.getSession();
        const { history } = session;
        this.dispatchEvent(
            new CustomEvent("graphty-history-change", {
                detail: {
                    reason,
                    version: history.version,
                    position: history.position,
                    // The count alone: the step list is rebuilt after every change.
                    steps: dispatcherOf(session).history.length,
                    canUndo: session.canUndo,
                    canRedo: session.canRedo,
                } satisfies GraphtyHistoryChangeDetail,
                bubbles: true,
                composed: true,
            }),
        );
    }

    /**
     * Reports rich props that reached the element as "[object Object]" attributes.
     *
     * React 19 sets a custom-element prop as a property only when the element is already defined;
     * otherwise it writes `String(value)` as an attribute and never retries. When this module is
     * loaded lazily, `nodeData={[...]}` arrives as `nodedata="[object Object]"` and the graph comes
     * up empty. The value is gone, so the element cannot recover it, but it can say why.
     */
    #reportStrayObjectAttributes(): void {
        if (this.#reportedStrayAttributes) {
            return;
        }

        this.#reportedStrayAttributes = true;
        // Every reactive property: whichever one took an object, its attribute now reads this.
        for (const name of (this.constructor as typeof Graphty).elementProperties.keys()) {
            if (typeof name !== "string") {
                continue;
            }

            // HTML attribute names are case-insensitive, so this also finds `nodedata`.
            if (this.getAttribute(name) === "[object Object]") {
                elementLogger.error(
                    `<graphty-element> received ${name} as the attribute ${name.toLowerCase()}="[object Object]", ` +
                        "so the value was lost. This happens when a framework renders the tag before " +
                        "@graphty/graphty-element is loaded. Import the element before rendering, or await " +
                        'customElements.whenDefined("graphty-element"). See ' +
                        "https://graphty.app/docs/graphty-element/guide/frameworks/react#load-the-element-before-react-renders-it",
                );
            }
        }
    }

    /**
     * Copies the host's `aria-label` onto the canvas; every other attribute goes to Lit.
     * @param name - The attribute's name
     * @param old - Its previous value
     * @param value - Its new value, or null when removed
     */
    override attributeChangedCallback(name: string, old: string | null, value: string | null): void {
        if (name === "aria-label") {
            if (value === null) {
                this.#graph.canvas.removeAttribute(name);
            } else {
                this.#graph.canvas.setAttribute(name, value);
            }

            if (this.#wired) {
                this.#screenReader.refresh();
            }

            return;
        }

        super.attributeChangedCallback(name, old, value);
    }

    /**
     * Called when the element is added to the DOM. Sets up the graph container and resize observer.
     */
    connectedCallback(): void {
        super.connectedCallback();
        // Moved: removed and inserted again before the shutdown its removal scheduled (see
        // `disconnectedCallback`). The graph, its observers and its mirrors are all still live.
        if (this.#wired) {
            return;
        }

        // Inserted again after it was shut down: the old graph is gone for good, so everything
        // below wires a new one, which the getter builds (#7130).
        const carried = this.#carried;
        if (carried !== undefined) {
            this.#builtGraph = undefined;
        }

        this.#wired = true;
        this.#unwatchInputKind = this.#watchInputKind();
        this.renderRoot.appendChild(this.#element);
        if (this.#minimapOn) {
            this.#minimapView.attach(this.renderRoot);
        }

        this.#reportStrayObjectAttributes();

        // Autosave reads its key and options in the task after connecting, so a script that sets
        // them right after appending the tag is in time; data inputs wait for its restore.
        if (this.#autosaveOn()) {
            this.#autosaveControl.connect();
        }

        if (this.#autosaveTimer === undefined) {
            this.#autosaveTimer = setTimeout(() => {
                void this.#startAutosave();
            }, 0);
        }

        // Watch for container size changes and resize the canvas accordingly
        this.#resizeObserver = new ResizeObserver(() => {
            this.#graph.resize();
        });
        this.#resizeObserver.observe(this);

        // NOTHING IS READ OFF THE PAGE'S QUERY STRING. Mounting the element used to reconfigure
        // GLOBAL logging and switch on detailed profiling because of parameters in the URL of the
        // page the element happens to be on -- so an element embedded in a host application
        // changed that application's logging whenever a reader's link carried the parameter, and
        // two elements on one page raced to configure it. Logging is configured through
        // `GraphtyLogger.configure`, and profiling through `enableDetailedProfiling`.

        // Look for an accelerator. Nothing is registered unless the consumer imported
        // "@graphty/graphty-element/webgpu", in which case this probes, attaches and reports.
        //
        // The graph is built the first time anything needs it, and again when the element comes
        // back after a shutdown; either way its controller is new and probes. (A move does not get
        // here.) A controller already disposed starts nothing.
        const controller = this.#ensureAcceleration();

        if (!controller.disposed) {
            // The first update calls init, and on a shared device the accelerator waits for it.
            this.#graph.expectRenderer();
            void controller.start();
        }

        // Mirror every run onto the DOM, whoever started it. A run started from a console, an
        // agent or a panel has no `onProgress` this element could have attached, so the session's
        // own notification is the only thing that sees all of them.
        const session = this.#graph.getSession();

        this.#unwatchRuns ??= session.on("run:changed", (change) => {
            this.#mirrorRunChange(change);
        });

        // The same reason as the run mirror: a selection made from a console, an agent, a data
        // table or a gesture all arrive here, and the session's own notification is the only
        // thing that sees every one of them.
        this.#unwatchSelection ??= session.on("selection:changed", (delta) => {
            this.#mirrorSelectionChange(delta);
        });
        this.#unwatchVisibility ??= session.on("visibility:changed", (change) => {
            this.#mirrorVisibilityChange(change);
        });
        // A saved view keeps the legend switch and brings it back.
        dispatcherOf(session).services.legend = {
            shown: () => this.#legendOn,
            show: (on) => {
                this.legend = on;
            },
        };
        this.#screenReader.connect(this.renderRoot);
        if (this.#legendOn) {
            this.#legendView.connect(this.renderRoot);
        }

        // A note written from a panel, a console or an undo: plain values, as the other mirrors.
        this.#unwatchNotes ??= session.on("note:changed", ({ id, change, fields, cause }) => {
            this.dispatchEvent(
                new CustomEvent("graphty-note-change", {
                    detail: { id, change, fields, cause } satisfies GraphtyNoteChangeDetail,
                    bubbles: true,
                    composed: true,
                }),
            );
        });
        // A model a layer names moved on: requested, checked, drawn, refused or failed.
        this.#unwatchModels ??= session.on("model:changed", (change) => {
            this.dispatchEvent(
                new CustomEvent("graphty-model-change", {
                    detail: change satisfies GraphtyModelChangeDetail,
                    bubbles: true,
                    composed: true,
                }),
            );
        });
        this.#unwatchProgress ??= session.on("progress:changed", (change) => {
            this.#mirrorProgressChange(change);
        });
        // The project's name and unsaved state, for a title bar or a Save button beside the tag.
        this.#unwatchProjectStatus ??= session.on("project:status", (change) => {
            this.dispatchEvent(
                new CustomEvent("graphty-project-status", { detail: change, bubbles: true, composed: true }),
            );
        });
        // Click-to-expand from a network source (experimental): plain codes and values, as the other mirrors.
        this.#unwatchSource ??= this.#mirrorSourceEvents(session);
        // Which source a load a caller asked for added: kind, format and ids, never contents.
        this.#unwatchSourceLoaded ??= this.#mirrorSourceLoaded(session);
        // A project shader's status, held shaders after a load, and approvals an application may remember.
        this.#unwatchShaders ??= this.#mirrorShaderEvents(session);
        // A shader nobody approved is compiled only once the work it could take down is saved.
        shadersControllerOf(session)?.onRisk(() => this.#autosaveControl.api.flush());
        // A source load given no credential asks this element's store, by source and origin.
        attachCredentials(session.data, (source, origin, slot) => this.credentials.lookup(source, origin, slot));
        this.#unwatchHistory ??= session.on("history:changed", ({ reason }) => {
            if (reason === "undo" || reason === "redo" || reason === "restore") {
                this.#loadedPair = undefined;
            }

            this.#mirrorHistoryChange(reason);
        });

        if (carried !== undefined) {
            this.#redeclare(carried);
        }
    }

    /**
     * Gives the new graph of an element inserted again after its shutdown what the page declared
     * on the old one, as the first update does for a new element: assigned as setup, so none of it
     * is an undoable step, then initialized and drawn.
     * @param carried - Every reactive property's value, read off the old graph.
     */
    #redeclare(carried: Map<string, unknown>): void {
        this.#carried = undefined;
        // The records are the data as it stood, edits included, so the source they came from is
        // not fetched again.
        const records = carried.get("nodeData") !== undefined || carried.get("edgeData") !== undefined;
        // The settings first, so records are read with the id paths and the rest they were read with.
        const data = new Set(["nodeData", "edgeData"]);
        const order = [...carried].sort(([a], [b]) => Number(data.has(a)) - Number(data.has(b)));
        this.#settingUp = true;
        for (const [name, value] of order) {
            const source = name === "dataSource" || name === "dataSourceConfig";
            if (!(records && source) && !sameValue(value, Reflect.get(this, name))) {
                Reflect.set(this, name, value);
            }
        }
        this.#settingUp = false;
        for (const [name, value] of this.#heldTimeFields) {
            this.#setTimeField(name, value);
        }
        this.#heldTimeFields.clear();
        this.#releaseUrlPair?.();
        void this.asyncFirstUpdated();
    }

    /**
     * Called after the first update of the element. Initializes async graph setup.
     * @param changedProperties - Map of changed property names to their previous values
     */
    firstUpdated(changedProperties: Map<string, unknown>): void {
        // What the page declared is in: data assigned from here on is the reader's, and undoable.
        this.#settingUp = false;
        super.firstUpdated(changedProperties);
        // Every attribute the page declared is in, so this is when the session settles its features.
        for (const [name, value] of this.#heldTimeFields) {
            this.#setTimeField(name, value);
        }
        this.#heldTimeFields.clear();
        this.#releaseUrlPair?.();
        this.dispatchEvent(
            new CustomEvent("graphty-features", { detail: this.session.features, bubbles: true, composed: true }),
        );

        void this.asyncFirstUpdated();
    }

    /**
     * Performs async initialization tasks for the graph, including event forwarding and graph initialization.
     */
    async asyncFirstUpdated(): Promise<void> {
        // Forward internal graph events as DOM CustomEvents
        // This allows external code (e.g., React) to listen for any graph event
        // using standard DOM addEventListener (e.g., "style-changed", "graph-settled", etc.)
        //
        // Everything except an element-internal event goes out, so the exclusion is a list rather
        // than a comparison written here: see INTERNAL_EVENT_TYPES in events.ts for why an event
        // belongs on it and how to add one.
        this.#graph.eventManager.onGraphEvent.add((event) => {
            if (!isDomForwardableEvent(event)) {
                return;
            }

            // `error` does not bubble: a bubbling `error` reaches `window`, where every page-wide
            // error handler (window.onerror, error reporters, test runners) takes it for an uncaught
            // exception -- a refusal the caller already caught would be reported as a crash (#8231).
            const bubbles = event.type !== "error";
            this.dispatchEvent(
                new CustomEvent(event.type, {
                    detail: event,
                    bubbles,
                    composed: bubbles,
                }),
            );
            this.#announceSkybox(event);
        });

        // Node events reach the DOM too, and under a prefixed name with a reduced detail.
        //
        // They used to reach nobody at all: the node observable was private, the element forwarded
        // only the graph observable, and `addListener` had no case for a click, a hover or a drag
        // -- so four events the guide documents were emitted into a closed room. They cannot be
        // forwarded verbatim the way graph events are, because the internal event carries a live
        // `Node`; `nodeEventDetail` reduces each one to ids and numbers a listener can clone.
        this.#graph.eventManager.onNodeEvent.add((event) => {
            const name = NODE_EVENT_DOM_NAMES[event.type];
            const detail = nodeEventDetail(event);

            if (name === undefined || detail === null) {
                return;
            }

            this.dispatchEvent(
                new CustomEvent(name, {
                    detail,
                    bubbles: true,
                    composed: true,
                }),
            );
        });
        this.#graph.eventManager.onEdgeEvent.add((event) => {
            if (event.type === "edge-click") {
                const detail: EdgeEventDetail = {
                    edgeId: event.edgeId,
                    source: event.source,
                    target: event.target,
                    button: event.button,
                    modifiers: event.modifiers,
                };
                this.dispatchEvent(new CustomEvent("graphty-edge-click", { detail, bubbles: true, composed: true }));
                return;
            }

            if (event.type !== "edge-hover") {
                return;
            }

            const detail: EdgeEventDetail = {
                edgeId: event.edgeId,
                ...(event.tooltip === undefined ? {} : { tooltip: event.tooltip }),
            };
            this.dispatchEvent(new CustomEvent("graphty-edge-hover", { detail, bubbles: true, composed: true }));
        });

        // Note: Property setters now forward to Graph methods automatically,
        // so we don't need to check changedProperties here. The setters have
        // already been called by the time we reach this lifecycle method.

        // Initialize the graph (only needs to happen once). A failed init is reported by the
        // `graph-error` event Graph.init emits; nothing holds this promise, so rethrowing it here
        // would only add an unhandled rejection.
        try {
            await this.#graph.init();
        } catch {
            return;
        }

        // Wait for first render frame to ensure graph is visible
        await new Promise((resolve) =>
            requestAnimationFrame(() => {
                requestAnimationFrame(resolve);
            }),
        );

        // Through the graph, like every other resize, so a size that changed since the first
        // frame is drawn at once. Resizing the engine directly cleared the canvas with nothing
        // drawn: a box resized in these two frames reached the ResizeObserver already at its new
        // size, which then saw nothing to draw, and the page painted an empty canvas (#4122).
        this.#graph.resize();
    }

    /**
     * Words the drawing's accessible description from its facts, which a screen reader reads
     * after the canvas's name (the host's `aria-label`). Called again whenever the data, the
     * styling or the selection changes. Unset (the default), the canvas has no description: the
     * words are the page's, in the page's language.
     * @since 3.40.0
     * @example
     * ```ts
     * element.setAttribute("aria-label", "Florentine families");
     * element.accessibleDescription = ({ nodes, edges, legend }) =>
     *     `${nodes} families, ${edges} marriages. ` + legend.map((block) => block.field?.technicalName ?? "").join(", ");
     * ```
     * @returns The wording function, or undefined
     */
    @property({ attribute: false })
    get accessibleDescription(): ((facts: AccessibleGraphFacts) => string) | undefined {
        return this.#accessibleDescription;
    }
    /**
     * Sets the wording function and words the description again.
     */
    set accessibleDescription(value: ((facts: AccessibleGraphFacts) => string) | undefined) {
        const oldValue = this.#accessibleDescription;
        this.#accessibleDescription = value;
        if (this.#wired) {
            this.#screenReader.refresh();
        }

        this.requestUpdate("accessibleDescription", oldValue);
    }

    /**
     * Words what a screen reader announces when the selection changes, from a code and its facts
     * (the selected nodes by name, and a single selected node's neighbors). Unset (the default),
     * the announcement is the selected nodes' names, separated by commas, and nothing once the
     * selection is cleared.
     * @since 3.40.0
     * @example
     * ```ts
     * element.accessibleAnnouncement = ({ params }) =>
     *     params.count === 1
     *         ? `${params.nodes[0].name}, ${params.neighborCount} neighbors: ${params.neighbors.map((n) => n.name).join(", ")}`
     *         : `${params.count} selected`;
     * ```
     * @returns The wording function, or undefined
     */
    @property({ attribute: false })
    get accessibleAnnouncement(): ((announcement: AccessibleAnnouncement) => string) | undefined {
        return this.#accessibleAnnouncement;
    }
    /**
     * Sets the announcement's wording function.
     */
    set accessibleAnnouncement(value: ((announcement: AccessibleAnnouncement) => string) | undefined) {
        const oldValue = this.#accessibleAnnouncement;
        this.#accessibleAnnouncement = value;
        this.requestUpdate("accessibleAnnouncement", oldValue);
    }

    /**
     * Whether an off-screen list of the visible nodes, by name, follows the canvas for keyboard
     * and screen reader users: one Tab stop, Up and Down (Home, End) move through the nodes, and
     * Enter or Space selects the one reached. Off by default. The list is named by the host's
     * `aria-label` and is never drawn; a page that wants it seen styles `::part(node-list)`.
     * @since 3.40.0
     * @example
     * ```html
     * <graphty-element aria-label="Florentine families" accessible-node-list></graphty-element>
     * ```
     * @returns True when the list is there
     */
    @property({ attribute: "accessible-node-list", type: Boolean })
    get accessibleNodeList(): boolean {
        return this.#accessibleNodeList;
    }
    /**
     * Adds or removes the node list.
     */
    set accessibleNodeList(value: boolean) {
        const oldValue = this.#accessibleNodeList;
        this.#accessibleNodeList = value;
        this.#screenReader.setList(value, this.#wired ? this.renderRoot : undefined);
        this.requestUpdate("accessibleNodeList", oldValue);
    }

    /** Whether the legend is shown; see {@link Graphty.legend}. */
    #legendOn = false;
    /** The corner it sits in; see {@link Graphty.legendPosition}. */
    #legendCorner: ScreenshotLegendPosition = "top-left";
    /** Its accessible name; see {@link Graphty.legendLabel}. */
    #legendName: string | undefined;
    /** The legend overlay, built on first use. */
    #legendDrawn: LegendOverlay | undefined;

    /**
     * The legend overlay, built on first use.
     * @returns The overlay.
     */
    get #legendView(): LegendOverlay {
        if (this.#legendDrawn === undefined) {
            this.#legendDrawn = new LegendOverlay({
                legend: () => this.#graph.getSession().styles.legend(),
                onDerived: (listener) => this.#graph.getSession().on("project:derived", listener),
            });
            this.#legendDrawn.setPosition(this.#legendCorner);
            this.#legendDrawn.setLabel(this.#legendName);
        }

        return this.#legendDrawn;
    }

    /**
     * Whether a legend is drawn over the graph: a key for every style layer that binds a value,
     * read from `session.styles.legend()` -- a row with a color chip per category, or a color ramp
     * between the ends of a continuous domain. It follows every change to the layers and the data,
     * and hides while no layer binds a value. Every word in it is the data's: the field's name,
     * the values and the names readers gave them.
     * @remarks
     * A preference of this view, not part of the project: switching it records no undo step. Off
     * by default. It is HTML in the shadow root, exposed as `::part(legend)`, so a screen reader
     * reads its sections and rows; set its size, border, background and color from the page (its
     * sizes are in `em`, so `font-size` scales the whole key). The corner is
     * {@link Graphty.legendPosition}. A screenshot draws the same key with
     * `captureScreenshot({ legend: { position: element.legendPosition } })`. To draw a legend of
     * your own instead, read `session.styles.legend()` on the session's `project:derived` event.
     * @since 3.40.0
     * @example
     * ```html
     * <graphty-element legend legend-position="bottom-left"></graphty-element>
     * <style>
     *     graphty-element::part(legend) { font-size: 14px; max-width: 240px; }
     * </style>
     * ```
     * @returns True when the legend is shown
     */
    @property({ attribute: "legend", type: Boolean, reflect: true })
    get legend(): boolean {
        return this.#legendOn;
    }
    /**
     * Shows or hides the legend.
     */
    set legend(value: boolean) {
        const oldValue = this.#legendOn;
        this.#legendOn = value;
        if (!value) {
            this.#legendDrawn?.disconnect();
        } else if (this.#wired) {
            this.#legendView.connect(this.renderRoot);
        }

        this.requestUpdate("legend", oldValue);
    }

    /**
     * The corner of the graph the legend sits in: `"top-left"` (the default), `"top-right"`,
     * `"bottom-left"` or `"bottom-right"`.
     * @since 3.40.0
     * @example
     * ```html
     * <graphty-element legend legend-position="top-right"></graphty-element>
     * ```
     * @returns The corner
     */
    @property({ attribute: "legend-position" })
    get legendPosition(): ScreenshotLegendPosition {
        return this.#legendCorner;
    }
    /**
     * Moves the legend to another corner.
     */
    set legendPosition(value: ScreenshotLegendPosition) {
        const oldValue = this.#legendCorner;
        this.#legendCorner = value;
        this.#legendDrawn?.setPosition(value);
        this.requestUpdate("legendPosition", oldValue);
    }

    /**
     * The legend's accessible name, which a screen reader announces, in the page's own words.
     * Unset by default: the legend then has no name of its own, and each field in it is still
     * named by the field's name.
     * @since 3.40.0
     * @example
     * ```html
     * <graphty-element legend legend-label="Leyenda"></graphty-element>
     * ```
     * @returns The name
     */
    @property({ attribute: "legend-label" })
    get legendLabel(): string | undefined {
        return this.#legendName;
    }
    /**
     * Sets the legend's accessible name.
     */
    set legendLabel(value: string | undefined) {
        const oldValue = this.#legendName;
        // Removing the attribute sets null: that is no name, as unset is.
        this.#legendName = value ?? undefined;
        this.#legendDrawn?.setLabel(this.#legendName);
        this.requestUpdate("legendLabel", oldValue);
    }

    /**
     * The facts a description of the drawing is phrased from, as numbers, the legend and the
     * selection: what {@link Graphty.accessibleDescription} receives, for a page that words the
     * drawing somewhere of its own.
     * @since 3.40.0
     * @example
     * ```ts
     * const { nodes, edges, selection } = element.accessibleFacts();
     * summary.textContent = `${nodes} nodes, ${edges} edges, ${selection.count} selected`;
     * ```
     * @returns The facts now
     */
    accessibleFacts(): AccessibleGraphFacts {
        return graphFacts(this.#graph.getSession());
    }

    /**
     * The graph container element. Lit never renders it: `connectedCallback` places it in the
     * shadow root before the first update, and `update` leaves it there (see there).
     * @returns The graph container element
     */
    render(): Element {
        return this.#element;
    }

    /**
     * Applies property changes without Lit's template render. The graph container is already in
     * the shadow root (`connectedCallback`); Lit rendering it would move it on the first update,
     * and moving a node takes focus off whatever inside it had focus, so a page that focused the
     * drawing as it mounted the element lost that focus to the page.
     * @param changedProperties - The properties that changed.
     */
    protected override update(changedProperties: PropertyValues): void {
        // ReactiveElement's update, the one LitElement's wraps: it records the update and reflects
        // attributes, and renders nothing. Read by name, since it is protected on the base class.
        const reactiveUpdate: unknown = Reflect.get(ReactiveElement.prototype, "update");
        if (typeof reactiveUpdate === "function") {
            Reflect.apply(reactiveUpdate, this, [changedProperties]);
        }
    }

    /**
     * Listen for an event. The unprefixed graph events the element forwards (`style-changed`,
     * `data-loaded`, `error` and the rest of {@link GraphtyForwardedEventMap}) reach the listener
     * as a `CustomEvent` with a typed `detail`; the `graphty-*` events are typed through
     * `HTMLElementEventMap`, and every other name behaves as on any element.
     * @param type - The event name.
     * @param listener - What to call.
     * @param options - As for any element.
     */
    override addEventListener<K extends keyof GraphtyForwardedEventMap>(
        type: K,
        listener: (this: Graphty, ev: GraphtyForwardedEventMap[K]) => unknown,
        options?: boolean | AddEventListenerOptions,
    ): void;
    /**
     * An event of `HTMLElementEventMap`, typed as on any element, `graphty-*` events included.
     * @param type - The event name.
     * @param listener - The listener.
     * @param options - As for any element.
     */
    override addEventListener<K extends keyof HTMLElementEventMap>(
        type: K,
        listener: (this: HTMLElement, ev: HTMLElementEventMap[K]) => unknown,
        options?: boolean | AddEventListenerOptions,
    ): void;
    /**
     * Any other event name, as on any element.
     * @param type - The event name.
     * @param listener - The listener.
     * @param options - As for any element.
     */
    override addEventListener(
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
    ): void;
    /**
     * Hands every overload to the element's own `EventTarget`.
     * @param type - The event name.
     * @param listener - The listener.
     * @param options - As for any element.
     */
    override addEventListener(
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
    ): void {
        super.addEventListener(type, listener, options);
    }

    /**
     * Stop listening for an event, typed the same way as {@link Graphty.addEventListener}.
     * @param type - The event name.
     * @param listener - The listener that was added.
     * @param options - As for any element.
     */
    override removeEventListener<K extends keyof GraphtyForwardedEventMap>(
        type: K,
        listener: (this: Graphty, ev: GraphtyForwardedEventMap[K]) => unknown,
        options?: boolean | EventListenerOptions,
    ): void;
    /**
     * An event of `HTMLElementEventMap`, typed as on any element, `graphty-*` events included.
     * @param type - The event name.
     * @param listener - The listener.
     * @param options - As for any element.
     */
    override removeEventListener<K extends keyof HTMLElementEventMap>(
        type: K,
        listener: (this: HTMLElement, ev: HTMLElementEventMap[K]) => unknown,
        options?: boolean | EventListenerOptions,
    ): void;
    /**
     * Any other event name, as on any element.
     * @param type - The event name.
     * @param listener - The listener.
     * @param options - As for any element.
     */
    override removeEventListener(
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | EventListenerOptions,
    ): void;
    /**
     * Hands every overload to the element's own `EventTarget`.
     * @param type - The event name.
     * @param listener - The listener.
     * @param options - As for any element.
     */
    override removeEventListener(
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | EventListenerOptions,
    ): void {
        super.removeEventListener(type, listener, options);
    }

    /**
     * Called when the element is removed from the DOM. Shuts the graph down unless the element is
     * back in a document by the next microtask.
     *
     * A portal or a layout change moves an element by removing it and inserting it again in the
     * same task, and a web component must survive that: the reader keeps the graph, its undo
     * history and the camera (#3599). So the shutdown waits one microtask -- long enough for any
     * move made in one go, short enough that an element really removed still frees its engine
     * and GPU resources before the page's next task, and deterministic in a hidden tab, where an
     * animation frame would never come.
     */
    disconnectedCallback(): void {
        super.disconnectedCallback();
        queueMicrotask(() => {
            if (!this.isConnected && this.#wired) {
                this.#shutDown();
            }
        });
    }

    /**
     * Releases everything the connect path wired and shuts the graph down for good. What the page
     * declared is kept, so the element can build a new graph if it is inserted again.
     */
    #shutDown(): void {
        this.#wired = false;
        this.#unwatchInputKind?.();
        this.#unwatchInputKind = null;
        this.#carried = new Map(
            [...Graphty.elementProperties.keys()].map((name) => [String(name), Reflect.get(this, name) as unknown]),
        );
        // Disconnect the resize observer
        if (this.#resizeObserver) {
            this.#resizeObserver.disconnect();
            this.#resizeObserver = null;
        }

        this.#unwatchRuns?.();
        this.#unwatchRuns = null;
        this.#unwatchSelection?.();
        this.#unwatchSelection = null;
        this.#unwatchVisibility?.();
        this.#unwatchVisibility = null;
        this.#screenReader.disconnect();
        this.#legendDrawn?.disconnect();
        this.#unwatchHistory?.();
        this.#unwatchHistory = null;
        this.#unwatchProjectStatus?.();
        this.#unwatchProjectStatus = null;
        this.#unwatchSource?.();
        this.#unwatchSource = null;
        this.#unwatchSourceLoaded?.();
        this.#unwatchSourceLoaded = null;
        this.#unwatchNotes?.();
        this.#unwatchNotes = null;
        this.#unwatchModels?.();
        this.#unwatchModels = null;
        this.#unwatchProgress?.();
        this.#unwatchProgress = null;
        this.#unwatchShaders?.();
        this.#unwatchShaders = null;

        // The final autosave write is built now, while the session is still alive; only its
        // commit finishes after the shutdown below.
        clearTimeout(this.#autosaveTimer);
        this.#autosaveControl.depart();

        this.#graph.shutdown();

        // Inserted again, the element starts autosave and loads its declaration afresh, as a new
        // element would: a departed autosave and the old graph's loads say nothing about the new.
        this.#autosaveTimer = undefined;
        this.#autosaveControl = this.#newAutosave();
        this.#capabilitiesMirrored = false;
        this.#loadedPair = undefined;
        this.#assigned = {};
        this.#rowRecords = null;
    }

    /**
     * A new autosave for this element.
     * @returns It, off until the `autosave` attribute or property turns it on.
     */
    #newAutosave(): ElementAutosave {
        return new ElementAutosave((type, detail) => {
            this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
        });
    }

    /** Autosave for this element: off until the `autosave` attribute or property turns it on. */
    #autosaveControl = this.#newAutosave();
    #autosaveTimer: ReturnType<typeof setTimeout> | undefined;
    #autosaveValue: string | null = null;
    #featuresValue: readonly string[] | undefined;

    /**
     * The experiments to switch on, space separated (`features="file-styles source-steps"`); `all`
     * switches on every one this build declares. Absent takes the page default
     * (`setDefaultFeatures`). Read once, when the element first renders; see `enabledFeatures`.
     * Features marked `@experimental` may change or disappear in a minor release.
     * @returns The ids as set, or `undefined` when none were.
     * @since 3.31.0
     * @example
     * ```html
     * <graphty-element features="location-map"></graphty-element>
     * ```
     */
    @property({ attribute: "features" })
    get features(): readonly string[] | undefined {
        return this.#featuresValue;
    }
    /**
     * Sets the ids: an array, or a space-separated string as the attribute carries them.
     */
    set features(value: readonly string[] | string | null | undefined) {
        const oldValue = this.#featuresValue;
        if (typeof value === "string") {
            this.#featuresValue = value.split(/\s+/).filter((id) => id !== "");
        } else {
            // A copy, so the caller changing its array afterwards does not change what was set.
            this.#featuresValue = value === null || value === undefined ? undefined : Object.freeze([...value]);
        }
        this.requestUpdate("features", oldValue);
    }

    /**
     * What the element switched on, and the requested ids this build does not know. The same
     * object the `graphty-features` event carries.
     * @returns The enabled and unknown ids.
     * @since 3.31.0
     */
    get enabledFeatures(): EnabledFeatures {
        return this.session.features;
    }

    /**
     * The attributes refused because their experiment is off, one fact per attribute:
     * `{ code: "E_FEATURE_OFF", params: { feature, key } }`, where `key` names the property. Complete
     * by the time `graphty-features` fires for what was set before the first render.
     * @returns The refusals.
     */
    get refusedFeatures(): readonly CodedFact<"E_FEATURE_OFF">[] {
        return [...this.#refusedFeatures.values()];
    }
    #autosaveRestoreValue: "auto" | "manual" = "auto";
    #autosaveOptionsValue: Partial<AutosaveOptions> = {};
    /** Page-supplied loads, one after another, after the restore. */
    #pageGate: Promise<unknown> = Promise.resolve();
    /** How many steps on the page gate have not run yet; see `#gateStep`. */
    #gateSteps = 0;
    /** A data-source pair is waiting its turn on the gate. */
    #pairQueued = false;
    /** Rows assigned whose step has not been built yet, which a write in the same task joins. */
    #rowWrite: RowWrite | undefined;
    /** The last page-supplied load of each kind, run again by `autosaver.discard()`. */
    readonly #pageLoads = new Map<string, { readonly source: PageSource; readonly load: () => Promise<void> }>();

    /**
     * Keep the reader's work in this browser as it changes, and bring it back after a reload, a
     * closed tab, a discarded tab or a crash. Present means on; a string value is the key (a
     * namespaced one, such as `acme.org-chart`, since the key is shared across the whole site). A
     * bare `autosave` keys by the page's address and the element's `id`.
     *
     * Off by default. Read in the task after the element connects; `autosaveOptions.key` wins
     * over it. See the autosave guide.
     * @returns The key, `""` for a bare attribute, or null when autosave is off.
     * @since 3.29.0
     * @example
     * ```html
     * <graphty-element autosave="acme.org-chart"></graphty-element>
     * ```
     */
    @property({ attribute: "autosave" })
    get autosave(): string | null {
        return this.#autosaveValue;
    }
    /**
     * Turns autosave on (a key, `""` or `true`) or off (`null`, `false`).
     */
    set autosave(value: string | boolean | null | undefined) {
        const oldValue = this.#autosaveValue;
        if (value === true) {
            this.#autosaveValue = "";
        } else if (typeof value === "string") {
            this.#autosaveValue = value;
        } else {
            this.#autosaveValue = null;
        }

        this.requestUpdate("autosave", oldValue);
    }

    /**
     * Whether autosave restores this tab's work by itself on load (`"auto"`, the default) or only
     * reports it with `graphty-autosave-available` (`"manual"`), for the page to call
     * `autosaver.restore(id)`.
     * @returns The mode.
     * @since 3.29.0
     */
    @property({ attribute: "autosave-restore" })
    get autosaveRestore(): "auto" | "manual" {
        return this.#autosaveRestoreValue;
    }
    /**
     * Sets the restore mode; anything but `"manual"` is `"auto"`.
     */
    set autosaveRestore(value: "auto" | "manual" | null | undefined) {
        const oldValue = this.#autosaveRestoreValue;
        this.#autosaveRestoreValue = value === "manual" ? "manual" : "auto";
        this.requestUpdate("autosaveRestore", oldValue);
    }

    /**
     * How autosave writes: its key, schedule, retention, the unload guard, persistent storage and
     * the store. Read when autosave starts (the guard, when it is first needed).
     * @returns The options as set.
     * @since 3.29.0
     */
    @property({ attribute: false })
    get autosaveOptions(): Partial<AutosaveOptions> {
        return this.#autosaveOptionsValue;
    }
    /**
     * Sets the options.
     */
    set autosaveOptions(value: Partial<AutosaveOptions> | null | undefined) {
        const oldValue = this.#autosaveOptionsValue;
        this.#autosaveOptionsValue = value ?? {};
        this.requestUpdate("autosaveOptions", oldValue);
    }

    /**
     * Autosave's state and its saved entries: `status`, `ready`, `restored`, `flush()`, `list()`,
     * `restore(id)`, `remove(id)`, `removeAll()`, `discard()`, `stash()`, `stashed()` and
     * `requestPersistence()`. Present whether autosave is on or not; off, its status is `"off"`
     * and `ready` resolves null.
     * @returns The API.
     * @since 3.29.0
     */
    get autosaver(): AutosaveApi {
        return this.#autosaveControl.api;
    }

    /**
     * Whether autosave is on: the property, or the attribute for an assignment that reaches the
     * element before the attribute's own callback has run.
     * @returns True when on.
     */
    #autosaveOn(): boolean {
        return this.#autosaveValue !== null || this.hasAttribute("autosave");
    }

    /**
     * Whether this element autosaves under a bare attribute and has no `id`, so its key is the
     * page's address alone.
     * @returns True when it does.
     */
    #bareWithoutId(): boolean {
        return (
            this.#autosaveOn() &&
            (this.#autosaveValue ?? this.getAttribute("autosave") ?? "") === "" &&
            (this.#autosaveOptionsValue.key ?? "") === "" &&
            this.id === ""
        );
    }

    /**
     * Run a load the page supplied (declared attributes, assigned rows). With autosave on it waits
     * for the restore and goes through it, which skips a load of the data the restored work was
     * built from; off, it runs now, as it always has.
     * @param source - What it came from.
     * @param apply - Runs it; `setup` says whether the page declared it before the first update.
     */
    #pageLoad(source: PageSource, apply: (setup: boolean) => Promise<void>): void {
        const setup = this.#settingUp;
        if (!this.#autosaveOn()) {
            void apply(setup);
            return;
        }

        const load = (): Promise<void> => apply(setup);
        this.#pageLoads.set(sourceSlot(source), { source, load });
        this.#pageGate = this.#pageGate
            .then(() => this.#autosaveControl.ready)
            .then(() => this.#autosaveControl.admit(source, load))
            .catch(() => undefined)
            .finally(this.#gateStep());
    }

    /**
     * A data call waits while autosave decides its restore, and after the page's own loads.
     * Nothing to wait for returns undefined, so a call that does not wait keeps its place in line.
     * @returns Settles when the call may run, or undefined when it may run now.
     */
    #afterRestore(): Promise<void> | undefined {
        if (!this.#autosaveOn() || !this.#autosaveControl.holding) {
            return undefined;
        }

        return this.#autosaveControl.ready.then(() => this.#pageGate).then(() => undefined);
    }

    /**
     * Count one more step on the page gate until it has run, so the graph's record of pending work
     * can ask `#pageLoadsHeld` without waiting.
     * @returns Called once the step has run.
     */
    #gateStep(): () => void {
        this.#gateSteps++;
        return () => {
            this.#gateSteps--;
        };
    }

    /**
     * Whether page loads are held: autosave has not decided its restore, or a load held behind it
     * has not run its turn yet. What `#pageLoadsQueued` waits for, asked now.
     * @returns True while the settle waits wait for page loads to reach the queue.
     */
    #pageLoadsHeld(): boolean {
        return this.#autosaveOn() && this.isConnected && (this.#autosaveControl.holding || this.#gateSteps > 0);
    }

    /**
     * Settles once the restore is decided and every page load held behind it has run its turn,
     * so its work is on the graph's queue; a page load added meanwhile is waited for too.
     */
    async #pageLoadsQueued(): Promise<void> {
        // Not connected, autosave never starts and nothing held runs: there is nothing to wait for.
        if (!this.#autosaveOn() || !this.isConnected) {
            return;
        }

        let gate: Promise<unknown>;
        do {
            gate = this.#pageGate;
            await this.#autosaveControl.ready;
            await gate;
        } while (gate !== this.#pageGate);
    }

    /** Start autosave, in the task after connecting: resolve the key, then restore. */
    async #startAutosave(): Promise<void> {
        if (!this.isConnected || !this.#autosaveOn()) {
            this.#autosaveControl.off();
            return;
        }

        const graphs = [...document.querySelectorAll("graphty-element")];
        const key = resolveAutosaveKey({
            optionKey: this.#autosaveOptionsValue.key,
            attribute: this.#autosaveValue ?? this.getAttribute("autosave") ?? "",
            id: this.id,
            location: `${location.pathname}${location.search}${location.hash}`,
            bareWithoutId: graphs.filter((each) => each instanceof Graphty && each.#bareWithoutId()).length,
        });
        const session = this.#graph.getSession();
        let pristine: string | undefined;
        try {
            // What a fresh element holds before any data: `discard()` goes back to it.
            pristine = (await session.project.save({ markSaved: false })).text;
        } catch {
            pristine = undefined;
        }

        const skip = new Set([
            "autosave",
            "autosave-restore",
            "node-data",
            "edge-data",
            "data-source",
            "data-source-config",
            "id",
            "class",
            "style",
        ]);
        const pageConfig = Object.fromEntries(
            [...this.attributes].filter((each) => !skip.has(each.name)).map((each) => [each.name, each.value]),
        );
        await this.#autosaveControl.start({
            session,
            key,
            options: this.#autosaveOptionsValue,
            restore: this.#autosaveRestoreValue,
            pageConfig,
            camera: {
                get: () => this.#graph.getCameraState(),
                set: (state) => this.#graph.setCameraState(state, { animate: false }),
                tour: () => this.#graph.tourPlace(),
                resumeTour: (name, stop) => this.#graph.resumeTour(name, stop),
            },
            reloadPage: async () => {
                if (pristine !== undefined) {
                    await session.project.open(pristine, { discard: true });
                }

                for (const { source, load } of this.#pageLoads.values()) {
                    await this.#autosaveControl.admit(source, load);
                }
            },
        });
    }

    // Private backing fields for reactive properties
    #startingCameraDistance?: number;
    #xr?: PartialXRConfig;

    /**
     * A project setting: the value as it was set on this element, or the value in effect when it
     * has not been set. The project settings live in the session's `config` slice, so undo and redo
     * move what these properties read. Assigning a setting its default records no step and leaves
     * the key unset, so the value in effect is what makes that assignment read back.
     * @param path - The setting's key, such as `data.knownFields.nodeIdPath`.
     * @returns The value as it was set, else the value in effect (undefined for a setting whose
     *     default is null, such as the edge endpoint paths).
     */
    #setting(path: string): unknown {
        const session = this.#graph.getSession();
        const { config } = dispatcherOf(session).state;
        if (config.has(path)) {
            return config.get(path);
        }

        // A setting whose default is null, such as the edge endpoint paths, reads as undefined.
        return (
            path
                .split(".")
                .reduce<unknown>(
                    (at, name) => (at as Readonly<Record<string, unknown>> | undefined)?.[name],
                    session.config,
                ) ?? undefined
        );
    }

    /**
     * Change project settings as one step, reporting a refusal rather than throwing it: these
     * setters are reached from `attributeChangedCallback`, where a throw escapes as an unhandled
     * rejection that reaches nobody.
     * @param name - The property, for the report and for Lit.
     * @param oldValue - What the property read before, for Lit.
     * @param values - The settings.
     */
    #setSetting(name: string, oldValue: unknown, values: ProjectConfigPatch): void {
        this.#graph
            .getSession()
            .config.set(values)
            .catch((error: unknown) => {
                elementLogger.error(`${name} was refused. Keeping the one already set.`, asError(error));
            });
        this.requestUpdate(name, oldValue);
    }

    /**
     * Set one known field of the data configuration. Null, empty or undefined returns it to its
     * default.
     * @param name - The field, which is also the property's name.
     * @param value - The value.
     */
    #setKnownField(name: string, value: string | number | null | undefined): void {
        const oldValue = this.#setting(`data.knownFields.${name}`);
        this.#setSetting(name, oldValue, {
            data: { knownFields: { [name]: value === null || value === "" ? undefined : value } },
        });
    }

    /** What {@link Graphty.refusedFeatures} reports, by property, so setting one again adds nothing. */
    readonly #refusedFeatures = new Map<string, CodedFact<"E_FEATURE_OFF">>();
    /** The time attributes set before the first render, when the experiments are not settled yet. */
    readonly #heldTimeFields = new Map<string, string | undefined>();

    /**
     * A time attribute as set: held until the first render, else the setting in effect.
     * @param name - The field, which is also the property's name.
     * @returns The value.
     */
    #timeField(name: string): string | undefined {
        return this.#heldTimeFields.has(name)
            ? this.#heldTimeFields.get(name)
            : (this.#setting(`data.knownFields.${name}`) as string | undefined);
    }

    /**
     * Set one of the timeline's attributes; before the first render it waits for the session.
     * @param name - The field, which is also the property's name.
     * @param value - The value.
     */
    #setTimeField(name: string, value: string | undefined): void {
        if (this.#settingUp) {
            this.#heldTimeFields.set(name, value);
        } else {
            this.#setKnownField(name, value);
        }
    }

    /**
     * Array of node data objects to visualize.
     * @remarks
     * Setting this property REPLACES all existing nodes: a node whose id is
     * not in the new array is removed, with the edges attached to it. For
     * incremental updates, use the `addNodes()` method instead.
     *
     * Each node object should have an ID field (default: "id"). Additional
     * properties can be used in style selectors and accessed via `node.data`.
     * @since 1.0.0
     * @see {@link edgeData} for edge data
     * @see {@link https://graphty.app/storybook/graphty-element/?path=/story/graphty--graphty | Basic Examples}
     * @example HTML attribute (JSON string)
     * ```html
     * <graphty-element
     *   node-data='[{"id": "1", "label": "Node 1"}, {"id": "2", "label": "Node 2"}]'>
     * </graphty-element>
     * ```
     * @example JavaScript property
     * ```typescript
     * const element = document.querySelector('graphty-element');
     * element.nodeData = [
     *   { id: 'a', label: 'Node A', category: 'primary' },
     *   { id: 'b', label: 'Node B', category: 'secondary' }
     * ];
     * ```
     * @returns Array of node data objects or undefined if not set
     */
    @property({
        /*
         * A JSON converter, because the documented HTML form above is a JSON array and Lit's
         * default converter hands a setter the raw attribute TEXT. Without this the setter
         * received a string, `Array.isArray` was false, and every row was dropped with no error
         * -- so the element's own getting-started example drew an empty graph. The same reason
         * the `background` property below carries one.
         */
        attribute: "node-data",
        converter: {
            fromAttribute: (value: string | null): Record<string, unknown>[] | undefined => {
                if (value === null) {
                    return undefined;
                }

                let parsed: unknown;
                try {
                    parsed = JSON.parse(value);
                } catch {
                    elementLogger.error(
                        `the node-data attribute must be a JSON array, not ` +
                            `"${value}". Keeping the nodes already set.`,
                    );

                    return undefined;
                }

                if (!Array.isArray(parsed)) {
                    elementLogger.error(
                        `the node-data attribute must be a JSON ARRAY of records. ` + `Keeping the nodes already set.`,
                    );

                    return undefined;
                }

                return parsed as Record<string, unknown>[];
            },
            toAttribute: (value: Record<string, unknown>[] | undefined): string | null =>
                value === undefined ? null : JSON.stringify(value),
        },
    })
    get nodeData(): Record<string, unknown>[] | undefined {
        const records = this.#records("node");
        return records.length === 0 ? undefined : (records as Record<string, unknown>[]);
    }
    /**
     * Replaces the graph's nodes with these, as one undoable step: a node the array names again
     * keeps its row, its position and its edges and takes its new record, and one it no longer
     * names goes, with its edges.
     */
    set nodeData(value: Record<string, unknown>[] | undefined) {
        const oldValue = this.nodeData;
        if (value && Array.isArray(value)) {
            const { nodeIdPath } = this.#graph.getStyles().config.data.knownFields;
            this.#pageLoad({ kind: "rows", nodes: value }, (setup) =>
                this.#replaceRows({ nodes: value, nodeIdPath }, setup),
            );
        }

        this.requestUpdate("nodeData", oldValue);
    }

    /**
     * Array of edge data objects defining connections between nodes.
     * @remarks
     * Setting this property REPLACES all existing edges. For incremental
     * updates, use the `graph.addEdges()` method instead.
     *
     * Each edge object should have source and target fields (default: "source", "target").
     * Additional properties can be used for styling (e.g., weight, label).
     * @since 1.0.0
     * @see {@link nodeData} for node data
     * @see {@link edgeSrcIdPath} to customize source field
     * @see {@link edgeDstIdPath} to customize target field
     * @example HTML attribute
     * ```html
     * <graphty-element
     *   edge-data='[{"source": "1", "target": "2"}, {"source": "2", "target": "3"}]'>
     * </graphty-element>
     * ```
     * @example JavaScript property
     * ```typescript
     * element.edgeData = [
     *   { source: 'a', target: 'b', weight: 1.5 },
     *   { source: 'b', target: 'c', weight: 2.0 }
     * ];
     * ```
     * @returns Array of edge data objects or undefined if not set
     */
    @property({
        /*
         * A JSON converter, because the documented HTML form above is a JSON array and Lit's
         * default converter hands a setter the raw attribute TEXT. Without this the setter
         * received a string, `Array.isArray` was false, and every row was dropped with no error
         * -- so the element's own getting-started example drew an empty graph. The same reason
         * the `background` property below carries one.
         */
        attribute: "edge-data",
        converter: {
            fromAttribute: (value: string | null): Record<string, unknown>[] | undefined => {
                if (value === null) {
                    return undefined;
                }

                let parsed: unknown;
                try {
                    parsed = JSON.parse(value);
                } catch {
                    elementLogger.error(
                        `the edge-data attribute must be a JSON array, not ` +
                            `"${value}". Keeping the edges already set.`,
                    );

                    return undefined;
                }

                if (!Array.isArray(parsed)) {
                    elementLogger.error(
                        `the edge-data attribute must be a JSON ARRAY of records. ` + `Keeping the edges already set.`,
                    );

                    return undefined;
                }

                return parsed as Record<string, unknown>[];
            },
            toAttribute: (value: Record<string, unknown>[] | undefined): string | null =>
                value === undefined ? null : JSON.stringify(value),
        },
    })
    get edgeData(): Record<string, unknown>[] | undefined {
        const records = this.#records("edge");
        return records.length === 0 ? undefined : (records as Record<string, unknown>[]);
    }
    /**
     * Replaces the graph's edges with these, as one undoable step.
     */
    set edgeData(value: Record<string, unknown>[] | undefined) {
        const oldValue = this.edgeData;

        // REPLACE, not append. Two edges between one pair are now two edges, so an additive
        // setter would double every edge each time a host re-assigned the property.
        if (value && Array.isArray(value)) {
            this.#pageLoad({ kind: "rows", edges: value }, (setup) => this.#replaceRows({ edges: value }, setup));
        }

        this.requestUpdate("edgeData", oldValue);
    }

    /**
     * The type of data source (e.g. "json"). See documentation for
     * data sources for more information.
     * @returns Data source type string or undefined if not set
     */
    @property({ attribute: "data-source" })
    get dataSource(): string | undefined {
        return this.#source().type;
    }
    /**
     * Sets the data source type. Loads the graph from it, replacing what the graph held, once the
     * configuration is set too.
     */
    set dataSource(value: string | undefined) {
        const oldValue = this.dataSource;
        if (typeof value === "string" && value !== "") {
            // Once the pair's load is recorded, the graph keeps only a description of its
            // configuration (no `data`, no `file`); the pair this element loaded is the
            // configuration as assigned, so re-assigning the same type re-assigns that pair.
            const loaded = this.#loadedPair;
            const config =
                loaded?.type === value && this.#pairType() === value
                    ? loaded.config
                    : (this.#source().config ?? this.#assigned.config);
            this.#importSource({ type: value, config });
        }

        this.requestUpdate("dataSource", oldValue);
    }

    /**
     * The configuration for the data source. See documentation for
     * data sources for more information.
     * @returns Data source configuration object or undefined if not set
     */
    // `type: Object`: the attribute holds JSON (`data-source-config='{"team":"core"}'`), parsed once.
    @property({ attribute: "data-source-config", type: Object })
    get dataSourceConfig(): Record<string, unknown> | undefined {
        const { config } = this.#source();
        // Reported without the inline text or the file: the graph keeps where it came from, not
        // a second copy of what it holds.
        return config === undefined ? undefined : describeSource({ config }).config;
    }
    /**
     * Sets the data source configuration. Loads the graph from it, replacing what the graph
     * held, once the type is set too.
     */
    set dataSourceConfig(value: Record<string, unknown> | undefined) {
        const oldValue = this.dataSourceConfig;
        if (value !== undefined && value !== null) {
            this.#importSource({ type: this.#pairType() ?? this.#assigned.type, config: value });
        }

        this.requestUpdate("dataSourceConfig", oldValue);
    }

    /**
     * Removes every node and edge, as one undoable step. The data source goes with them, so the
     * next `dataSource` / `dataSourceConfig` assignment loads afresh. A load still in flight is
     * abandoned: it rejects with `E_SUPERSEDED` and adds nothing.
     */
    clearData(): void {
        const oldDataSource = this.dataSource;
        const oldDataSourceConfig = this.dataSourceConfig;

        this.#graph.clearData();
        this.#loadedPair = undefined;
        this.#assigned = {};
        this.#pairNext = undefined;

        this.requestUpdate("dataSource", oldDataSource);
        this.requestUpdate("dataSourceConfig", oldDataSourceConfig);
    }

    /** Until the first update: what is assigned now was declared by the page, and is baseline. */
    #settingUp = true;

    /**
     * The pair the last pair load started with. The same type and the same config object (`===`)
     * again start no load. Forgotten by `clearData` and by a history call, which move the source.
     */
    #loadedPair: { type: string; config: Record<string, unknown> } | undefined;

    /**
     * The pair as last assigned, whether or not its load arrived: the half a later assignment
     * pairs with when a failed load left the graph without a source.
     */
    #assigned: ImportSource = {};

    /** The records `nodeData` and `edgeData` last read, for the graph they were read from. */
    #rowRecords: { token: number; node?: readonly unknown[]; edge?: readonly unknown[] } | null = null;

    /**
     * The graph's records in row order, built once per graph.
     * @param target - Nodes or edges.
     * @returns The records.
     */
    #records(target: "node" | "edge"): readonly unknown[] {
        const session = this.#graph.getSession();
        // A removed element's session is disposed, and Lit can still run an update it had already
        // scheduled -- one that reads this property. The getter answers with nothing then, rather
        // than an unhandled rejection from inside Lit that reaches nobody.
        if (session.status === DISPOSED_STATUS) {
            return [];
        }

        const { graph } = dispatcherOf(session).state;
        if (this.#rowRecords?.token !== graph.token) {
            this.#rowRecords = { token: graph.token };
        }

        this.#rowRecords[target] ??= recordsInRowOrder(graph, session.snapshot(), target);
        return this.#rowRecords[target];
    }

    /**
     * The data source as assigned: the import waiting its turn, or the one the graph was loaded
     * from.
     * @returns The source; empty when neither is set.
     */
    #source(): ImportSource {
        // A pair whose load has not settled -- waiting behind autosave or behind a load asked for
        // earlier that is still reading, or still reading itself -- is not in the graph yet, and
        // may not even be dispatched: the pair as assigned is the one a half assigned now pairs with.
        if (this.#pairQueued || this.#pairLoads > 0 || this.#releaseUrlPair !== undefined) {
            return this.#assigned;
        }

        const dispatcher = dispatcherOf(this.#graph.getSession());
        const pending = dispatcher.pendingCommand(ELEMENT_SOURCE) as { source: ImportSource } | undefined;
        return pending?.source ?? this.#graphSource() ?? {};
    }

    /**
     * The source the graph records.
     * @returns Its description, or undefined when it records none.
     */
    #graphSource(): ImportSource | undefined {
        const { values } = dispatcherOf(this.#graph.getSession()).state.graph;
        return values.get(SOURCE_VALUE) as ImportSource | undefined;
    }

    /**
     * The type a half assigned now pairs with: the source's, but `"url"` for a graph a `"url"` pair
     * loaded, whose source records the format that was found.
     * @returns The type; undefined when none is set.
     */
    #pairType(): string | undefined {
        const source = this.#source();
        return source === this.#urlPairSource ? "url" : source.type;
    }

    /**
     * Load from the pair as it now stands, replacing the graph. Two assignments in one tick
     * coalesce into one load and one step while the first waits its turn.
     * @param source - The pair.
     */
    #importSource(source: ImportSource): void {
        this.#assigned = source;
        if (this.#autosaveOn()) {
            // Autosave decides whether the page's pair replaces restored work, once both halves
            // are in: the pair is read when its turn comes, not as each half is assigned.
            if (!this.#pairQueued) {
                this.#pairQueued = true;
                const setup = this.#settingUp;
                this.#pageGate = this.#pageGate
                    .then(() => this.#autosaveControl.ready)
                    .then(() => {
                        this.#pairQueued = false;
                        const { type, config } = this.#assigned;
                        if (type === undefined || config === undefined) {
                            return undefined;
                        }

                        const pair = { type, config };
                        const load = (): Promise<void> => this.#runImport(pair, setup);
                        const page: PageSource = {
                            kind: "attributes",
                            values: { type, config: JSON.stringify(config) },
                        };
                        this.#pageLoads.set("whole", { source: page, load });
                        this.#pageLoads.delete("nodes");
                        this.#pageLoads.delete("edges");
                        return this.#autosaveControl.admit(page, load);
                    })
                    .catch(() => undefined)
                    .finally(this.#gateStep());
            }

            return;
        }

        void this.#runImport(source, this.#settingUp);
    }

    /**
     * Load from a pair now.
     * @param source - The pair.
     * @param setup - Whether the page declared it before the first update.
     * @returns Settles once the load ran or failed (a failure is reported on the data-loading channel).
     */
    #runImport(source: ImportSource, setup: boolean): Promise<void> {
        const { type, config } = source;
        // The pair already loaded, assigned again by a host that re-renders: no load.
        const last = this.#loadedPair;
        if (type !== undefined && config !== undefined && last?.type === type && last.config === config) {
            return Promise.resolve();
        }

        return this.#settingUp && this.#readsUrl(source) ? this.#holdUrlPair(setup) : this.#joinLoadLine(source, setup);
    }

    /**
     * Whether a pair is a URL for the element to find the format of, rather than a type to look up.
     * @param source - The pair.
     * @returns True for `"url"` with a URL, when no source of any kind is registered under that name.
     */
    #readsUrl(source: ImportSource): boolean {
        return (
            source.type === "url" &&
            typeof source.config?.url === "string" &&
            Graphty.#sourceIdOf("url") === null &&
            !DataSource.getRegisteredTypes().includes("url")
        );
    }

    /**
     * Keep a `"url"` pair out of the load line until the first update, when the element finds the
     * format.
     * @param setup - Whether the page declared it before the first update.
     * @returns Settles once the pair's load ran or failed.
     */
    #holdUrlPair(setup: boolean): Promise<void> {
        this.#heldUrlPair ??= new Promise<void>((resolve) => {
            this.#releaseUrlPair = () => {
                this.#releaseUrlPair = undefined;
                this.#heldUrlPair = undefined;
                const { type, config } = this.#assigned;
                // Nothing to load when clearData dropped the pair, or another type replaced it.
                resolve(
                    type === "url" && config !== undefined ? this.#joinLoadLine({ type, config }, setup) : undefined,
                );
            };
        });
        return this.#heldUrlPair;
    }

    /** The `"url"` pair load waiting for the first update; see {@link #holdUrlPair}. */
    #heldUrlPair: Promise<void> | undefined;

    /** Runs the held `"url"` pair's load; set only while one is held. */
    #releaseUrlPair: (() => void) | undefined;

    /** What the graph recorded for the last `"url"` pair it loaded; see {@link #pairType}. */
    #urlPairSource: ImportSource | undefined;

    /**
     * Take a pair's place in the load line, and load it when its turn comes.
     * @param source - The pair.
     * @param setup - Whether the page declared it before the first update.
     * @returns Settles once the load ran or failed.
     */
    #joinLoadLine(source: ImportSource, setup: boolean): Promise<void> {
        const line = loadLineOf(dispatcherOf(this.#graph.getSession()));
        this.#pairNext = { source, setup, clears: line.clears };
        if (this.#pairWaiting !== undefined) {
            // A pair load still waits for its turn: it loads the pair as now assigned, as one load.
            return this.#pairWaiting;
        }

        // Its place in the session's load line is taken now, so it lands after a load asked for
        // earlier, however long that one reads, and before one asked for later (issue #3382).
        const turn = line.join();
        const go = (): Promise<void> => {
            this.#pairWaiting = undefined;
            const next = this.#pairNext;
            this.#pairNext = undefined;
            // Nothing to load when clearData dropped the pair while it waited.
            return next === undefined
                ? Promise.resolve()
                : line.within(turn, () => this.#startImport(next.source, next.setup));
        };
        const ahead = turn.wait();
        this.#pairLoads++;
        let run: Promise<void>;
        if (ahead === undefined) {
            run = go();
        } else {
            // A clear asked for while it waited canceled its place. A pair assigned after the
            // clear is still waiting to load: it takes a place of its own. One assigned before it
            // is what the clear canceled, whichever door the clear came through.
            run = ahead.then(go, () => {
                this.#pairWaiting = undefined;
                const next = this.#pairNext;
                this.#pairNext = undefined;
                return next?.clears === line.clears ? this.#runImport(next.source, next.setup) : undefined;
            });
            this.#pairWaiting = run;
        }
        return run.finally(() => {
            turn.leave();
            this.#pairLoads--;
        });
    }

    /**
     * A source's options as the element loads them: with the file styles experiment off, a
     * `styles: "file"` is refused (recorded in {@link Graphty.refusedFeatures} under `styles`) and
     * the data loads without the file's styles.
     * @param config - The options.
     * @returns The options, without `styles` and `styleOptions` when they were refused.
     */
    #withoutRefusedStyles(config: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
        if (config?.styles !== "file") {
            return config;
        }

        // Before the first update the session is not settled, so `features` as set now decides.
        const enabled = this.#settingUp ? resolveFeatures(this.#featuresValue).enabled : this.session.features.enabled;
        if (enabled.includes("file-styles")) {
            return config;
        }

        this.#refusedFeatures.set("styles", {
            code: "E_FEATURE_OFF",
            params: { feature: "file-styles", key: "styles" },
        });
        elementLogger.error("dataSourceConfig.styles was refused.", asError(featureOff("file-styles", "styles")));
        const { styles: _styles, styleOptions: _styleOptions, ...rest } = config;
        return rest;
    }

    /** How many pair loads {@link #runImport} started that have not settled. */
    #pairLoads = 0;

    /** The pair load waiting for its turn in the load line, which later assignments join. */
    #pairWaiting: Promise<void> | undefined;

    /** The pair, as last handed to {@link #runImport}: what a waiting pair load loads. */
    #pairNext:
        | {
              readonly source: ImportSource;
              readonly setup: boolean;
              /** The line's clears when assigned. */ readonly clears: number;
          }
        | undefined;

    /**
     * The body of {@link #runImport}: start the pair's load.
     * @param source - The pair.
     * @param setup - Whether the page declared it before the first update.
     * @returns Settles once the load ran or failed.
     */
    #startImport(source: ImportSource, setup: boolean): Promise<void> {
        const { type } = source;
        const config = this.#withoutRefusedStyles(source.config);
        if (type !== undefined && config !== undefined) {
            const pair = { type, config };
            this.#loadedPair = pair;
            const sourceId = Graphty.#sourceIdOf(type);
            if (sourceId !== null) {
                // A network source: read with the element's remembered credential, outside the
                // command, like session.data.import, so redo never fetches.
                return this.session.data.import({ source: sourceId, config }).then(
                    () => undefined,
                    (error: unknown) => {
                        if (this.#loadedPair === pair) {
                            this.#loadedPair = undefined;
                        }

                        this.#reportLoadFailure(error);
                    },
                );
            }

            return loadSourcePair(this.#graph, type, config, {
                coalesce: ELEMENT_SOURCE,
                setup,
                findsUrlFormat: !this.#settingUp && this.#readsUrl(source),
                readFailed: (error) => {
                    this.#reportLoadFailure(error);
                },
            }).then(
                () => {
                    if (type === "url") {
                        this.#urlPairSource = this.#graphSource();
                    }
                },
                () => {
                    // A failed pair was not loaded, so assigning it again retries it. The load
                    // reported the failure on the data-loading channel before it rejected.
                    if (this.#loadedPair === pair) {
                        this.#loadedPair = undefined;
                    }
                },
            );
        }

        const dispatcher = dispatcherOf(this.#graph.getSession());
        return (
            // In the place in the load line #runImport took for it (issue #3382).
            loadLineOf(dispatcher)
                .run(() =>
                    dispatcher.dispatch({
                        op: "data.import",
                        source: {
                            ...(source.type === undefined ? {} : { type: source.type }),
                            ...(config === undefined ? {} : { config }),
                        },
                        mode: "replace",
                        coalesce: ELEMENT_SOURCE,
                        ...(setup ? { setup: true } : {}),
                    }),
                )
                // A failed load is published on the data-loading channel by the load itself, before
                // it rejects; a caller who wants the throw calls `loadFromUrl` and awaits it.
                .then(
                    () => undefined,
                    () => undefined,
                )
        );
    }

    /**
     * Replace the nodes, the edges or both, as one step. A write in the same task as one whose
     * step is still waiting its turn joins that step, with nothing else asked for between them,
     * so a page that assigns `nodeData` and then `edgeData` gets one step and one layout pass
     * however the frames fall (issue #8901); a later write of the same kind wins.
     * @param rows - The rows: the nodes with their id path, the edges, or both.
     * @param rows.nodes - The nodes.
     * @param rows.nodeIdPath - Where a node record's id is.
     * @param rows.edges - The edges.
     * @param setup - Whether the page declared it before the first update, so it is baseline.
     * @returns Settles once the step is recorded, or failed and was reported.
     */
    #replaceRows(rows: RowWrite["rows"], setup: boolean): Promise<void> {
        const line = loadLineOf(dispatcherOf(this.#graph.getSession()));
        const open = this.#rowWrite;
        if (open?.setup === setup && open.joined === line.joined) {
            Object.assign(open.rows, rows);
            return open.done;
        }

        const write: RowWrite = { rows: { ...rows }, setup, joined: -1, done: Promise.resolve() };
        this.#rowWrite = write;
        // Only a write in this same task joins it.
        queueMicrotask(() => {
            if (this.#rowWrite === write) {
                this.#rowWrite = undefined;
            }
        });
        write.done = this.#replaceData((state, asSetup) => {
            // Built now: a later write takes a step of its own.
            if (this.#rowWrite === write) {
                this.#rowWrite = undefined;
            }

            const { nodes, nodeIdPath = "id", edges } = write.rows;
            const derived = this.#derivedRecords({ nodes, edges }, state, asSetup);
            if (derived !== null) {
                return derived;
            }

            if (nodes !== undefined && edges !== undefined) {
                return replaceGraphCommand(state.nodes, [...state.edges.keys()], nodes, edges, nodeIdPath, asSetup);
            }

            return nodes === undefined
                ? replaceEdgesCommand([...state.edges.keys()], edges ?? [], {}, asSetup)
                : replaceNodesCommand(state.nodes, nodes, nodeIdPath, asSetup);
        }, setup);
        // Its place in line is taken by now; a write joins it only while nothing joined after it.
        write.joined = line.joined;
        return write.done;
    }

    /**
     * Replace nodes or edges as one step: once the graph is up, in the session's load line, so at
     * once when no load asked for earlier is still reading (the getter then reads the new records
     * as soon as the assignment returns) and after that load otherwise; before the graph is up, on
     * the operation queue's turn, after the layout the graph starts with, which the new nodes join.
     * @param build - The step, built from the graph as it stands when it runs.
     * @param setup - Whether the page declared it before the first update, so it is baseline.
     * @returns Settles once the step is recorded, or failed and was reported.
     */
    /**
     * Under the source-steps experiment, `nodeData` or `edgeData` as the one derived source the
     * pair owns (design 9.1); with it off, null, and the records replace the graph's as before.
     * @param records - The records assigned: the nodes, the edges or both.
     * @param records.nodes - The nodes.
     * @param records.edges - The edges.
     * @param state - The graph slice now.
     * @param setup - Whether this is part of the element's setup.
     * @returns The step, or null with the experiment off.
     */
    #derivedRecords(
        records: {
            readonly nodes?: readonly Record<string, unknown>[];
            readonly edges?: readonly Record<string, unknown>[];
        },
        state: GraphSlice,
        setup: boolean,
    ): BatchCommand | null {
        if (!this.session.features.has("source-steps")) {
            return null;
        }
        const known = this.#graph.getStyles().config.data.knownFields;
        return compileRecords(
            records,
            state.values,
            {
                nodeIdPath: known.nodeIdPath,
                ...(known.edgeSrcIdPath === null ? {} : { source: known.edgeSrcIdPath }),
                ...(known.edgeDstIdPath === null ? {} : { target: known.edgeDstIdPath }),
            },
            setup,
        );
    }

    #replaceData(build: (state: GraphSlice, setup: boolean) => BatchCommand, setup = this.#settingUp): Promise<void> {
        const dispatcher = dispatcherOf(this.#graph.getSession());
        const dispatch = (): Promise<unknown> => dispatcher.dispatch(build(dispatcher.state.graph, setup));
        // Its place in the session's load line is taken now, so records assigned after a load
        // that is still reading land after it instead of being replaced by it (issue #3382). With
        // no load ahead it dispatches at once, so the getter reads the new records on return.
        // Before the graph is up, and behind a load that was dispatched before it, the step is
        // built once the queue reaches this turn, and dispatched after it: the load's own step is
        // queued, and this one is not, so dispatched at once it would land first. Its members take
        // turns of their own, which they could not while this one held the queue.
        const queueTurn = (): Promise<void> =>
            operationQueueOf(this.#graph).queueOperationAsync("data-add", (context) => {
                if (context.signal.aborted) {
                    throw new Error("Operation canceled");
                }
            });
        // An edit, not a load: inside a transaction it dispatches at once.
        const turn = loadLineOf(dispatcher).join(undefined, "edit");
        const inTurn = (): Promise<unknown> => {
            const ahead = turn.wait();
            return ahead === undefined ? turn.issue(dispatch) : ahead.then(queueTurn).then(() => turn.issue(dispatch));
        };
        const done = (this.#graph.initialized ? inTurn() : queueTurn().then(inTurn)).finally(() => {
            turn.leave();
        });
        return done.then(
            () => undefined,
            (error: unknown) => {
                this.#reportLoadFailure(error);
            },
        );
    }

    /**
     * Publish a failure from work that a property or an attribute assignment started.
     *
     * Assigning `node-data`, `edge-data` or the data-source pair hands the caller no promise, so a
     * rejection from the load it starts reaches the page as an UNHANDLED rejection: it trips the
     * host's global error handler and puts a dev server's error overlay over the whole
     * application. That is reachable now that a file naming no endpoint column FAILS rather than
     * quietly loading zero edges, which is the point of this release -- and on the record setters
     * it used to be the only sign anything had gone wrong at all, because nothing else reported.
     *
     * So the element says it on the channel it already publishes loading failures on, and a
     * consumer has one place to listen whichever way the data arrived. A caller who wants the
     * throw calls the method -- `addNodes`, `setEdges`, `addDataFromSource` -- and awaits it.
     * @param error - whatever the load rejected with
     */
    #reportLoadFailure(error: unknown): void {
        // A load a clearData canceled did what the caller asked for: it is no failure.
        if (isGraphtyError(error) && error.code === "E_SUPERSEDED") {
            return;
        }
        this.#graph.eventManager.emitDataLoadingError(
            error instanceof Error ? error : new Error(String(error)),
            "validation",
            "records",
            { canContinue: false },
        );
    }

    /**
     * A jmespath string that can be used to select the unique node identifier
     * for each node. Defaults to "id", as in `{id: 42}` is the identifier of
     * the node.
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     */
    @property({ attribute: "node-id-path" })
    get nodeIdPath(): string | undefined {
        return this.#setting("data.knownFields.nodeIdPath") as string | undefined;
    }
    /**
     * Sets the JMESPath for node ID extraction. Updates graph configuration.
     */
    set nodeIdPath(value: string | undefined) {
        this.#setKnownField("nodeIdPath", value);
    }

    /**
     * Similar to the nodeIdPath property / node-id-path attribute, this is a
     * jmespath that describes where to find the source node identifier for this edge.
     *
     * Unset by default, which means PROBE: the element reads `source`/`target`, then `src`/`dst`,
     * then `from`/`to`, deciding once per batch of edge records. Setting this settles the question
     * and turns the probe off, and a record that does not answer it is then a rejected record
     * rather than a reason to guess again.
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     */
    @property({ attribute: "edge-src-id-path" })
    get edgeSrcIdPath(): string | undefined {
        return this.#setting("data.knownFields.edgeSrcIdPath") as string | undefined;
    }
    /**
     * Sets the JMESPath for edge source ID extraction. Updates graph configuration.
     */
    set edgeSrcIdPath(value: string | undefined) {
        this.#setKnownField("edgeSrcIdPath", value);
    }

    /**
     * Similar to the nodeIdPath property / node-id-path attribute, this is a
     * jmespath that describes where to find the destination node identifier for this edge.
     *
     * Unset by default, which means PROBE; see {@link edgeSrcIdPath}.
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     */
    @property({ attribute: "edge-dst-id-path" })
    get edgeDstIdPath(): string | undefined {
        return this.#setting("data.knownFields.edgeDstIdPath") as string | undefined;
    }
    /**
     * Sets the JMESPath for edge destination ID extraction. Updates graph configuration.
     */
    set edgeDstIdPath(value: string | undefined) {
        this.#setKnownField("edgeDstIdPath", value);
    }

    /**
     * A JMESPath naming the record key that identifies an edge, for data whose edges carry
     * genuine identifiers of their own.
     *
     * Two records sharing one value are then the SAME edge rather than two edges between the same
     * pair, and the repeat policy decides what happens to the second. Unset -- the default --
     * means the records carry no edge identity and a repeat is decided by its ordered endpoint
     * pair alone.
     *
     * This does not name the edge: `Edge.id` is always the element's own counter.
     * @since 2.0.0
     * @example
     * ```html
     * <graphty-element edge-id-path="edgeId"></graphty-element>
     * ```
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     */
    @property({ attribute: "edge-id-path" })
    get edgeIdPath(): string | undefined {
        return this.#setting("data.knownFields.edgeIdPath") as string | undefined;
    }
    /**
     * Sets the JMESPath for edge identity. Updates graph configuration.
     */
    set edgeIdPath(value: string | undefined) {
        this.#setKnownField("edgeIdPath", value);
    }

    /**
     * What happens to a second edge record naming an ordered pair the graph already holds.
     *
     * `"keep"` -- the default -- makes it a second edge with its own id, weight and attributes.
     * `"first"` discards it, `"last"` lets it replace what is there, `"sum"`, `"min"` and `"max"`
     * fold its weight into the edge already present, and `"error"` throws `E_DUPLICATE_EDGE`
     * naming both endpoints.
     *
     * A value the schema refuses is REPORTED AND DROPPED rather than thrown, on the same terms as
     * `background` and `acceleration`: this setter is reached from `attributeChangedCallback`,
     * where a throw escapes as an unhandled rejection that reaches nobody.
     * @since 2.0.0
     * @example
     * ```html
     * <graphty-element repeated-edges="sum"></graphty-element>
     * ```
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     */
    @property({ attribute: "repeated-edges" })
    get repeatedEdges(): DuplicatePolicy | undefined {
        return this.#setting("data.knownFields.repeatedEdges") as DuplicatePolicy | undefined;
    }
    /**
     * Sets the repeat policy. Updates graph configuration.
     */
    set repeatedEdges(value: DuplicatePolicy | undefined) {
        if (value !== undefined && value !== null && !(REPEATED_EDGE_POLICIES as readonly string[]).includes(value)) {
            elementLogger.error(
                `repeated-edges must be one of ` +
                    `${REPEATED_EDGE_POLICIES.join(", ")}, not "${value}". ` +
                    `Keeping "${this.repeatedEdges ?? "keep"}". ` +
                    "See https://graphty.app/docs/graphty-element/attributes#repeated-edges",
            );

            return;
        }

        this.#setKnownField("repeatedEdges", value);
    }

    /**
     * A jmespath naming what to CALL a node, as distinct from how to address it.
     *
     * A result card naming the busiest node, a legend row and a ranked list all want a name a
     * reader recognizes, and an id is only sometimes one -- a GML file keys its nodes by integer
     * while carrying the name beside it. Unset, every one of those falls back to the printed id.
     * @since 2.0.0
     * @example
     * ```html
     * <graphty-element node-label-path="name"></graphty-element>
     * ```
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     */
    @property({ attribute: "node-label-path" })
    get nodeLabelPath(): string | undefined {
        return this.#setting("data.knownFields.nodeLabelPath") as string | undefined;
    }
    /**
     * Sets the JMESPath for a node's display name. Updates graph configuration.
     */
    set nodeLabelPath(value: string | undefined) {
        this.#setKnownField("nodeLabelPath", value);
    }

    /**
     * A jmespath naming the record key that carries an edge's weight.
     *
     * Every weighted algorithm -- shortest path, weighted centrality, flow -- reads the weight
     * through this. It defaults to `"weight"`, which is what the importers write, with a
     * fallback to a literal `value` key for the datasets that use that spelling.
     * @since 2.0.0
     * @example
     * ```html
     * <graphty-element edge-weight-path="cost"></graphty-element>
     * ```
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     */
    @property({ attribute: "edge-weight-path" })
    get edgeWeightPath(): string | undefined {
        return this.#setting("data.knownFields.edgeWeightPath") as string | undefined;
    }
    /**
     * Sets the JMESPath for an edge's weight. Updates graph configuration.
     */
    set edgeWeightPath(value: string | undefined) {
        this.#setKnownField("edgeWeightPath", value);
    }

    /**
     * The edge column that says when each edge happened: the designated time field, which
     * `session.time` indexes and moves a time window along. The column's measurement becomes
     * time. Nodes follow their edges: a window keeps the nodes at the ends of the edges inside it.
     * @since 3.31.0
     * @example
     * ```html
     * <graphty-element edge-time-path="sent"></graphty-element>
     * ```
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     * @beta
     */
    @property({ attribute: "edge-time-path" })
    get edgeTimePath(): string | undefined {
        return this.#timeField("edgeTimePath");
    }
    /**
     * Sets the edge time column. Updates graph configuration.
     */
    set edgeTimePath(value: string | undefined) {
        this.#setTimeField("edgeTimePath", value);
    }

    /**
     * The node column that says when each node exists: the designated time field on nodes.
     * @since 3.31.0
     * @example
     * ```html
     * <graphty-element node-time-path="published"></graphty-element>
     * ```
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     * @beta
     */
    @property({ attribute: "node-time-path" })
    get nodeTimePath(): string | undefined {
        return this.#timeField("nodeTimePath");
    }
    /**
     * Sets the node time column. Updates graph configuration.
     */
    set nodeTimePath(value: string | undefined) {
        this.#setTimeField("nodeTimePath", value);
    }

    /**
     * The edge column that says when each edge ends, beside `edge-time-path`: the edge then exists
     * for a span. A missing end is open. A list of spells takes `session.time.setField`.
     * @since 3.31.0
     * @example
     * ```html
     * <graphty-element edge-time-path="opened" edge-time-end-path="closed"></graphty-element>
     * ```
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     * @beta
     */
    @property({ attribute: "edge-time-end-path" })
    get edgeTimeEndPath(): string | undefined {
        return this.#timeField("edgeTimeEndPath");
    }
    /**
     * Sets the edge end column. Updates graph configuration.
     */
    set edgeTimeEndPath(value: string | undefined) {
        this.#setTimeField("edgeTimeEndPath", value);
    }

    /**
     * The node column that says when each node ends, beside `node-time-path`: the node then exists
     * for a span. A missing end is open. A list of spells takes `session.time.setField`.
     * @since 3.31.0
     * @example
     * ```html
     * <graphty-element node-time-path="hired" node-time-end-path="left"></graphty-element>
     * ```
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     * @beta
     */
    @property({ attribute: "node-time-end-path" })
    get nodeTimeEndPath(): string | undefined {
        return this.#timeField("nodeTimeEndPath");
    }
    /**
     * Sets the node end column. Updates graph configuration.
     */
    set nodeTimeEndPath(value: string | undefined) {
        this.#setTimeField("nodeTimeEndPath", value);
    }

    /**
     * How numbers in the edge time column are read: `ms` (epoch milliseconds), `s` (epoch seconds),
     * `year` (calendar years) or `ordinal` (plain ordered numbers such as steps). Left unset, the
     * values decide. Text dates ignore it.
     * @since 3.31.0
     * @example
     * ```html
     * <graphty-element edge-time-path="ts" edge-time-unit="s"></graphty-element>
     * ```
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     * @beta
     */
    @property({ attribute: "edge-time-unit" })
    get edgeTimeUnit(): string | undefined {
        return this.#timeField("edgeTimeUnit");
    }
    /**
     * Sets how the edge time column's numbers are read. Updates graph configuration.
     */
    set edgeTimeUnit(value: string | undefined) {
        if (value !== undefined && value !== null && value !== "" && !["ms", "s", "year", "ordinal"].includes(value)) {
            elementLogger.error(`edge-time-unit must be ms, s, year or ordinal, not "${value}".`);

            return;
        }

        this.#setTimeField("edgeTimeUnit", value);
    }

    /**
     * How numbers in the node time column are read: `ms`, `s`, `year` or `ordinal`; left unset, the
     * values decide.
     * @since 3.31.0
     * @example
     * ```html
     * <graphty-element node-time-path="year" node-time-unit="ordinal"></graphty-element>
     * ```
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     * @beta
     */
    @property({ attribute: "node-time-unit" })
    get nodeTimeUnit(): string | undefined {
        return this.#timeField("nodeTimeUnit");
    }
    /**
     * Sets how the node time column's numbers are read. Updates graph configuration.
     */
    set nodeTimeUnit(value: string | undefined) {
        if (value !== undefined && value !== null && value !== "" && !["ms", "s", "year", "ordinal"].includes(value)) {
            elementLogger.error(`node-time-unit must be ms, s, year or ordinal, not "${value}".`);

            return;
        }

        this.#setTimeField("nodeTimeUnit", value);
    }

    /**
     * What a record's own coordinates are measured in, as a multiplier into scene units.
     *
     * A file that places its nodes -- a GraphML with `x`/`y`, a saved layout -- is read in the
     * file's units, and this converts them. It must be greater than zero: zero collapses every
     * placed node onto the origin, which is indistinguishable from "unplaced", and a negative
     * factor point-reflects the whole layout.
     *
     * A value the schema refuses is REPORTED AND DROPPED rather than thrown, on the same terms
     * as `background` and `repeated-edges`: this setter is reached from
     * `attributeChangedCallback`, where a throw escapes as an unhandled rejection that reaches
     * nobody.
     * @since 2.0.0
     * @example
     * ```html
     * <graphty-element position-scale="0.01"></graphty-element>
     * ```
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     */
    @property({ attribute: "position-scale", type: Number })
    get positionScale(): number | undefined {
        return this.#setting("data.knownFields.positionScale") as number | undefined;
    }
    /**
     * Sets the record-units-to-scene-units multiplier. Updates graph configuration.
     */
    set positionScale(value: number | undefined) {
        if (value !== undefined && value !== null && !(Number.isFinite(value) && value > 0)) {
            elementLogger.error(
                `position-scale must be a number greater than zero, not "${String(value)}". ` +
                    `Keeping ${String(this.positionScale ?? 1)}. ` +
                    "See https://graphty.app/docs/graphty-element/attributes#position-scale",
            );

            return;
        }

        this.#setKnownField("positionScale", value);
    }

    /**
     * Whether the graph is a digraph, overruling whatever a loaded file says.
     *
     * `"auto"` -- the default -- lets a file header settle it, which is what a GML, GraphML or
     * DOT file carries. A boolean settles it here instead and no file can argue: a consumer who
     * knows their edge list is symmetric says so once, rather than per file.
     *
     * A value the schema refuses is reported and dropped rather than thrown.
     * @since 2.0.0
     * @example
     * ```html
     * <graphty-element directed="true"></graphty-element>
     * ```
     * @returns The value set on this element, else the value in effect ("auto" by default)
     */
    @property({
        attribute: "directed",
        /*
         * Three values, one of which is a word, so neither Lit's Boolean converter (which reads
         * PRESENCE, making `directed="auto"` mean true) nor its String converter (which would
         * hand the setter "true" and "false" as text) is right on its own.
         */
        converter: {
            fromAttribute: (value: string | null): Graphty["directed"] => {
                if (value === null) {
                    return undefined;
                }

                if (value === "auto") {
                    return "auto";
                }

                if (value === "true" || value === "") {
                    return true;
                }

                if (value === "false") {
                    return false;
                }

                elementLogger.error(
                    `the directed attribute must be "true", "false" or "auto", ` +
                        `not "${value}". Keeping the setting already in place.`,
                );

                return undefined;
            },
            toAttribute: (value: boolean | "auto" | undefined): string | null =>
                value === undefined ? null : String(value),
        },
    })
    get directed(): boolean | "auto" | undefined {
        return this.#setting("data.directed") as boolean | "auto" | undefined;
    }
    /**
     * Sets whether the graph is read as directed. Updates graph configuration.
     */
    set directed(value: boolean | "auto" | undefined) {
        const oldValue = this.directed;

        if (value !== undefined && value !== null && value !== "auto" && typeof value !== "boolean") {
            elementLogger.error(
                `directed must be true, false or "auto", not "${String(value)}". ` +
                    `Keeping "${String(oldValue ?? "auto")}". ` +
                    "See https://graphty.app/docs/graphty-element/attributes#directed",
            );

            return;
        }

        // Undefined is also what the attribute converter hands over for a value it refused, so
        // it keeps the setting in place rather than returning it to "auto".
        if (value === undefined || value === null) {
            return;
        }

        this.#setSetting("directed", oldValue, { data: { directed: value } });
    }

    /**
     * Layout algorithm to use for positioning nodes.
     * @remarks
     * A catalog id from `catalog.layouts()` (such as `force`, drawn by its default engine) or a
     * registered engine name (such as `ngraph`). Reading it back gives the engine. Some layouts:
     * - `force`: Force-directed, drawn by `ngraph` (3D optimized, recommended)
     * - `d3`: Force-directed, the d3 engine
     * - `circular`: Nodes arranged in a circle
     * - `grid`: Nodes arranged in a grid
     * - `hierarchical`: Tree/DAG layout
     * - `random`: Random positions
     * - `fixed`: Pre-defined positions from node data
     * @since 1.0.0
     * @see {@link layoutConfig} for layout-specific options
     * @see {@link https://graphty.app/storybook/graphty-element/?path=/story/layout-3d--circular | Layout Examples}
     * @example
     * ```typescript
     * // Set force-directed layout
     * element.layout = 'ngraph';
     *
     * // Set circular layout with config
     * element.layout = 'circular';
     * element.layoutConfig = { radius: 5 };
     * ```
     * @returns Layout algorithm name or undefined if not set
     */
    @property()
    get layout(): string | undefined {
        return this.#layoutPair().engine;
    }
    /**
     * Sets the layout algorithm: one undoable step, which undo takes back to the layout, the
     * engine and the options before it. Assigned with `layoutConfig` in the same tick, the two are
     * one step.
     */
    set layout(value: string | undefined) {
        const oldValue = this.layout;

        if (value) {
            // The options go with the layout they were set for: those still waiting beside it, or
            // those it is drawn with already when the same layout is assigned again.
            const pair = this.#layoutPair();
            this.#setLayoutPair(value, pair.pending || pair.engine === value ? pair.options : {});
        }

        this.requestUpdate("layout", oldValue);
    }

    /**
     * Specifies which type of layout to use. See the layout documentation for
     * more information.
     * @returns Layout configuration object or undefined if not set
     */
    @property({ attribute: "layout-config" })
    get layoutConfig(): Record<string, unknown> | undefined {
        return this.#layoutPair().options;
    }
    /**
     * Sets layout-specific configuration: the layout is drawn again with it, as one undoable step.
     */
    set layoutConfig(value: Record<string, unknown> | undefined) {
        const oldValue = this.layoutConfig;
        this.#setLayoutPair(this.#layoutPair().engine ?? DEFAULT_LAYOUT.engine, value ?? {});
        this.requestUpdate("layoutConfig", oldValue);
    }

    /**
     * The layout as assigned: the choice waiting its turn, or the one the graph is drawn with.
     * @returns The engine and its options, and whether they are still waiting.
     */
    #layoutPair(): { engine?: string; options: Readonly<Record<string, unknown>>; pending: boolean } {
        const dispatcher = dispatcherOf(this.#graph.getSession());
        const waiting = dispatcher.pendingCommand(ELEMENT_LAYOUT) as LayoutSetCommand | undefined;
        if (waiting !== undefined) {
            return { engine: waiting.engine, options: waiting.options ?? {}, pending: true };
        }

        const choice = dispatcher.state.layout;
        return { engine: choice?.engine, options: choice?.options ?? {}, pending: false };
    }

    /**
     * Choose a layout from the property pair, as one step. A catalog id ("force") is drawn by
     * its default engine; an engine name maps to the catalog id it serves, and the slice keeps
     * the engine itself.
     * @param name - The catalog id or the engine name.
     * @param options - Its options.
     */
    #setLayoutPair(name: string, options: Readonly<Record<string, unknown>>): void {
        const descriptor = layoutDescriptor(name);
        void dispatcherOf(this.#graph.getSession())
            .dispatch({
                op: "layout.set",
                id: descriptor?.id ?? layoutIdForEngine(name) ?? name,
                engine: descriptor?.engine ?? name,
                options: { ...options },
                coalesce: ELEMENT_LAYOUT,
                ...(this.#settingUp ? { setup: true } : {}),
            })
            // A layout that cannot be built is reported on the error event by the layout itself.
            .catch(() => undefined);
    }

    /**
     * What the layout runs over: a set, a query, a list of nodes -- any scope.
     * @remarks
     * The scope's nodes move and every other node is held where it is. The members are the ones
     * the scope had when the layout started, so a later click, filter change or attribute edit
     * does not move what the layout holds, and a node added afterwards is held too.
     *
     * CARRIED across `layout` and `layoutConfig` changes, so changing one force setting never
     * un-scopes the layout. Setting it restarts the running layout. Only a live simulation --
     * whose catalog entry reads `scoped: true` -- lays out a scope; under any other layout, or
     * when the set it names is removed, the scope is inactive and the whole graph is laid out.
     * Nothing here throws: a value that is not a scope is reported and dropped.
     *
     * Reads `undefined` when layouts run over the whole graph, never `"graph"`.
     * @since 2.5.0
     * @example JavaScript property
     * ```typescript
     * const id = element.session.sets.create({ kind: "fixed", nodes: ["a", "b", "c"], reading: "induced" });
     * element.layout = "ngraph";
     * element.layoutScope = { set: id };
     * ```
     * @example HTML attribute (JSON)
     * ```html
     * <graphty-element layout="ngraph" layout-scope='{"nodes":["a","b","c"]}'></graphty-element>
     * ```
     * @returns The scope, or undefined for the whole graph
     */
    @property({
        attribute: "layout-scope",
        // JSON, because a scope is an object or a keyword and Lit's default converter hands the
        // setter the attribute's raw text.
        converter: {
            fromAttribute: (value: string | null): ScopeInput | undefined => {
                if (value === null) {
                    return undefined;
                }

                try {
                    return JSON.parse(value) as ScopeInput;
                } catch {
                    elementLogger.error(
                        `the layout-scope attribute must be JSON, such as '"graph"' or ` +
                            `'{"set":"s1"}', not "${value}". Laying out the whole graph.`,
                    );

                    return undefined;
                }
            },
            toAttribute: (value: Scope | undefined): string | null =>
                value === undefined ? null : JSON.stringify(value),
        },
    })
    get layoutScope(): Scope | undefined {
        return this.#graph.getLayoutScope();
    }
    /**
     * Sets what the layout runs over, and restarts the running layout over it. A value that is
     * not a scope is reported and dropped, never thrown: this setter is reached from
     * `attributeChangedCallback`, where a throw would reach nobody.
     */
    set layoutScope(value: ScopeInput | undefined) {
        const oldValue = this.#graph.getLayoutScope();
        void this.#graph.setLayoutScope(value).catch((error: unknown) => {
            elementLogger.error("the layout scope was refused. Keeping the one already set.", asError(error));
        });
        this.requestUpdate("layoutScope", oldValue);
    }

    /**
     * How many node labels the element is drawing, and why the rest are not, as of the last drawn
     * frame. All zeros before data loads. Reading it never forces a frame.
     *
     * The `graphty-label-change` DOM event (detail: the same counts) fires when a count changes,
     * once the view has stopped changing: never during a camera gesture or while a layout is
     * still moving nodes. It also fires once after the first frame that has labels.
     * @since 3.7.0
     * @example
     * ```typescript
     * element.addEventListener("graphty-label-change", () => {
     *     const { labeled, hiddenByOverlap } = element.nodeLabelCounts;
     * });
     * ```
     * @returns The counts.
     */
    get nodeLabelCounts(): NodeLabelCounts {
        return this.#graph.nodeLabelCounts;
    }

    /**
     * How many edge texts the element is drawing -- an edge's label and each end caption count
     * once -- and why the rest are not, as of the last drawn frame. With
     * `layoutBehavior.labels.declutter` on, node labels are kept first and an edge text that would
     * overlap a kept label is hidden and counted in `hiddenByOverlap`. Reading it never forces a
     * frame, so wait for {@link Graphty.waitForStableFrame} first.
     * @since 3.26.0
     * @example
     * ```typescript
     * element.layoutBehavior = { labels: { declutter: true } };
     * await element.waitForStableFrame();
     * const { labeled, hiddenByOverlap } = element.edgeLabelCounts;
     * ```
     * @returns The counts.
     */
    get edgeLabelCounts(): EdgeLabelCounts {
        return this.#graph.edgeLabelCounts;
    }

    /**
     * A node's label as it is drawn: the words on screen, and whether the label is shown at all.
     *
     * `text` is what the reader sees, after the label was bound to the node's data and its markup
     * (`<bold>`, `<color='...'>`) was applied. `drawn` is false when the label is not on screen:
     * its node is hidden, or `layoutBehavior.labels.declutter` hid it to avoid an overlap. A
     * label outside the current view still reads `drawn: true`. Reads the last drawn frame and
     * never forces one, so wait for {@link Graphty.waitForStableFrame} first.
     * @param nodeId - The node's id.
     * @returns The label, or undefined when there is no such node or it has no label.
     * @since 3.15.0
     * @example
     * ```typescript
     * await element.waitForStableFrame();
     * const label = element.labelOf("Valjean"); // { text: "Valjean", drawn: true }
     * ```
     */
    labelOf(nodeId: string | number): NodeLabel | undefined {
        return this.#graph.labelOf(nodeId);
    }

    /**
     * How the element DRIVES the layout, as distinct from what the layout engine is configured
     * with.
     * @remarks
     * `layoutConfig` is the engine's own options; this is the element's handling of it.
     * `layout.preSteps` runs the simulation that many times before the first frame is drawn,
     * which is what makes a screenshot of a physics layout the same picture twice -- an
     * unstepped force layout is a graph in mid-flight, and how far it has flown depends on when
     * the picture was taken. `layout.stepMultiplier`, `layout.minDelta` and
     * `layout.zoomStepInterval` pace the rest of it, and `node.pinOnDrag` decides whether a node
     * a reader drags stays where they put it. `labels.declutter` (off by default) hides a node
     * label whose words would be drawn over another label's, keeping a selected node's label
     * first and then the label of the node with more edges; it takes effect on the next frame.
     * {@link Graphty.nodeLabelCounts} says how many it hid. `node.sizeSpace` (unset by
     * default, "scene") is how every node whose style sets no `node.sizeSpace` follows the camera:
     * "pivot" draws every node in the 3D view as if it stood at the depth the camera turns about,
     * so a node with a larger size is never drawn smaller because it is farther away -- set it
     * when node size shows a value readers compare; "screen" keeps every node one size on screen
     * at any depth and zoom. `camera.pivotOnSelection` (off by
     * default) makes the selection the camera's pivot: one selected node, or the average position
     * of several, is what the camera turns and zooms about, in 2D, 3D, VR and AR.
     *
     * Merged over what is already set, so naming one field leaves the others alone.
     * @since 2.0.0
     * @example
     * ```typescript
     * element.layoutBehavior = { layout: { preSteps: 1000 } };
     * element.layoutBehavior = { labels: { declutter: true } };
     * element.layoutBehavior = { node: { sizeSpace: "screen" } };
     * element.layoutBehavior = { camera: { pivotOnSelection: true } };
     * ```
     * @returns The view preferences set on this element, with the pacing settings saved in the
     *     project (`preSteps`, `stepMultiplier`, `minDelta`) as they are in effect
     */
    @property({ attribute: false })
    get layoutBehavior(): GraphBehaviorConfig | undefined {
        return this.#graph.getLayoutBehavior();
    }
    /**
     * Sets how the element drives the layout.
     *
     * A value the schema refuses is reported and dropped rather than thrown, on the same terms
     * as `background` and `acceleration`.
     */
    set layoutBehavior(value: GraphBehaviorConfig | undefined) {
        const oldValue = this.layoutBehavior;

        if (value !== undefined) {
            try {
                this.#graph.setLayoutBehavior(value);
            } catch (error: unknown) {
                elementLogger.error("the layout behavior was refused. Keeping the one already set.", asError(error));

                return;
            }
        }

        this.requestUpdate("layoutBehavior", oldValue);
    }

    /**
     * Whether a node label that would be drawn over another label is hidden until the reader
     * zooms in.
     * @remarks
     * A preference of this view, not part of the project: switching it records no undo step and
     * is not saved in a project file. Off (the default), every label is drawn. It takes effect on
     * the next frame. The same switch as `layoutBehavior.labels.declutter`, with a door of its
     * own so a consumer can flip it without assigning `layoutBehavior`, which also carries the
     * project's layout pacing.
     * @since 3.10.0
     * @example
     * ```typescript
     * showAllLabels.onchange = () => {
     *     element.labelDeclutter = !showAllLabels.checked;
     * };
     * ```
     * ```html
     * <graphty-element label-declutter></graphty-element>
     * ```
     * @returns True when overlapping labels are hidden
     */
    @property({ attribute: "label-declutter", type: Boolean })
    get labelDeclutter(): boolean {
        return this.#graph.getLayoutBehavior()?.labels?.declutter === true;
    }
    /**
     * Switches label decluttering on or off.
     */
    set labelDeclutter(value: boolean) {
        const oldValue = this.labelDeclutter;
        this.#graph.setLayoutBehavior({ labels: { declutter: value } });
        this.requestUpdate("labelDeclutter", oldValue);
    }

    /** Whether the minimap is shown; see {@link Graphty.minimap}. */
    #minimapOn = false;

    /** The minimap overlay, built on first use. */
    #minimapDrawn: Minimap | undefined;

    /** The accessible name the minimap carries; see {@link Graphty.minimapLabel}. */
    #minimapName = "minimap";

    /**
     * The minimap overlay, built on first use.
     * @returns The overlay.
     */
    get #minimapView(): Minimap {
        if (this.#minimapDrawn === undefined) {
            this.#minimapDrawn = new Minimap(this);
            this.#minimapDrawn.setLabel(this.#minimapName);
        }

        return this.#minimapDrawn;
    }

    /**
     * Whether a minimap is drawn over the graph: every node seen from where the camera looks (a
     * density heatmap above 5,000 nodes) and the rectangle the view shows. A click on it centers
     * the view there, a drag scrubs, and with it focused the arrow keys step the view.
     * @remarks
     * A preference of this view, not part of the project: switching it, and moving the camera with
     * it, records no undo step. Off by default. It is a canvas in the shadow root, exposed as
     * `::part(minimap)`: set its size, place, border and background from the page, and the color
     * its points and rectangle are drawn in with `color`. To draw a minimap of your own instead,
     * see {@link Graphty.getOverview}.
     * @since 3.40.0
     * @example
     * ```html
     * <graphty-element minimap></graphty-element>
     * <style>
     *     graphty-element::part(minimap) { left: 8px; right: auto; width: 200px; color: teal; }
     * </style>
     * ```
     * @returns True when the minimap is shown
     */
    @property({ attribute: "minimap", type: Boolean, reflect: true })
    get minimap(): boolean {
        return this.#minimapOn;
    }
    /**
     * Shows or hides the minimap.
     */
    set minimap(value: boolean) {
        const oldValue = this.#minimapOn;
        this.#minimapOn = value;
        if (!value) {
            this.#minimapDrawn?.detach();
        } else if (this.#wired) {
            this.#minimapView.attach(this.renderRoot);
        }

        this.requestUpdate("minimap", oldValue);
    }

    /**
     * The minimap's accessible name, which a screen reader announces. `"minimap"` unless set;
     * a page in another language sets its own word.
     * @since 3.40.0
     * @example
     * ```html
     * <graphty-element minimap minimap-label="Carte"></graphty-element>
     * ```
     * @returns The name
     */
    @property({ attribute: "minimap-label" })
    get minimapLabel(): string {
        return this.#minimapName;
    }
    /**
     * Sets the minimap's accessible name.
     */
    set minimapLabel(value: string) {
        const oldValue = this.#minimapName;
        this.#minimapName = value;
        this.#minimapDrawn?.setLabel(value);
        this.requestUpdate("minimapLabel", oldValue);
    }

    /**
     * How fast the 3D view turns on its own, in radians per second.
     * @remarks
     * A preference of this view, not part of the project: setting it records no undo step and is
     * not saved in a project file. 0 (the default) never turns. Above 0 the 3D camera turns about
     * the graph's vertical axis at that speed, and waits while the reader drags, pinches, holds a
     * camera key or drags a node; the 2D view and a VR or AR session never turn. The same setting
     * as `layoutBehavior.camera.autoRotate`, with a door of its own.
     * @since 3.29.0
     * @example
     * ```typescript
     * const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
     * element.autoRotate = still ? 0 : 0.15;
     * ```
     * ```html
     * <graphty-element auto-rotate="0.15"></graphty-element>
     * ```
     * @returns The speed, in radians per second
     */
    @property({ attribute: "auto-rotate", type: Number })
    get autoRotate(): number {
        return this.#graph.getLayoutBehavior()?.camera?.autoRotate ?? 0;
    }
    /**
     * Sets how fast the 3D view turns on its own; a negative or non-finite speed is read as 0.
     */
    set autoRotate(value: number) {
        const oldValue = this.autoRotate;
        this.#graph.setLayoutBehavior({ camera: { autoRotate: Number.isFinite(value) ? Math.max(0, value) : 0 } });
        this.requestUpdate("autoRotate", oldValue);
    }

    /**
     * How many pixels the canvas is drawn with per CSS pixel: a positive number, or `"device"` for
     * the screen's own `devicePixelRatio`, followed as the browser zoom or the screen changes.
     * @remarks
     * 1 (the default) draws one pixel per CSS pixel, which is soft on a high-resolution screen.
     * `"device"` is sharp there, and each frame costs about the square of the ratio more to draw.
     * Every size the element measures on screen stays in CSS pixels whatever this is: fit insets,
     * screen-sized labels, line widths, `nodeScreenPosition`. A preference of this view, not part
     * of the project.
     * @since 3.29.0
     * @example
     * ```html
     * <graphty-element pixel-ratio="device"></graphty-element>
     * ```
     * @returns The ratio
     */
    @property({
        attribute: "pixel-ratio",
        converter: {
            fromAttribute: (value: string | null): PixelRatio => {
                if (value === "device") {
                    return "device";
                }
                return value === null ? 1 : Number(value);
            },
        },
    })
    get pixelRatio(): PixelRatio {
        return this.#graph.pixelRatio;
    }
    /**
     * Sets how many pixels the canvas is drawn with per CSS pixel.
     */
    set pixelRatio(value: PixelRatio) {
        const oldValue = this.pixelRatio;
        this.#graph.setPixelRatio(value);
        this.requestUpdate("pixelRatio", oldValue);
    }

    /**
     * Room, in CSS pixels, that framing the graph keeps clear at each edge of the canvas.
     * @remarks
     * For a page that draws its own panels over part of the canvas. A preference of this view,
     * not part of the project. Every side is 0 by default, so the graph is framed in the whole
     * canvas. Set, zoom-to-fit (on a load, a layout change, a 2D/3D switch and `zoomToFit()`)
     * fits the graph inside what is left and centers it there, and the 3D camera keeps that
     * center while it turns and zooms. Changing it frames the graph again. The canvas still draws
     * everywhere. The same setting as `layoutBehavior.camera.fitInsets`, with a door of its own;
     * a side left out is 0.
     * @since 3.29.0
     * @example
     * ```typescript
     * element.fitInsets = { left: panel.offsetWidth, top: toolbar.offsetHeight };
     * ```
     * @returns The insets
     */
    @property({ attribute: false })
    get fitInsets(): FitInsets {
        return { top: 0, right: 0, bottom: 0, left: 0, ...this.#graph.getLayoutBehavior()?.camera?.fitInsets };
    }
    /**
     * Sets the room framing keeps clear. A value the schema refuses is reported and dropped.
     */
    set fitInsets(value: Partial<FitInsets>) {
        const oldValue = this.fitInsets;
        try {
            this.#graph.setLayoutBehavior({ camera: { fitInsets: value } });
        } catch (error: unknown) {
            elementLogger.error("the fit insets were refused. Keeping the ones already set.", asError(error));
            return;
        }

        this.requestUpdate("fitInsets", oldValue);
    }

    /**
     * Whether a frame is drawn only when the picture can have changed.
     * @remarks
     * Off (the default), the graph is drawn on every animation frame, still or not. On, it stops
     * drawing once the layout has settled, the styles are painted and the camera is at rest, and
     * draws again as soon as anything changes the picture: data, styles, the layout, the camera,
     * the selection, an animation, or the reader's pointer, wheel or keys on the canvas. While a
     * layout runs on the GPU it also skips the frames between two landings of the layout's
     * batches, which would show the same positions again, so the layout has more of the GPU and
     * reaches its result sooner. Under renderPath "batched" those frames between landings are
     * skipped even with this off. A still
     * graph then costs the page nothing per frame -- on a software GPU (a virtual machine, a CI
     * runner, a headless browser) that is tens to hundreds of milliseconds of every frame, and
     * the page's own controls answer that much faster.
     *
     * If your code changes the Babylon.js scene directly (through `graph.scene`), adding or
     * removing a mesh, material, texture, light or camera is drawn, but changing a property of
     * something already there (a material's color, a mesh's position) is not drawn until something
     * else asks for a frame. Leave it off in that case.
     *
     * A preference of this view, not part of the project: switching it records no undo step and
     * is not saved in a project file. The same switch as `layoutBehavior.rendering.onDemand`.
     * @since 3.22.0
     * @example
     * ```html
     * <graphty-element render-on-demand></graphty-element>
     * ```
     * ```typescript
     * element.renderOnDemand = true;
     * ```
     * @returns True when frames are drawn only when the picture can have changed
     */
    @property({ attribute: "render-on-demand", type: Boolean })
    get renderOnDemand(): boolean {
        return this.#graph.getLayoutBehavior()?.rendering?.onDemand === true;
    }
    /**
     * Switches drawing on demand on or off.
     */
    set renderOnDemand(value: boolean) {
        const oldValue = this.renderOnDemand;
        this.#graph.setLayoutBehavior({ rendering: { onDemand: value } });
        this.requestUpdate("renderOnDemand", oldValue);
    }

    /**
     * The reader's shader settings: quality, motion, the frame guard, and what to do with shader
     * text that arrives in content (a project or style file, an AI command, a URL).
     * @remarks
     * A preference of this reader and this page, never of the project: it is not saved in a
     * project file or a style document, and a file that carries a `shaderSettings` member has it
     * ignored, so a file can never ask to run its own shaders. `untrusted` holds such shaders
     * until `session.shaders.approve` by default; `trustedHashes` names the texts (by SHA-256) the
     * application remembers the reader approved, from `graphty-shader-approved` events. A shader
     * that was compiling or drawing when the page last died is held whatever `trustedHashes` says.
     * @since 3.36.0
     * @example
     * ```typescript
     * element.shaderSettings = { untrusted: "hold", trustedHashes: rememberedHashes };
     * ```
     * @returns The settings in force
     */
    @property({ attribute: false })
    get shaderSettings(): ShaderSettings {
        return shadersControllerOf(this.session)?.settings ?? {};
    }
    /**
     * Sets the reader's shader settings, in place of the ones before.
     */
    set shaderSettings(value: ShaderSettings | undefined) {
        const oldValue = this.shaderSettings;
        shadersControllerOf(this.session)?.configure(value ?? {});
        this.requestUpdate("shaderSettings", oldValue);
    }

    /**
     * How much shader work the element does now: the quality level `Q()`, shader render targets
     * and effect squares follow, whether shader motion runs at full rate, at half rate, paused or
     * still, and whether pasted shaders draw.
     * @remarks
     * It starts at `shaderSettings.quality` and changes on its own when the frame guard steps
     * down on a GPU that falls behind, or back up after a run of fast frames; each such change
     * fires `graphty-render-quality` with `{ from, to, code }`. `shaderSettings.guard: false` keeps
     * it at the setting. A graph that names no shader draws the same at every level.
     * @since 3.36.0
     * @example
     * ```typescript
     * element.addEventListener("graphty-render-quality", () => {
     *     chip.textContent = element.renderQuality.level;
     * });
     * ```
     * @returns The quality now
     */
    get renderQuality(): RenderQuality {
        return (
            shadersControllerOf(this.session)?.renderQuality ??
            Object.freeze({ level: "high", motion: "on", heavy: "on" } as const)
        );
    }

    /**
     * What a selected node looks like: the color of the ring outside its border, how far it
     * reaches past the node (a ring `(scale - 1) / 2` wide), and how solid it is.
     * @remarks
     * Merged over what is already set, so naming one field leaves the others alone, and it takes
     * effect on a selection that is already on screen.
     *
     * The highlight is deliberately NOT a style layer. A selection is what a reader is pointing
     * at rather than a property of the data, so a layer drawing it would be reorderable,
     * persistable and lost at a dataset boundary along with every other layer.
     *
     * A value the schema refuses is reported and dropped rather than thrown, on the same terms
     * as `background` and `layoutBehavior`.
     * @since 2.0.0
     * @example
     * ```typescript
     * element.selectionStyle = { color: "#00BCD4", scale: 1.8 };
     * ```
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     */
    @property({ attribute: false })
    get selectionStyle(): GraphSelectionStyleInput | undefined {
        return this.#setting("selectionStyle") as GraphSelectionStyleInput | undefined;
    }
    /**
     * Sets what a selected node looks like.
     */
    set selectionStyle(value: GraphSelectionStyleInput | undefined) {
        const oldValue = this.selectionStyle;

        if (value !== undefined) {
            try {
                this.#graph.setSelectionStyle(value);
            } catch (error: unknown) {
                elementLogger.error("the selection style was refused. Keeping the one already set.", asError(error));

                return;
            }
        }

        this.requestUpdate("selectionStyle", oldValue);
    }

    /**
     * Which algorithms to run once data has finished loading, and how.
     * @remarks
     * Run in the order given. Each entry is an algorithm -- a catalog key such as "pagerank" or
     * a 1.x address such as "graphty:pagerank" -- or an object carrying the algorithm and the
     * run options that make sense on load: `{ algorithm, params?, style?, seed?, as? }`, the same
     * options `session.runs.start` takes. `style: { size: [1, 5] }` colors AND sizes the nodes
     * by the result, exactly as it does there.
     *
     * This is the LIST; `runAlgorithmsOnLoad` is the switch that decides whether the list is
     * honored, and a switch with an empty list beside it does nothing.
     *
     * A malformed entry is refused with a `GraphtyError` coded `E_BAD_COMMAND` naming the entry
     * and its index, and the list already set is kept.
     *
     * A property only, with no HTML attribute: how markup should declare load-time runs is left
     * to a declarative child-element design rather than a JSON string in an attribute.
     * @since 2.0.0
     * @example
     * ```typescript
     * element.algorithmsOnLoad = ["degree", { algorithm: "pagerank", style: { size: [1, 5] } }];
     * element.runAlgorithmsOnLoad = true;
     * ```
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     */
    @property({ attribute: false })
    get algorithmsOnLoad(): readonly AlgorithmOnLoad[] | undefined {
        return this.#setting("data.algorithms") as readonly AlgorithmOnLoad[] | undefined;
    }
    /**
     * Sets which algorithms run once data has finished loading.
     * @throws A `GraphtyError` coded `E_BAD_COMMAND` naming the first malformed entry.
     */
    set algorithmsOnLoad(value: readonly AlgorithmOnLoad[] | undefined) {
        if (value !== undefined) {
            parseAlgorithmsOnLoad(value);
        }

        this.#setSetting("algorithmsOnLoad", this.algorithmsOnLoad, {
            data: { algorithms: value as AlgorithmOnLoad[] | undefined },
        });
    }

    /**
     * View mode controls how the graph is rendered and displayed.
     * @remarks
     * - `"2d"`: Orthographic camera, fixed top-down view
     * - `"3d"`: Perspective camera with orbit controls (default)
     * - `"ar"`: Augmented reality mode using WebXR
     * - `"vr"`: Virtual reality mode using WebXR
     *
     * VR and AR modes require WebXR support in the browser.
     * @since 1.0.0
     * @see {@link https://graphty.app/storybook/graphty-element/?path=/story/viewmode--switch-view-modes | View Mode Examples}
     * @example
     * ```typescript
     * element.viewMode = "2d";  // Switch to 2D orthographic view
     * element.viewMode = "3d";  // Switch to 3D perspective view
     * element.viewMode = "vr";  // Enter VR mode (requires WebXR support)
     * ```
     * @returns Current view mode or undefined if not set
     */
    @property({ attribute: "view-mode" })
    get viewMode(): ViewMode | undefined {
        return this.#graph.getViewMode();
    }
    /**
     * Sets the view mode. Switching between 2D and 3D is one undoable step; entering VR or AR is
     * not a step, and from 2D it switches to 3D first in the same step. A switch that fails is
     * reported as `graph-error`; `setViewMode` hands the caller the failure instead.
     */
    set viewMode(value: ViewMode | undefined) {
        const oldValue = this.viewMode;

        if (value !== undefined) {
            void this.#graph.setViewMode(value).catch((error: unknown) => {
                // A refused VR or AR entry is reported by the entry itself (context "xr"), and a
                // layout the switch could not build by the layout (context "layout").
                const reported =
                    value === "vr" || value === "ar" || (isGraphtyError(error) && error.source === "layout");
                if (!reported && cancelReasonOf(error) === undefined) {
                    this.#graph
                        .getEventManager()
                        .emitGraphError(
                            this.#graph,
                            error instanceof Error ? error : new Error(String(error)),
                            "other",
                            {
                                viewMode: value,
                            },
                        );
                }
            });
        }

        this.requestUpdate("viewMode", oldValue);
    }

    /**
     * Gets 2D layout mode (deprecated - use viewMode instead).
     * @deprecated Use viewMode instead. layout2d: true is equivalent to viewMode: "2d"
     * Specifies that the layout should be rendered in two dimensions (as
     * opposed to 3D)
     * @returns True if in 2D mode, false if 3D, undefined otherwise
     */
    @property({ attribute: "layout-2d" })
    get layout2d(): boolean | undefined {
        // Return true if viewMode is "2d", false if "3d", undefined otherwise
        const mode = this.viewMode;
        if (mode === "2d") {
            return true;
        }

        if (mode === "3d") {
            return false;
        }

        return undefined;
    }
    /**
     * Sets 2D mode (deprecated). Converts boolean to viewMode internally.
     */
    set layout2d(value: boolean | undefined) {
        elementLogger.warn(
            "layout2d is deprecated. Use viewMode instead. " +
                'layout2d: true → viewMode: "2d", layout2d: false → viewMode: "3d"',
        );

        if (value !== undefined) {
            // Convert boolean to viewMode
            this.viewMode = value ? "2d" : "3d";
        }
    }

    /**
     * What the graph is drawn against: a flat color, or a photo-dome skybox.
     * @remarks
     * A color accepts anything CSS does -- a hex string, `rgb(...)`, or a name such as
     * `whitesmoke` -- and is normalized to hex. A skybox wraps the graph in a photo dome built
     * from an image, given as a URL or a base64 PNG, and the element fires
     * `graphty-skybox-loaded` (`detail.url`) once its texture has arrived, once per new image; an
     * image that cannot be loaded fires `graphty-skybox-failed` instead, a coded failure
     * `{ code: "E_IMAGE_LOAD", params: { url } }`. Either may carry a background
     * `shader`, drawn over the color or the image; where its alpha is low, they show. With no
     * `color`, the element draws its default (`session.config.backgroundColor` says which).
     * @since 2.0.0
     * @example JavaScript property
     * ```typescript
     * element.background = { backgroundType: 'color', color: '#101014' };
     * element.background = { backgroundType: 'skybox', data: 'https://example.com/sky.jpg' };
     * element.background = { backgroundType: 'color', color: '#000000', shader: { id: 'nebula' } };
     * ```
     * @example HTML attribute (JSON string)
     * ```html
     * <graphty-element background='{"backgroundType":"color","color":"black"}'></graphty-element>
     * ```
     * @returns The background set on this element, else the one in effect
     */
    @property({
        /*
         * A JSON converter, because the documented HTML form above is a JSON object and Lit's
         * default converter hands a setter the raw attribute TEXT. Without this the attribute
         * form threw a schema error out of `attributeChangedCallback`, where it escaped as an
         * unhandled rejection rather than reaching anybody who could act on it -- the element's
         * own example for this property did not work.
         */
        converter: {
            fromAttribute: (value: string | null): GraphBackgroundConfig | undefined => {
                if (value === null) {
                    return undefined;
                }

                try {
                    return JSON.parse(value) as GraphBackgroundConfig;
                } catch {
                    elementLogger.error(
                        `the background attribute must be a JSON object, not ` +
                            `"${value}". Keeping the background already set. ` +
                            "See https://graphty.app/docs/graphty-element/attributes#background",
                    );

                    return undefined;
                }
            },
            toAttribute: (value: GraphBackgroundConfig | undefined): string | null =>
                value === undefined ? null : JSON.stringify(value),
        },
    })
    get background(): GraphBackgroundConfig | undefined {
        return this.#setting("background") as GraphBackgroundConfig | undefined;
    }
    /**
     * Sets the graph background. Applies it to the scene immediately.
     *
     * A value the schema refuses is REPORTED AND DROPPED rather than thrown, on the same terms
     * as `acceleration`: this setter is reached from `attributeChangedCallback`, and a throw
     * there escapes as an unhandled rejection that reaches nobody, leaving the page with an
     * element that never rendered. A wrong color in markup must not take the graph down.
     */
    set background(value: GraphBackgroundConfig | undefined) {
        const oldValue = this.background;

        if (value !== undefined) {
            try {
                this.#graph.setBackground(value);
            } catch (error: unknown) {
                elementLogger.error("the background was refused. Keeping the one already set.", asError(error));

                return;
            }
        }

        this.requestUpdate("background", oldValue);
    }

    /**
     * What the map under the `location-map` layout is doing: its source, `state` (`off`, `loading`,
     * `ready`, or `fallback` when its pictures failed and the bundled world image shows instead), and
     * `attribution`, the credits of everything drawn, as data: the element never draws them over the
     * canvas, and a page may show them elsewhere (an About dialog).
     * @since 3.31.0
     * @returns The status
     */
    get basemapStatus(): BasemapStatus {
        return this.#graph.basemapStatus;
    }

    /**
     * How the active `location-map` layout lays out its map: the surface, the box a flat map
     * shows or a globe's radius, where it read the locations (the columns it used, the half of a
     * pair it found itself, or the column and its format), and the ids of the nodes it could not
     * place. Null while no map layout has drawn.
     * @since 3.31.0
     * @returns The facts, or null
     */
    get mapFrame(): MapFrameFact | null {
        return this.#graph.mapFrame;
    }

    /**
     * How the globe under the `location-map` layout looks beyond its map.
     * @remarks
     * Three parts, each off unless set: `atmosphere` (a thin blue glow of air around the rim),
     * `sun` (where the sun is overhead; the far side is drawn dark) and `background` (a color
     * the canvas is cleared to while the globe is drawn, in place of the graph's own background).
     * A 2D map ignores it. A preference of this view, not saved with the project.
     * @since 3.31.0
     * @example
     * ```typescript
     * element.globeLook = { atmosphere: true, background: "#05070d" };
     * ```
     * @returns The look
     */
    @property({ attribute: false })
    get globeLook(): GlobeLook {
        return this.#graph.getGlobeLook();
    }
    /**
     * Sets how the globe looks.
     */
    set globeLook(value: GlobeLook) {
        const oldValue = this.globeLook;
        this.#graph.setGlobeLook(value ?? {});
        this.requestUpdate("globeLook", oldValue);
    }

    /**
     * How long every animated camera move takes, in milliseconds.
     * @remarks
     * Fitting the graph, a preset view and the glide to a picked node each animate over their own
     * time. Set, every one takes this long instead; 0 moves the camera at once, which a page sets
     * when its reader prefers reduced motion (`matchMedia("(prefers-reduced-motion: reduce)")`).
     * Unset (the default), each move keeps its own. A preference of this view, not saved with the
     * project.
     * @since 3.31.0
     * @example
     * ```typescript
     * element.cameraTransitionDuration = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : undefined;
     * ```
     * @returns The duration, or undefined
     */
    @property({ attribute: "camera-transition-duration", type: Number })
    get cameraTransitionDuration(): number | undefined {
        return this.#graph.getCameraTransitionDuration();
    }
    /**
     * Sets how long camera moves take.
     */
    set cameraTransitionDuration(value: number | undefined) {
        const oldValue = this.cameraTransitionDuration;
        this.#graph.setCameraTransitionDuration(
            value === undefined || value === null || !Number.isFinite(value) ? undefined : value,
        );
        this.requestUpdate("cameraTransitionDuration", oldValue);
    }

    /**
     * Whether the graph reduces motion for its reader.
     * @remarks
     * True: every camera move (fitting the graph, a preset view, the glide to a picked node)
     * jumps to its end, `autoRotate` holds still, a layout transition is skipped, and a running
     * layout is drawn once it has settled instead of moving into place. `"auto"`: the same while
     * the platform asks for reduced motion (`prefers-reduced-motion: reduce`), following it as it
     * changes. False (the default): nothing changes. As an attribute, `reduced-motion` alone or
     * `reduced-motion="true"` is true, and `reduced-motion="auto"` is `"auto"`. A preference of
     * this view, not saved with the project.
     * @since 3.54.0
     * @example
     * ```html
     * <graphty-element reduced-motion="auto"></graphty-element>
     * ```
     * @returns true, false or "auto"
     */
    @property({
        attribute: "reduced-motion",
        converter: (value: string | null): boolean | "auto" => {
            if (value === "auto") {
                return "auto";
            }

            return value !== null && value !== "false";
        },
    })
    get reducedMotion(): boolean | "auto" {
        return this.#graph.getReducedMotion();
    }
    /**
     * Sets whether the graph reduces motion.
     */
    set reducedMotion(value: boolean | "auto") {
        const oldValue = this.reducedMotion;
        this.#graph.setReducedMotion(value);
        this.requestUpdate("reducedMotion", oldValue);
    }

    /**
     * Which of the background's colors the canvas is cleared to.
     * @remarks
     * `"light"` (the default) draws the background's `color`; `"dark"` draws its `darkColor`
     * (absent, `DEFAULT_DARK_BACKGROUND_COLOR`, a near-black gray); `"auto"` follows the page's
     * `prefers-color-scheme` and repaints when it changes, with nothing reloaded. A preference of
     * this view, not saved with the project. Anything else is refused and the scheme kept.
     * @since 3.58.0
     * @example
     * ```html
     * <graphty-element color-scheme="auto"></graphty-element>
     * ```
     * @returns "light", "dark" or "auto"
     */
    @property({ attribute: "color-scheme" })
    get colorScheme(): ColorScheme {
        return this.#graph.getColorScheme();
    }
    /**
     * Sets which background color the canvas draws.
     */
    set colorScheme(value: ColorScheme) {
        const oldValue = this.colorScheme;
        try {
            this.#graph.setColorScheme(value);
        } catch (error) {
            elementLogger.error("the colorScheme was refused. Keeping the one already set.", asError(error));
            return;
        }

        this.requestUpdate("colorScheme", oldValue);
    }

    /**
     * How far the camera starts from the graph, in scene units.
     * @remarks
     * Set, it places the 3D camera at this distance from the orbit center (never closer than the
     * minimum zoom distance) and gives the 2D camera the same view height, and the element stops
     * framing the graph on its own after a data load or a layout change. `zoomToFit()` still
     * frames it when called. Unset (the default), every load is framed to fit. Setting it on a
     * running graph moves the camera.
     * @since 2.0.0
     * @example
     * ```typescript
     * element.startingCameraDistance = 60;
     * ```
     * @returns The distance, or undefined when none has been set on this element
     */
    @property({ attribute: "starting-camera-distance", type: Number })
    get startingCameraDistance(): number | undefined {
        return this.#startingCameraDistance;
    }
    /**
     * Sets the starting camera distance.
     */
    set startingCameraDistance(value: number | undefined) {
        const oldValue = this.#startingCameraDistance;

        try {
            // A removed attribute arrives as null, and means "no distance": frame to fit again.
            this.#graph.setStartingCameraDistance(value ?? undefined);
        } catch (error: unknown) {
            elementLogger.error(
                "the starting camera distance was refused. Keeping the one already set.",
                asError(error),
            );

            return;
        }

        this.#startingCameraDistance = value;
        this.requestUpdate("startingCameraDistance", oldValue);
    }

    /**
     * Whether the camera frames the graph on its own after a data load or a layout change.
     * @remarks
     * On (the default), every load and layout change is framed to fit, as long as no
     * `startingCameraDistance` is set. Off, a load or a layout change leaves the camera where it
     * is, and a re-frame already following a moving layout stops. `zoomToFit()` frames the graph
     * either way. A preference of this view, not part of the project: switching it records no
     * undo step and is not saved in a project file. Independent of `startingCameraDistance`, so
     * turning framing off needs no invented distance.
     *
     * The attribute is on unless it reads `"false"`: `auto-frame="false"` turns framing off, and
     * removing the attribute turns it back on.
     * @since 3.10.0
     * @example
     * ```typescript
     * reframe.onchange = () => {
     *     element.autoFrame = reframe.checked;
     * };
     * ```
     * ```html
     * <graphty-element auto-frame="false"></graphty-element>
     * ```
     * @returns True when the camera frames each load and layout change
     */
    @property({
        attribute: "auto-frame",
        converter: {
            fromAttribute: (value: string | null): boolean => value !== "false",
        },
    })
    get autoFrame(): boolean {
        return this.#graph.getAutoFrame();
    }
    /**
     * Switches the camera's own framing on or off.
     */
    set autoFrame(value: boolean) {
        const oldValue = this.autoFrame;
        this.#graph.setAutoFrame(value);
        this.requestUpdate("autoFrame", oldValue);
    }

    /**
     * Whether the mouse wheel zooms toward the point under the pointer.
     * @remarks
     * Off (the default), the wheel zooms toward the center of the view. On, it zooms toward the
     * point under the pointer, so a node under the pointer stays under it while the view grows or
     * shrinks around it; in 3D the point is taken on the plane through the point the camera turns
     * about. A preference of this view, not part of the project: switching it records no undo step
     * and is not saved in a project file.
     *
     * The attribute is off unless it is present and not `"false"`.
     * @since 3.32.0
     * @example
     * ```typescript
     * element.zoomToPointer = true;
     * ```
     * ```html
     * <graphty-element zoom-to-pointer></graphty-element>
     * ```
     * @returns True when the wheel zooms toward the pointer
     */
    @property({
        attribute: "zoom-to-pointer",
        converter: {
            fromAttribute: (value: string | null): boolean => value !== null && value !== "false",
        },
    })
    get zoomToPointer(): boolean {
        return this.#graph.getZoomToPointer();
    }
    /**
     * Switches zooming toward the pointer on or off.
     */
    set zoomToPointer(value: boolean) {
        const oldValue = this.zoomToPointer;
        this.#graph.setZoomToPointer(value);
        this.requestUpdate("zoomToPointer", oldValue);
    }

    /**
     * Where the camera keys (the arrows, W, A, S, D and the others in `CANVAS_KEY_DESCRIPTORS`)
     * are heard besides the focused canvas.
     * @remarks
     * Null (the default), only the focused canvas answers them, so a click on anything else on the
     * page stops them until the canvas is clicked again. Set to `document` (or any element around
     * the graph), they keep working while focus is anywhere inside it, except in a control that
     * takes those keys itself: a text field, a select, a list, a menu, a slider, a tab list, a
     * tree, a grid, editable text or a modal dialog. A press already handled (`defaultPrevented`)
     * is left alone too. With two graphs on one root, both answer. A preference of this view, not
     * part of the project: no undo step, not saved. A property only; it has no attribute.
     * @since 3.40.0
     * @example
     * ```typescript
     * element.cameraKeysRoot = document;
     * ```
     * @returns The root, or null for the focused canvas only
     */
    @property({ attribute: false })
    get cameraKeysRoot(): CameraKeysRoot | null {
        return this.#graph.getCameraKeysRoot();
    }
    /**
     * Sets where the camera keys are heard besides the focused canvas.
     */
    set cameraKeysRoot(value: CameraKeysRoot | null) {
        const oldValue = this.cameraKeysRoot;
        this.#graph.setCameraKeysRoot(value);
        this.requestUpdate("cameraKeysRoot", oldValue);
    }

    /**
     * Whether the camera was placed since the element last framed the graph on its own.
     * @remarks
     * True once the reader zooms, turns or pans the view with the mouse, a touch or a key, or the
     * camera state is set, until the next data load or layout change asks for framing again.
     * While it is true the element's own framing leaves the camera alone. A consumer that frames
     * the graph on its own initiative -- when a key laid over the canvas grows over a node, say --
     * checks it too, so it never takes the reader's zoom away. `zoomToFit()` frames the graph
     * either way.
     * @since 3.26.0
     * @example
     * ```typescript
     * if (element.autoFrame && !element.cameraPlaced && element.nodesInRect(keyBox).length > 0) {
     *     element.zoomToFit();
     * }
     * ```
     * @returns True while the camera stands where somebody placed it
     */
    get cameraPlaced(): boolean {
        return this.#graph.isCameraPlaced();
    }

    /**
     * How the 3D nodes are lit.
     * @remarks
     * - `"studio"` (the default): a light that follows the camera, a soft fill with a light ground,
     *   and a rim that lifts each node's own color toward its edge. No side of a node goes dark from
     *   any angle, and no pixel is lifted to white: the brightest is about 1.07 times the style
     *   color's lightness.
     * - `"headlight"`: the same lights without the rim. Never brighter than the style color.
     * - `"matte"`: one soft light from above, no highlight. A lit face is exactly the style color
     *   at most; shapes read flatter and darker than `"studio"`.
     * - `"flat"`: unlit. Every pixel of a node is exactly its style color, with a thin dark
     *   outline.
     *
     * 2D view is always drawn flat. Switching takes effect on the next frame. A preference of
     * this view, not part of the project: switching it records no undo step and is not saved in a
     * project file. A value that is not one of the four is reported and ignored.
     * @since 3.25.0
     * @example
     * ```html
     * <graphty-element lighting="flat"></graphty-element>
     * ```
     * ```typescript
     * element.lighting = "matte";
     * ```
     * @returns The lighting in effect
     */
    @property({ attribute: "lighting" })
    get lighting(): Lighting {
        return this.#graph.getLighting();
    }
    /**
     * Sets how the 3D nodes are lit.
     */
    set lighting(value: Lighting) {
        const oldValue = this.lighting;

        try {
            // A removed attribute arrives as null, and means the default.
            this.#graph.setLighting(value ?? DEFAULT_LIGHTING);
        } catch (error: unknown) {
            elementLogger.error("the lighting was refused. Keeping the one already set.", asError(error));

            return;
        }

        this.requestUpdate("lighting", oldValue);
    }

    /**
     * Margins of the canvas that something laid over it covers, such as a key or a toolbar, in CSS
     * pixels per side.
     * @remarks
     * Every fit keeps the graph out of them: the framing after a load or a layout change,
     * `zoomToFit()`, and the `fitToGraph` camera view. In 3D the camera also centers what it looks
     * at on the part left free. Changing them moves nothing: what is drawn stays where it is, and
     * the next fit keeps clear of the new margins. A fit whose picture is not final yet is not
     * done: margins set then are framed before `waitForStableFrame()` resolves. To frame the graph at once only when the
     * overlay now hides a node, ask {@link nodesInRect} for its rectangle and call `zoomToFit()`,
     * unless {@link cameraPlaced} says the reader has placed the camera since the last framing.
     * A preference of this view, not part of the project: not saved in a project file. A side
     * left out is 0.
     * @since 3.17.0
     * @example
     * ```typescript
     * // A key 260 pixels wide sits over the canvas's left edge.
     * element.viewInsets = { left: 260 };
     * ```
     * @returns The insets in force, every side filled in
     */
    @property({ attribute: false })
    get viewInsets(): ViewInsets {
        return this.#graph.getViewInsets();
    }
    /**
     * Sets the view insets.
     */
    set viewInsets(value: ViewInsets | undefined) {
        const oldValue = this.viewInsets;
        this.#graph.setViewInsets(value);
        this.requestUpdate("viewInsets", oldValue);
    }

    /**
     * Whether to run the algorithms listed in `algorithmsOnLoad` once data has loaded.
     * @remarks
     * A boolean attribute: its presence turns it on, as `hidden` does. It was read as a string,
     * so `<graphty-element run-algorithms-on-load>` handed the setter "" -- which is false -- and
     * the documented HTML form ran nothing.
     * @returns The value set on this element, else the value in effect (undefined when that is none)
     */
    @property({ attribute: "run-algorithms-on-load", type: Boolean })
    get runAlgorithmsOnLoad(): boolean | undefined {
        return this.#setting("runAlgorithmsOnLoad") as boolean | undefined;
    }
    /**
     * Sets whether to run algorithms when a style template loads. Updates graph configuration.
     */
    set runAlgorithmsOnLoad(value: boolean | undefined) {
        this.#setSetting("runAlgorithmsOnLoad", this.runAlgorithmsOnLoad, { runAlgorithmsOnLoad: value ?? undefined });
    }

    #historyKeys = true;

    /**
     * Whether the element handles the undo keys itself: Ctrl+Z (Cmd+Z on macOS) undoes one step
     * and Ctrl+Shift+Z or Ctrl+Y redoes it, while the graph's canvas has keyboard focus. On by
     * default. A handled key has its default prevented, so a host page binding the same keys
     * skips a keydown whose `defaultPrevented` is set; or turns this off with
     * `history-keys="false"` and calls `session.undo()` itself.
     * @returns Whether the undo keys are handled.
     * @since 3.0.0
     */
    @property({
        attribute: "history-keys",
        converter: { fromAttribute: (value: string | null) => value !== "false" },
    })
    get historyKeys(): boolean {
        return this.#historyKeys;
    }
    /**
     * Turns the element's own undo keys on or off.
     */
    set historyKeys(value: boolean) {
        const oldValue = this.#historyKeys;
        this.#historyKeys = value;
        this.#graph.input.updateConfig({ historyKeys: value });
        this.requestUpdate("historyKeys", oldValue);
    }

    #enableDetailedProfiling?: boolean;

    /**
     * Enable detailed performance profiling.
     * When enabled, hierarchical timing and advanced statistics will be collected.
     * Access profiling data via graph.getStatsManager().getSnapshot() or
     * graph.getStatsManager().reportDetailed().
     * @returns Boolean flag or undefined if not set
     */
    @property({ attribute: "enable-detailed-profiling", type: Boolean })
    get enableDetailedProfiling(): boolean | undefined {
        return this.#enableDetailedProfiling;
    }
    /**
     * Sets detailed profiling mode. Enables hierarchical timing and advanced stats collection.
     */
    set enableDetailedProfiling(value: boolean | undefined) {
        const oldValue = this.#enableDetailedProfiling;
        this.#enableDetailedProfiling = value;

        if (value !== undefined) {
            this.#graph.enableDetailedProfiling = value;
        }

        this.requestUpdate("enableDetailedProfiling", oldValue);
    }

    /**
     * XR (VR/AR) configuration.
     * Controls XR UI buttons, VR/AR mode settings, and input handling.
     * @example
     * ```typescript
     * element.xr = {
     *   enabled: true,
     *   ui: {
     *     enabled: true,
     *     position: 'bottom-right',
     *     showAvailabilityWarning: true,  // Show warning if XR unavailable
     *     unavailableLabel: 'VR / AR NICHT VERFUEGBAR'  // Its text
     *   },
     *   input: {
     *     handTracking: true,
     *     zAxisAmplification: 10
     *   }
     * };
     * ```
     * @returns XR configuration object or undefined if not set
     */
    @property({ attribute: false })
    get xr(): PartialXRConfig | undefined {
        return this.#xr;
    }
    /**
     * Sets XR configuration. Updates VR/AR settings and UI options.
     */
    set xr(value: PartialXRConfig | undefined) {
        const oldValue = this.#xr;
        this.#xr = value;

        // Forward to Graph method
        if (value !== undefined) {
            this.#graph.setXRConfig(value);
        }

        this.requestUpdate("xr", oldValue);
    }

    /**
     * Capture a screenshot of the current graph visualization.
     * @param options - Screenshot options (format, resolution, destinations, etc.)
     * @returns Promise resolving to ScreenshotResult with blob and metadata
     * @example
     * ```typescript
     * const el = document.querySelector('graphty-element');
     *
     * // Basic PNG screenshot
     * const result = await el.captureScreenshot();
     *
     * // High-res JPEG with download
     * const result = await el.captureScreenshot({
     *   format: 'jpeg',
     *   multiplier: 2,
     *   destination: { download: true }
     * });
     *
     * // Copy to clipboard
     * const result = await el.captureScreenshot({
     *   destination: { clipboard: true }
     * });
     * ```
     */
    async captureScreenshot(options?: ScreenshotOptions): Promise<ScreenshotResult> {
        return this.#graph.captureScreenshot(options);
    }

    /**
     * Export the graph as it is drawn now as a vector figure, an SVG or a PDF file for a paper or a slide.
     *
     * Every visible node is a filled shape where the canvas draws it, in its color; every visible
     * edge is a line; every label on screen is text, not pixels, so it can be edited and searched;
     * and `legend` draws the same key `captureScreenshot` draws, as text too. The figure is the
     * canvas's size in CSS pixels and lines up with a screenshot taken at the same moment. It waits
     * for the finished picture first, as {@link Graphty.waitForStableFrame} does, and rejects as it
     * does.
     * @param options - The format (`"svg"` or `"pdf"`), the key, the background and an optional download.
     * @returns The file as a Blob of type `image/svg+xml` or `application/pdf`, its size, and whether it was downloaded.
     * @throws A `GraphtyError`: `E_BAD_COMMAND` for a format other than `"svg"` or `"pdf"` (`details.field`
     *   is `"format"`), `E_CAPTURE_FAILED` when there is no camera to draw from.
     * @since 3.40.0
     * @example
     * ```typescript
     * const figure = await element.exportFigure({ legend: true });
     * const svg = await figure.blob.text();
     * // or hand it straight to the reader:
     * await element.exportFigure({ legend: true, download: true, downloadFilename: "figure.svg" });
     * ```
     */
    async exportFigure(options?: FigureOptions): Promise<FigureResult> {
        await this.#graph.waitForStableFrame();
        // Loaded on first use: most pages never export a figure.
        const { exportFigure } = await import("./screenshot/figure.js");
        return exportFigure(this.#graph, options);
    }

    /**
     * One node of a shape and color drawn alone, exactly as the graph draws its nodes (the same
     * mesh, material and lighting), on a transparent background: a picture of a 3D shape for a
     * key, a legend or a picker. Each picture is drawn once and kept, by shape, color, size, 2D or
     * 3D and lighting.
     * @param options - The shape (`node.shape`'s values), its color (a mid gray when left out) and
     *     the picture's size in pixels (32 when left out).
     * @returns The picture as a PNG data URL.
     * @example
     * ```typescript
     * const img = document.createElement("img");
     * img.src = await element.nodeThumbnail({ shape: "icosahedron", color: "#0072B2" });
     * ```
     */
    async nodeThumbnail(options: NodeThumbnailOptions): Promise<string> {
        return this.#graph.nodeThumbnail(options);
    }

    /**
     * One node drawn as a model, alone, exactly as the graph draws it, on a transparent background:
     * a preview of a model file for a picker or a gallery. Waits for the model to settle. Each
     * picture is drawn once and kept, by the model's files, size, style values, 2D or 3D and lighting.
     * @param ref - What `node.model` takes: an asset id from `session.assets.add`, a sample's id,
     *     or a URL the session holds.
     * @param options - The picture's size in pixels (32 when left out) and the node's style values
     *     (`node.color` and the `node.model*` settings) as a layer's `set` holds them.
     * @returns The picture as a PNG data URL.
     * @throws GraphtyError `E_MODEL_UNKNOWN_ASSET` when the session holds nothing under `ref`; for a
     *     rejected model or one waiting for parts, its first problem's code and params (with
     *     `standInMissing`, a model waiting only for pictures or materials is drawn without them).
     * @example
     * ```typescript
     * const asset = await element.session.assets.add(input.files);
     * img.src = await element.modelThumbnail(asset.id, { size: 160 });
     * ```
     */
    async modelThumbnail(ref: string, options?: ModelThumbnailOptions): Promise<string> {
        return this.#graph.modelThumbnail(ref, options);
    }

    /**
     * One node drawn as a model, live, in a canvas that fills an element of yours (a sized `div`):
     * the reader turns it by dragging, zooms
     * with the wheel or a pinch, and turns it with the arrow keys while the canvas has focus, and a
     * clip named by `node.modelAnimation` plays at `node.modelAnimationSpeed`. For a model picker or
     * an import dialog. The preview draws with its own small WebGL context until you dispose it.
     * @param ref - What `node.model` takes: an asset id from `session.assets.add`, a sample's id,
     *     or a URL the session holds.
     * @param host - The element the preview's canvas fills; size it with CSS. The canvas is
     *     `preview.canvas`, for you to label; `dispose` removes it.
     * @param options - The node's style values (`node.color`, the `node.model*` settings,
     *     `node.unlit`, `node.wireframe`) and `standInMissing`, as for `modelThumbnail`.
     * @returns The preview, once the model is drawn: `update(style)` redraws it with other values,
     *     keeping the reader's view; `resetView()`; `dispose()`.
     * @throws GraphtyError the same codes as `modelThumbnail`.
     * @example
     * ```typescript
     * const asset = await element.session.assets.add(input.files);
     * const preview = await element.modelPreview(asset.id, box, { style: { "node.color": "#e63946" } });
     * preview.canvas.setAttribute("aria-label", "Model preview, drag to turn");
     * await preview.update({ "node.modelAnimation": "Walk" });
     * preview.dispose();
     * ```
     */
    async modelPreview(ref: string, host: HTMLElement, options?: ModelPreviewOptions): Promise<ModelPreview> {
        return this.#graph.modelPreview(ref, host, options);
    }

    /**
     * Whether a model can be drawn, without drawing it on screen: for a model picker that marks the
     * files of a set it cannot draw before the reader steps to them. The model is loaded and built
     * once, as a node would draw it, and freed; the answer is kept by the model's files.
     * @param ref - What `node.model` takes: an asset id, a sample's id, or a URL the session holds.
     * @param options - `signal` to stop waiting; `standInMissing` to count a model waiting only for
     *     pictures or materials as drawable, as `modelThumbnail` draws it.
     * @returns `{ drawable: true }`; `{ drawable: false, failure }` with the code `modelThumbnail`
     *     would reject with; or `{ drawable: null }` when nothing is drawn here (no WebGL).
     * @example
     * ```typescript
     * const check = await element.checkModel(asset.id);
     * if (check.drawable === false) console.warn(check.failure?.code);
     * ```
     */
    async checkModel(ref: string, options?: ModelCheckOptions): Promise<ModelCheck> {
        return this.#graph.checkModel(ref, options);
    }

    /**
     * Check if screenshot can be captured with given options.
     * @param options - Screenshot options to validate
     * @returns Promise<CapabilityCheck> - Result indicating whether screenshot is supported
     * @example
     * ```typescript
     * const el = document.querySelector('graphty-element');
     *
     * // Check if 4x multiplier is supported
     * const check = await el.canCaptureScreenshot({ multiplier: 4 });
     * if (!check.supported) {
     *   alert(`Cannot capture: ${check.reason}`);
     * } else if (check.warnings) {
     *   console.warn('Warnings:', check.warnings);
     * }
     * ```
     */
    async canCaptureScreenshot(
        options?: ScreenshotOptions,
    ): Promise<import("./screenshot/capability-check.js").CapabilityCheck> {
        return this.#graph.canCaptureScreenshot(options);
    }

    /**
     * Record a video: a still recording, or a tour.
     *
     * A still recording lasts `duration`. A tour recording (`tour`: a saved tour's name, a tour, or
     * stops, as `playTour` takes) opens on the first stop, lasts as long as the tour unless
     * `duration` is given, and puts the camera back afterwards. A tour stop's `duration` is the
     * flight to it; the recording's `duration` is the whole video's length.
     * @param options - What to record and how.
     * @returns Promise<AnimationResult> - Result with video blob and metadata
     * @throws A `GraphtyError`: `E_BAD_COMMAND` for conflicting or missing options or a tour with
     *     no stops, the problem `planTour` reports for a tour that cannot be played,
     *     `E_UNSUPPORTED` `{ reason: "xr", mode }` while immersive, `E_CANCELED` when canceled
     *     (`signal`, `cancelAnimationCapture()`), and `E_CAPTURE_FAILED` `{ media: "video", reason }`
     *     when the tab is hidden, the canvas is resized or the tour ends early.
     * @example
     * ```typescript
     * const el = document.querySelector('graphty-element');
     *
     * // A 5-second still video
     * const still = await el.captureAnimation({ duration: 5000 });
     *
     * // A saved tour, as long as the tour, saved as a file
     * await el.captureAnimation({ tour: "intro", destination: { download: true } });
     * ```
     */
    async captureAnimation(
        options: import("./video/VideoCapture.js").AnimationOptions,
    ): Promise<import("./video/VideoCapture.js").AnimationResult> {
        return this.#graph.captureAnimation(options);
    }

    /**
     * Cancel an ongoing animation capture.
     * @returns true if a capture was canceled, false if no capture was in progress
     * @example
     * ```typescript
     * const el = document.querySelector("graphty-element");
     *
     * // Start a 10-second capture
     * const capturePromise = el.captureAnimation({
     *   duration: 10000,
     *   fps: 30,
     *   cameraMode: 'stationary'
     * });
     *
     * // Cancel after 2 seconds
     * setTimeout(() => {
     *   const wasCanceled = el.cancelAnimationCapture();
     *   console.log('Canceled:', wasCanceled);
     * }, 2000);
     *
     * // Handle the cancellation
     * try {
     *   await capturePromise;
     * } catch (error) {
     *   if (isGraphtyError(error) && error.code === 'E_CANCELED') {
     *     console.log('Capture was canceled by user');
     *   }
     * }
     * ```
     */
    cancelAnimationCapture(): boolean {
        return this.#graph.cancelAnimationCapture();
    }

    /**
     * End an ongoing animation capture now and keep what was recorded: the `captureAnimation`
     * promise resolves with the video so far (and downloads it when it was asked to), where
     * `cancelAnimationCapture` throws it away. Pair it with a long `duration` to record until
     * the reader stops.
     * @returns true if a capture was stopped, false if no capture was in progress
     * @example
     * ```typescript
     * const el = document.querySelector("graphty-element");
     * const recording = el.captureAnimation({ duration: 300_000, cameraMode: "stationary", download: true });
     * stopButton.onclick = () => el.stopAnimationCapture();
     * await recording; // the video so far, downloaded
     * ```
     */
    stopAnimationCapture(): boolean {
        return this.#graph.stopAnimationCapture();
    }

    /**
     * Stop the camera's animated moves: the one under way stops where the camera is now, moves
     * still waiting their turn are dropped, and a tour playing (`playTour`) ends. Every caller
     * awaiting one of them resolves.
     * @returns True if a camera move or tour was canceled, false if none was under way or waiting
     */
    cancelCameraAnimation(): boolean {
        return this.#graph.cancelCameraAnimation();
    }

    /**
     * Play a camera tour: fly to each stop in turn and hold there, in 2D or in 3D. A tour is a
     * saved tour's name (`session.tours`), a tour, or stops given inline. A stop names a view (a
     * camera view or one saved in `session.views`), gives a camera state, or gives a 3D `position`
     * and `target`; `duration` is the flight to it and `hold` the time spent there, in
     * milliseconds, both taken as given (under reduced motion a flight is a cut held for its
     * time). A stop may instead be a pause, `{ pause }` in milliseconds, which waits where the
     * camera is. Every stop is checked before the camera moves. Auto-rotate and following the
     * selection wait while a tour plays.
     *
     * It always resolves, with how it ended: `"finished"`; `"canceled"` by `signal` or
     * `cancelCameraAnimation()`; `"interrupted"` by the reader's drag, pinch, wheel, camera key or
     * press on the canvas (the camera stays where the reader left it); `"replaced"` by another
     * tour, a recording, `setCameraState`, `applyCameraView` or a screenshot with a `camera`; or
     * `"mode-changed"` by a switch between 2D, 3D and immersive. `tour-progress` marks each stop
     * and phase; `tour-ended` says how it ended.
     * @param tour - A saved tour's name, a tour, or stops.
     * @param options - How to fly.
     * @param options.easing - The easing of each flight; wins over the tour's own. Default `"easeInOut"`.
     * @param options.restoreCamera - Put the camera back where it was when the tour finishes.
     *     Default false.
     * @param options.signal - Ends the tour as `"canceled"` when it aborts.
     * @returns How the tour ended.
     * @throws A `GraphtyError` with the problem `planTour` reports: `E_BAD_COMMAND`
     *     `{ missing, available }` for an unknown tour name or `{ reason: "no-stops" }`,
     *     `E_UNKNOWN_CAMERA` `{ name, available, stop }`, `E_UNSUPPORTED` `{ reason: "mode", ... }`
     *     or `{ reason: "xr", mode }`, or `E_OPTION_RANGE` `{ option, stop }`.
     * @example
     * ```typescript
     * const el = document.querySelector("graphty-element");
     * await el.session.views.save([{ name: "cluster-a" }]); // the current camera
     * await el.session.tours.save([{ name: "intro", tour: { stops: [
     *     { view: "fitToGraph", hold: 2000 },
     *     { view: "cluster-a", duration: 1500, hold: 3000 },
     * ] } }]);
     * const { reason } = await el.playTour("intro", { restoreCamera: true });
     * ```
     */
    async playTour(
        tour: import("./camera/tour.js").TourInput,
        options?: {
            easing?: import("./camera/tour.js").EasingName;
            restoreCamera?: boolean;
            signal?: AbortSignal;
        },
    ): Promise<{
        /** How the tour ended. */
        reason: import("./camera/tour.js").TourEndReason;
    }> {
        return this.#graph.playTour(tour, options);
    }

    /**
     * Check and time a tour without moving anything: the advanced path, for an editor that shows a
     * tour's length and its broken stops before playing. `playTour` and `captureAnimation` refuse
     * with the same problem, so a caller that only plays needs no plan. Plan again on
     * `views-changed`, which fires whenever anything a plan reads may have changed.
     * @param tour - A saved tour's name (`session.tours`), a tour, or stops given inline.
     * @returns `totalMs` (the sum of the authored flights and holds), `playable`, each stop's
     *     `startMs`, `duration`, `hold` and `problem` (as `viewProblem` answers, plus `stop`), and the
     *     tour's own `problem` (`{ reason: "no-stops" }`, `{ missing, available }` or `xr`).
     * @since 3.58.0
     * @example
     * ```typescript
     * const plan = element.planTour("intro");
     * lengthLabel.textContent = `${plan.totalMs / 1000} s`;
     * playButton.disabled = !plan.playable;
     * ```
     */
    planTour(tour: import("./camera/tour.js").TourInput): import("./camera/tour.js").TourPlan {
        return this.#graph.planTour(tour);
    }

    /**
     * Check if animation capture is in progress.
     * @returns true if a capture is currently running
     */
    isAnimationCapturing(): boolean {
        return this.#graph.isAnimationCapturing();
    }

    /**
     * Estimate performance and potential issues for animation capture. Absent `width` and `height`
     * are the canvas's pixel size; an absent `duration` is the tour's planned length.
     * @param options - The recording's length or tour, frame rate, size and bitrate.
     * @returns Promise<CaptureEstimate> - Estimation result
     * @example
     * ```typescript
     * const el = document.querySelector("graphty-element");
     *
     * const estimate = await el.estimateAnimationCapture({
     *   duration: 5000,
     *   fps: 60,
     *   width: 3840,
     *   height: 2160
     * });
     *
     * if (estimate.likelyToDropFrames) {
     *   console.warn(`May drop frames. Try ${estimate.recommendedFps}fps instead.`);
     * }
     * ```
     */
    async estimateAnimationCapture(
        options: Pick<
            import("./video/VideoCapture.js").AnimationOptions,
            "duration" | "fps" | "width" | "height" | "videoBitrate" | "tour"
        >,
    ): Promise<import("./video/estimation.js").CaptureEstimate> {
        return this.#graph.estimateAnimationCapture(options);
    }

    /**
     * View Mode API
     */

    /**
     * Get the current view mode.
     * @returns The current view mode ("2d", "3d", "ar", or "vr")
     * @example
     * ```typescript
     * const mode = element.getViewMode();
     * console.log(`Current mode: ${mode}`); // "3d"
     * ```
     */
    getViewMode(): ViewMode {
        return this.#graph.getViewMode();
    }

    /**
     * Set the view mode.
     * Changes the rendering dimension and camera system.
     * @param mode - The view mode to set ("2d", "3d", "ar", or "vr")
     * @returns Promise that resolves when the mode switch is complete
     * @example
     * ```typescript
     * // Switch to 2D orthographic view
     * await element.setViewMode("2d");
     *
     * // Switch to VR mode
     * await element.setViewMode("vr");
     * ```
     */
    async setViewMode(mode: ViewMode): Promise<void> {
        return this.#graph.setViewMode(mode);
    }

    /**
     * Check if VR mode is supported on this device/browser.
     * Returns true if WebXR is available and VR sessions are supported.
     *
     * Use this to conditionally show/hide VR controls or display
     * appropriate messaging to users.
     * @returns Promise resolving to true if VR is supported
     * @example
     * ```typescript
     * const vrButton = document.querySelector('#vr-button');
     * const vrSupported = await element.isVRSupported();
     * if (!vrSupported) {
     *   vrButton.disabled = true;
     *   vrButton.title = "VR not available on this device";
     * }
     * ```
     */
    async isVRSupported(): Promise<boolean> {
        return this.#graph.isVRSupported();
    }

    /**
     * Check if AR mode is supported on this device/browser.
     * Returns true if WebXR is available and AR sessions are supported.
     *
     * Use this to conditionally show/hide AR controls or display
     * appropriate messaging to users.
     * @returns Promise resolving to true if AR is supported
     * @example
     * ```typescript
     * const arButton = document.querySelector('#ar-button');
     * const arSupported = await element.isARSupported();
     * if (!arSupported) {
     *   arButton.disabled = true;
     *   arButton.title = "AR not available on this device";
     * }
     * ```
     */
    async isARSupported(): Promise<boolean> {
        return this.#graph.isARSupported();
    }

    /**
     * Get current camera state (supports both 2D and 3D)
     * @returns Current camera state including position, target, zoom, etc.
     */
    getCameraState(): import("./screenshot/types.js").CameraState {
        return this.#graph.getCameraState();
    }

    /**
     * Set camera state (supports both 2D and 3D).
     *
     * The state must fit the drawing mode: one with a `mode` applies only in that mode, and one
     * without applies in each mode it holds a member of (2D reads `zoom`, `pan` and `rotation`; 3D
     * reads `position`, `target`, `alpha`, `beta`, `radius`, `pivotRotation`, `cameraDistance` and
     * `fov`). To jump to a named view, use `applyCameraView`.
     * @param state - Camera state to apply or preset name
     * @param options - Animation options
     * @returns Promise that resolves when the camera state is applied (or animation completes)
     * @throws A `GraphtyError` with `E_UNSUPPORTED` `{ reason: "mode", name?, modes, mode }` for a
     *     state that does not fit the drawing mode, or `{ reason: "xr", mode }` while immersive.
     */
    async setCameraState(
        state: import("./screenshot/types.js").CameraState | { preset: string },
        options?: import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        return this.#graph.setCameraState(state, options);
    }

    /**
     * Set camera position (3D)
     * @param position - Target position {x, y, z}
     * @param position.x - X coordinate
     * @param position.y - Y coordinate
     * @param position.z - Z coordinate
     * @param options - Animation options
     * @returns Promise that resolves when the position is applied (or animation completes)
     */
    async setCameraPosition(
        position: { x: number; y: number; z: number },
        options?: import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        return this.#graph.setCameraPosition(position, options);
    }

    /**
     * Set camera target (3D)
     * @param target - Target point to look at {x, y, z}
     * @param target.x - X coordinate
     * @param target.y - Y coordinate
     * @param target.z - Z coordinate
     * @param options - Animation options
     * @returns Promise that resolves when the target is applied (or animation completes)
     */
    async setCameraTarget(
        target: { x: number; y: number; z: number },
        options?: import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        return this.#graph.setCameraTarget(target, options);
    }

    /**
     * Set camera zoom (2D)
     * @param zoom - Zoom level
     * @param options - Animation options
     * @returns Promise that resolves when the zoom is applied (or animation completes)
     */
    async setCameraZoom(zoom: number, options?: import("./screenshot/types.js").CameraAnimationOptions): Promise<void> {
        return this.#graph.setCameraZoom(zoom, options);
    }

    /**
     * Set camera pan (2D)
     * @param pan - Pan position {x, y}
     * @param pan.x - X offset
     * @param pan.y - Y offset
     * @param options - Animation options
     * @returns Promise that resolves when the pan is applied (or animation completes)
     */
    async setCameraPan(
        pan: { x: number; y: number },
        options?: import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        return this.#graph.setCameraPan(pan, options);
    }

    /**
     * Reset camera to default position
     * @param options - Animation options
     * @returns Promise that resolves when the reset is applied (or animation completes)
     */
    async resetCamera(options?: import("./screenshot/types.js").CameraAnimationOptions): Promise<void> {
        return this.#graph.resetCamera(options);
    }

    /**
     * Move the camera one step nearer or further, the way a Zoom in or Zoom out button does.
     * One step is a factor of 1.25 on the 3D camera's distance or the 2D camera's zoom. Not an
     * undoable step: the camera is view state.
     * @param direction - `"in"` to approach, `"out"` to withdraw.
     * @param options - Animation options
     * @returns Promise that resolves when the camera has moved
     * @since 3.0.0
     * @example
     * ```typescript
     * await element.zoomStep("out");
     * ```
     */
    async zoomStep(
        direction: "in" | "out",
        options?: import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        return this.#graph.zoomStep(direction, options);
    }

    /**
     * Move the camera one step of a canvas key's action, as one tap of that key on the focused
     * canvas does, so an on-screen navigation button moves the camera the way its key does.
     * The actions and their keys are `CANVAS_KEY_DESCRIPTORS` (`@graphty/graphty-element/catalog`);
     * one the drawing's camera has no key for (a turn in 2D, a pan in 3D) does nothing. Not an
     * undoable step: the camera is view state.
     * @param action - The action, such as `"turn-left"` or `"roll-right"`.
     * @since 3.40.0
     * @example
     * ```typescript
     * import { CANVAS_KEY_DESCRIPTORS } from "@graphty/graphty-element/catalog";
     * for (const key of CANVAS_KEY_DESCRIPTORS.filter((entry) => entry.view === "3d")) {
     *     const button = document.createElement("button");
     *     button.textContent = key.plainName;
     *     button.onclick = () => element.cameraStep(key.action);
     *     document.body.append(button);
     * }
     * ```
     */
    cameraStep(action: CanvasKeyAction): void {
        this.#graph.cameraStep(action);
    }

    /**
     * Center the camera on the selection -- its nodes and the ends of its edges -- keeping where
     * it stands. With nothing selected
     * the camera does not move. Not an undoable step: the camera is view state.
     * @param options - Animation options
     * @returns Promise that resolves when the camera has moved
     * @since 3.0.0
     * @example
     * ```typescript
     * await element.session.selection.apply({ nodes: ["n1"] });
     * await element.zoomToSelection();
     * ```
     */
    async zoomToSelection(options?: import("./screenshot/types.js").CameraAnimationOptions): Promise<void> {
        return this.#graph.zoomToSelection(options);
    }

    /**
     * Frame the given nodes: the camera moves so the box around them fills the view.
     *
     * Works the same in 2D and 3D. Ids that name no node are skipped; when none of them names a
     * node the camera does not move. The camera is view state, so this is not an undoable step.
     * @param nodeIds - One node id, or several.
     * @param options - Optional animation configuration, and the `extent` each node is measured by.
     * @param options.extent - `"drawn"` (the default) measures each node by the box it is drawn
     *   in, so every framed node is whole; `"centers"` by its center alone.
     * @returns Promise that resolves when the camera has moved.
     * @since 3.3.0
     * @example
     * ```typescript
     * await element.zoomToNodes(["n1", "n2"], { animate: true });
     * await element.zoomToNodes("hub", { extent: "drawn" });
     * ```
     */
    async zoomToNodes(
        nodeIds: (string | number) | readonly (string | number)[],
        options?: { extent?: CameraViewExtent } & import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        return this.#graph.zoomToNodes(nodeIds, options);
    }

    /**
     * Save the current camera state as a named preset. One undoable step.
     * @param name - Name for the preset
     * @param camera - The camera state to save instead of where the camera is now
     * @returns Settles once the step is recorded.
     * @throws A `GraphtyError` (as a rejection) with `E_PROTECTED` when a camera view already
     *     answers to the name.
     * @deprecated Use `session.views.save([{ name, camera }])`.
     */
    saveCameraPreset(name: string, camera?: import("./screenshot/types.js").CameraState): Promise<void> {
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- the deprecated element method forwards to Graph's own
        return this.#graph.saveCameraPreset(name, camera);
    }

    /**
     * Forget a preset saved with `saveCameraPreset` or `importCameraPresets`. One undoable step.
     * @param name - The name it was saved under
     * @returns Settles once the step is recorded; rejects with `E_BAD_COMMAND` when nothing is
     *   saved under the name
     * @deprecated Use `session.views.remove([name])`.
     */
    removeCameraPreset(name: string): Promise<void> {
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- the deprecated element method forwards to Graph's own
        return this.#graph.removeCameraPreset(name);
    }

    /**
     * Load a camera preset (built-in or user-defined).
     * @param name - Name of the preset to load
     * @param options - Animation options
     * @returns Promise that resolves when preset is loaded
     * @deprecated Use `applyCameraView(name, options)`.
     */
    loadCameraPreset(name: string, options?: import("./screenshot/types.js").CameraAnimationOptions): Promise<void> {
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- the deprecated element method forwards to Graph's own
        return this.#graph.loadCameraPreset(name, options);
    }

    /**
     * Get all camera presets (built-in + user-defined).
     * @returns Record of preset names to their state (built-in presets are marked)
     * @deprecated Read `session.catalog.cameras()` for the camera views and `session.views` for
     *     the saved ones.
     */
    getCameraPresets(): Record<
        string,
        | import("./screenshot/types.js").CameraState
        | {
              /** True: the name is a camera view, recomputed against what is on screen. */
              builtin: true;
          }
    > {
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- the deprecated element method forwards to Graph's own
        return this.#graph.getCameraPresets();
    }

    /**
     * Export user-defined presets as JSON
     * @returns Record of user-defined preset names to their state
     * @deprecated Read `session.views`, a map in project order.
     */
    exportCameraPresets(): Record<string, import("./screenshot/types.js").CameraState> {
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- the deprecated element method forwards to Graph's own
        return this.#graph.exportCameraPresets();
    }

    /**
     * Import user-defined presets from JSON, as one undoable step
     * @param presets - Record of preset names to their state
     * @returns The entries left out, each with the code `session.views.save` would refuse it with:
     *     `E_PROTECTED` for a camera view's name, `E_BAD_COMMAND` for an empty one.
     * @deprecated Use `session.views.save`.
     */
    importCameraPresets(presets: Record<string, import("./screenshot/types.js").CameraState>): {
        /** The presets left out, each with why. */
        skipped: SkippedPreset[];
    } {
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- the deprecated element method forwards to Graph's own
        return this.#graph.importCameraPresets(presets);
    }

    /**
     * Whether a view name can be applied now, without moving anything: the answer
     * `applyCameraView(name)` would give. A name is a camera view when one answers to it, and a
     * saved view only otherwise. `{ saved: true }` judges the saved view under the name itself, for
     * a list of saved views.
     * @param name - A camera view's id or a saved view's name.
     * @param options - What to judge.
     * @param options.saved - Judge the saved view under the name, not whatever the name resolves to.
     * @returns Null when it can be applied now; otherwise one coded fact whose `params` equal the
     *     refusal's `details`: `E_UNSUPPORTED` `{ reason: "xr", mode }` while immersive,
     *     `E_UNSUPPORTED` `{ reason: "mode", name, modes, mode }` in a drawing mode it does not
     *     work in, `E_UNKNOWN_CAMERA` `{ name, available }` when nothing answers to the name,
     *     `E_PROTECTED` `{ name }` for `{ saved: true }` when a camera view holds the name, and
     *     `E_BAD_COMMAND` `{ reason: "empty-name" }` for an empty name.
     * @since 3.58.0
     * @example
     * ```typescript
     * const problem = element.viewProblem("topView");
     * button.disabled = problem !== null; // the app words problem.code
     * ```
     */
    viewProblem(name: string, options?: { saved?: boolean }): import("./session/shared.js").CodedFact | null {
        return this.#graph.viewProblem(name, options);
    }

    /**
     * How big the drawing surface is.
     * @returns The canvas's width and height in device pixels, and the ratio of device pixels to
     *     CSS pixels it is drawn at.
     * @since 3.58.0
     * @example
     * ```typescript
     * const { width, height } = element.getCanvasSize();
     * label.textContent = `${width * 2} x ${height * 2}`;
     * ```
     */
    getCanvasSize(): {
        /** The width in device pixels. */
        width: number;
        /** The height in device pixels. */
        height: number;
        /** Device pixels per CSS pixel. */
        devicePixelRatio: number;
    } {
        return this.#graph.getCanvasSize();
    }

    /**
     * Whether motion is reduced now: `reducedMotion`, with `"auto"` resolved against the
     * platform's `prefers-reduced-motion`. `reduced-motion-changed` fires when the answer changes.
     * @returns True when camera moves jump, auto-rotate is stopped and layouts are shown settled.
     * @since 3.58.0
     * @example
     * ```typescript
     * element.reducedMotion = "auto";
     * element.addEventListener("reduced-motion-changed", () => render(element.isMotionReduced()));
     * ```
     */
    isMotionReduced(): boolean {
        return this.#graph.isMotionReduced();
    }

    /**
     * Get the underlying Graph instance for debugging purposes.
     * @returns The Graph instance
     */
    get graph(): Graph {
        return this.#graph;
    }

    // ============================================================================
    // Data Management
    // ============================================================================

    /**
     * Add a single node to the graph.
     * @param node - Node data object to add
     * @param idPath - Key to use for node ID (default: "id")
     * @param options - Queue options for operation ordering
     * @returns Promise that resolves when node is added
     * @since 1.5.0
     * @example
     * ```typescript
     * await element.addNode({ id: 'node-1', label: 'First Node' });
     * ```
     */
    async addNode(
        node: import("./config").AdHocData,
        idPath?: string,
        options?: import("./utils/queue-migration").QueueableOptions,
    ): Promise<void> {
        const held = this.#afterRestore();
        if (held !== undefined) {
            await held;
        }

        return this.#graph.addNode(node, idPath, options);
    }

    /**
     * Add multiple nodes to the graph.
     * @param nodes - Array of node data objects to add
     * @param idPath - Key to use for node IDs (default: "id")
     * @param options - Queue options for operation ordering
     * @returns Promise that resolves when nodes are added
     * @since 1.5.0
     * @example
     * ```typescript
     * await element.addNodes([
     *   { id: 'a', label: 'Node A' },
     *   { id: 'b', label: 'Node B' }
     * ]);
     * ```
     */
    async addNodes(
        nodes: import("./config").AdHocData[],
        idPath?: string,
        options?: import("./utils/queue-migration").QueueableOptions,
    ): Promise<void> {
        const held = this.#afterRestore();
        if (held !== undefined) {
            await held;
        }

        return this.#graph.addNodes(nodes, idPath, options);
    }

    /**
     * Add a single edge to the graph.
     * @param edge - Edge data object to add
     * @param options - The endpoint expressions, the repeat policy, and queue ordering
     * @returns Promise that resolves when edge is added
     * @since 1.5.0
     * @example
     * ```typescript
     * await element.addEdge({ source: 'a', target: 'b', weight: 1.5 });
     * ```
     */
    async addEdge(
        edge: import("./config").AdHocData,
        options?: import("./managers").AddEdgesOptions & import("./utils/queue-migration").QueueableOptions,
    ): Promise<void> {
        const held = this.#afterRestore();
        if (held !== undefined) {
            await held;
        }

        return this.#graph.addEdge(edge, options);
    }

    /**
     * Add multiple edges to the graph.
     * @remarks
     * With no `source` and `target` named, the element reads `source`/`target`, then `src`/`dst`,
     * then `from`/`to`, deciding once for the whole batch. A batch that answers none of them
     * throws `E_EDGE_ENDPOINTS_UNRESOLVED` rather than adding a graph with no edges.
     * @param edges - Array of edge data objects to add
     * @param options - The endpoint expressions, the repeat policy, and queue ordering
     * @returns Promise that resolves when edges are added
     * @since 1.5.0
     * @example
     * ```typescript
     * await element.addEdges([
     *   { source: 'a', target: 'b' },
     *   { source: 'b', target: 'c' }
     * ]);
     * ```
     */
    async addEdges(
        edges: import("./config").AdHocData[],
        options?: import("./managers").AddEdgesOptions & import("./utils/queue-migration").QueueableOptions,
    ): Promise<void> {
        const held = this.#afterRestore();
        if (held !== undefined) {
            await held;
        }

        return this.#graph.addEdges(edges, options);
    }

    /**
     * Remove nodes from the graph, and every edge attached to one, as one undoable step.
     * @param nodeIds - Array of node IDs to remove
     * @param options - Queue options for operation ordering
     * @returns Promise that resolves when nodes are removed
     * @since 1.5.0
     * @example
     * ```typescript
     * await element.removeNodes(['node-1', 'node-2']);
     * ```
     */
    async removeNodes(
        nodeIds: (string | number)[],
        options?: import("./utils/queue-migration").QueueableOptions,
    ): Promise<void> {
        const held = this.#afterRestore();
        if (held !== undefined) {
            await held;
        }

        return this.#graph.removeNodes(nodeIds, options);
    }

    /**
     * Remove edges from the graph, as one undoable step.
     * @param edgeIds - The element-assigned edge ids
     * @param options - Queue options for operation ordering
     * @returns Promise that resolves when the edges are removed
     * @example
     * ```typescript
     * await element.removeEdges(['0', '3']);
     * ```
     */
    async removeEdges(edgeIds: string[], options?: import("./utils/queue-migration").QueueableOptions): Promise<void> {
        const held = this.#afterRestore();
        if (held !== undefined) {
            await held;
        }

        return this.#graph.removeEdges(edgeIds, options);
    }

    /**
     * Update node data, as one undoable step.
     * @param updates - Array of update objects with id and properties to update
     * @param options - Queue options for operation ordering
     * @returns Promise that resolves when nodes are updated
     * @since 1.5.0
     * @example
     * ```typescript
     * await element.updateNodes([
     *   { id: 'node-1', label: 'Updated Label' }
     * ]);
     * ```
     */
    async updateNodes(
        updates: { id: string | number; [key: string]: unknown }[],
        options?: import("./utils/queue-migration").QueueableOptions,
    ): Promise<void> {
        const held = this.#afterRestore();
        if (held !== undefined) {
            await held;
        }

        return this.#graph.updateNodes(updates, options);
    }

    /**
     * Update edge data, as one undoable step. Keys not named are kept; an id the graph does not
     * hold is skipped.
     * @param updates - The edge id and the new values of each edge
     * @param options - Queue options for operation ordering
     * @returns Promise that resolves when the edges are updated
     * @example
     * ```typescript
     * await element.updateEdges([{ id: "0", label: "knows" }]);
     * ```
     */
    async updateEdges(
        updates: { id: string; [key: string]: unknown }[],
        options?: import("./utils/queue-migration").QueueableOptions,
    ): Promise<void> {
        const held = this.#afterRestore();
        if (held !== undefined) {
            await held;
        }

        return this.#graph.updateEdges(updates, options);
    }

    /**
     * Add data from a data source.
     *
     * Every load has an id: the promise resolves to it, and every load event about this load
     * (`data-loading-progress`, `data-loading-complete`, `data-loading-error`, `data-loaded`)
     * carries it as `loadId`. A source with no nodes and no edges rejects with `E_EMPTY_LOAD`.
     * @param type - Data source type (e.g., "json", "csv", "graphml")
     * @param opts - Data source configuration options
     * @param options - How to load
     * @param options.replace - Replace the graph with this data, but only once it has all parsed:
     *     a malformed or empty source rejects and leaves the current graph untouched
     * @param options.signal - Cancels the load: it rejects with the signal's reason (an
     *     `AbortError` by default) and adds nothing, leaving the graph as it was
     * @returns Promise that resolves to `{ loadId }` when data is loaded
     * @since 1.5.0
     * @example
     * ```typescript
     * const { loadId } = await element.addDataFromSource('json', { url: 'https://example.com/data.json' });
     * ```
     */
    async addDataFromSource(
        type: string,
        opts?: object,
        options?: { replace?: boolean; signal?: AbortSignal },
    ): Promise<{
        /** The load's id, which every event about the load carries. */
        loadId: number;
    }> {
        const held = this.#afterRestore();
        if (held !== undefined) {
            await held;
        }

        return this.#graph.addDataFromSource(type, opts ?? {}, options);
    }

    /**
     * Load graph data from a URL.
     * @param url - URL to fetch graph data from
     * @param options - Loading options
     * @returns Promise that resolves to `{ loadId }`, the id every event about this load carries
     * @since 1.5.0
     * @example
     * ```typescript
     * await element.loadFromUrl('https://example.com/graph.json');
     * ```
     */
    async loadFromUrl(
        url: string,
        options?: FileLoadOptions,
    ): Promise<{
        /** The load's id, which every event about the load carries. */
        loadId: number;
    }> {
        const held = this.#afterRestore();
        if (held !== undefined) {
            await held;
        }

        return this.#graph.loadFromUrl(url, options);
    }

    /**
     * Load graph data from a File object.
     * @param file - File object from file input
     * @param options - Loading options
     * @returns Promise that resolves to `{ loadId }`, the id every event about this load carries
     * @since 1.5.0
     * @example
     * ```typescript
     * const input = document.querySelector('input[type="file"]');
     * const file = input.files[0];
     * await element.loadFromFile(file);
     * ```
     */
    async loadFromFile(
        file: File,
        options?: FileLoadOptions,
    ): Promise<{
        /** The load's id, which every event about the load carries. */
        loadId: number;
    }> {
        const held = this.#afterRestore();
        if (held !== undefined) {
            await held;
        }

        return this.#graph.loadFromFile(file, options);
    }

    /**
     * Write the graph in a file format: data, current positions, algorithm results and the drawn
     * colors and sizes, wherever the format has a place for them. `losses` lists everything the
     * format could not hold, as codes with the columns and counts they are about.
     * @param format - The format id, as `session.catalog.formats()` lists it ("graphml", "gexf",
     *     "json", "csv", "gml", "dot", "pajek", "graphty" for the project file, or a registered
     *     writer's id)
     * @param options - The writer's options; `{ variant: "neo4j" }` with "csv" writes a Neo4j
     *     admin-import file; `{ notes: true }` adds the `graphty.notes.count` and
     *     `graphty.notes.text` columns (notes are left out by default, and reported as
     *     `W_GRAPHTY_NOTES`); `{ reuse: true }` hands back the export the last `reuse: true` call
     *     made for the same format and options while nothing it writes has changed, so a preview
     *     and the save after it build the file once
     * @returns What the export loses, and the document as `text()` or as UTF-8 `bytes`
     * @since 3.0.0
     * @example
     * ```typescript
     * const result = await element.exportGraph("graphml");
     * for (const loss of result.losses) console.warn(loss.code, loss.params.columns, loss.params.count);
     * download(await result.text());
     * ```
     */
    async exportGraph(format: FormatId, options?: ExportGraphOptions): Promise<ExportResult> {
        return this.#graph.exportGraph(format, options);
    }

    /**
     * Pin nodes where they are, so no layout moves them again.
     *
     * A pin survives a layout change, a 2D/3D switch and a template apply, which is what makes it
     * worth having a door for: `pinOnDrag` is on by default, so every node a reader has ever
     * dragged is pinned, and until now the only way back out was through `element.graph`.
     * @param ids - one node id, or several
     * @since 2.0.0
     * @example
     * ```typescript
     * element.pin("alice");
     * element.pin(["bob", "carol"]);
     * ```
     */
    pin(ids: (string | number) | readonly (string | number)[]): void {
        this.#pin(ids, true);
    }

    /**
     * Release nodes a reader or a drag pinned, so the layout arranges them again.
     * @param ids - one node id, or several
     * @since 2.0.0
     */
    unpin(ids: (string | number) | readonly (string | number)[]): void {
        this.#pin(ids, false);
    }

    /**
     * Pin or release the nodes that answer to these ids, in either spelling, as one step. An id
     * nothing answers to is skipped, as it always has been; `session.positions.pin` is the verb
     * that reports one.
     * @param ids - One node id, or several.
     * @param pinned - Pin, or release.
     */
    #pin(ids: (string | number) | readonly (string | number)[], pinned: boolean): void {
        const nodes = (typeof ids === "string" || typeof ids === "number" ? [ids] : ids).flatMap(
            (id) => this.#graph.getNode(id)?.id ?? [],
        );
        void dispatcherOf(this.#graph.getSession()).dispatchNow({ op: "positions.pin", ids: nodes, pinned });
    }

    /**
     * Whether one node is pinned.
     *
     * One lookup, for the question a node inspector actually asks. Reading
     * {@link Graphty.pinnedNodes} to answer it walks every node in the graph, which on a large
     * one is a full pass per selection change.
     * @param id - the node id, in either spelling an integer id may be written in
     * @returns true when that node is pinned, false when it is not or when nothing answers to
     *     that id
     * @since 2.0.0
     */
    isPinned(id: string | number): boolean {
        return this.#graph.getNode(id)?.isPinned() ?? false;
    }

    /**
     * Which nodes are pinned right now.
     *
     * Ids as the graph holds them, which is the form its own data carried: a sample whose file
     * spelled its ids as integers answers with numbers. {@link Graphty.isPinned} takes either
     * spelling, so a consumer comparing against an id it has printed should ask that instead of
     * testing this set for membership.
     * @returns the pinned node ids
     * @since 2.0.0
     */
    get pinnedNodes(): ReadonlySet<string | number> {
        // From the pin column `Node.isPinned` reads, by row: walking the nodes built a `Node` for
        // every row stored with none on renderPath "batched" (issue #10023).
        const manager = this.#graph.getDataManager();
        const { positions } = manager;
        const pinned = new Set<string | number>();
        for (let row = 0; row < positions.count; row++) {
            const id = positions.isPinned(row) ? manager.nodeIdAtRow(row) : undefined;
            if (id !== undefined) {
                pinned.add(id);
            }
        }

        return pinned;
    }

    /**
     * Get a node by its ID.
     * @param nodeId - The ID of the node to get
     * @returns The node, or undefined if not found
     * @since 1.5.0
     * @example
     * ```typescript
     * const node = element.getNode('node-1');
     * if (node) {
     *   console.log('Node data:', node.data);
     * }
     * ```
     */
    getNode(nodeId: string | number): import("./Node").Node | undefined {
        return this.#graph.getNode(nodeId);
    }

    /**
     * Get all nodes in the graph.
     *
     * On the `"batched"` render path a node's `Node` is built when its element of the array is
     * first read: the call and `length` stay cheap at a million nodes, but walking the whole array
     * builds every `Node`. Walk {@link getNodeIds} instead to enumerate a large graph.
     * @returns Array of all nodes
     * @since 1.5.0
     * @example
     * ```typescript
     * const nodes = element.getNodes();
     * console.log('Total nodes:', nodes.length);
     * ```
     */
    getNodes(): import("./Node").Node[] {
        return this.#graph.getNodes();
    }

    /**
     * Get the id of every node, building no `Node` object: the way to enumerate the nodes of a
     * large graph on the `"batched"` render path, where walking all of {@link getNodes} builds a
     * `Node` for every row.
     * @returns The ids, in the order `getNodes()` returns the nodes.
     * @since 3.40.0
     * @example
     * ```typescript
     * for (const id of element.getNodeIds()) {
     *     console.log(id);
     * }
     * ```
     */
    getNodeIds(): (string | number)[] {
        return this.#graph.getNodeIds();
    }

    /**
     * Get all edges in the graph. `session.data.edges()` lists the same edges as plain records.
     *
     * On the `"batched"` render path an edge's `Edge` is built when its element of the array is
     * first read: the call and `length` stay cheap, but walking the whole array builds every `Edge`.
     * Walk {@link getEdgeIds} instead to enumerate a large graph.
     * @returns Array of all edges
     * @since 3.40.0
     * @example
     * ```typescript
     * const edges = element.getEdges();
     * console.log('Edges:', edges.map((edge) => `${edge.srcId} -> ${edge.dstId}`));
     * ```
     */
    getEdges(): import("./Edge").Edge[] {
        return this.#graph.getEdges();
    }

    /**
     * Get the id of every edge, building no `Edge` object: the way to enumerate the edges of a
     * large graph on the `"batched"` render path, where walking all of {@link getEdges} builds an
     * `Edge` for every row.
     * @returns The ids, in the order `getEdges()` returns the edges.
     * @since 3.40.0
     * @example
     * ```typescript
     * console.log('Edges:', element.getEdgeIds().length);
     * ```
     */
    getEdgeIds(): string[] {
        return this.#graph.getEdgeIds();
    }

    /**
     * Get the number of nodes in the graph.
     * @returns Number of nodes
     * @since 1.5.0
     * @example
     * ```typescript
     * console.log('Node count:', element.getNodeCount());
     * ```
     */
    getNodeCount(): number {
        return this.#graph.getNodeCount();
    }

    /**
     * Get the number of edges in the graph.
     * @returns Number of edges
     * @since 1.5.0
     * @example
     * ```typescript
     * console.log('Edge count:', element.getEdgeCount());
     * ```
     */
    getEdgeCount(): number {
        return this.#graph.getEdgeCount();
    }

    // ============================================================================
    // Selection
    // ============================================================================

    /**
     * Select a node by its ID, replacing whatever was selected before.
     *
     * Superseded by {@link Graphty.select}, which takes the same five set operations over every
     * way of naming elements. This is `select({ nodes: [nodeId] })` with a lookup in front of
     * it, and it keeps working because it is what a click has always done.
     * @param nodeId - The ID of the node to select
     * @returns True if the node was found and selected, false otherwise
     * @since 1.5.0
     * @example
     * ```typescript
     * if (element.selectNode('node-1')) {
     *   console.log('Node selected');
     * }
     * ```
     */
    selectNode(nodeId: string | number): boolean {
        return this.#graph.selectNode(nodeId);
    }

    /**
     * Deselect the currently selected node.
     *
     * Superseded by `session.selection.clear()`, which empties both sets. This clears the node
     * half through the same model and keeps working.
     * @since 1.5.0
     * @see {@link Graphty.select} for the verb that replaces this one
     * @example
     * ```typescript
     * element.deselectNode();
     * ```
     */
    deselectNode(): void {
        this.#graph.deselectNode();
    }

    /**
     * Get the currently selected node.
     *
     * Superseded by `session.selection.nodes`, which is the whole selection rather than the
     * first node of it: this answers with one render object, and a selection now holds any
     * number of nodes and edges.
     * @returns The first selected node, or null if no node is selected
     * @since 1.5.0
     * @see {@link Graphty.select} for the verb that replaces this one
     * @example
     * ```typescript
     * const selected = element.getSelectedNode();
     * if (selected) {
     *   console.log('Selected node:', selected.id);
     * }
     * ```
     */
    getSelectedNode(): import("./Node").Node | null {
        return this.#graph.getSelectedNode();
    }

    /**
     * Check if a specific node is selected.
     *
     * Answered from the selection masks, so it is true for EVERY selected node rather than only
     * the first one. Superseded by `session.selection.has`, which answers for an edge too.
     * @param nodeId - The ID of the node to check
     * @returns True if the node is selected, false otherwise
     * @since 1.5.0
     * @example
     * ```typescript
     * if (element.isNodeSelected('node-1')) {
     *   console.log('Node 1 is selected');
     * }
     * ```
     */
    isNodeSelected(nodeId: string | number): boolean {
        return this.#graph.isNodeSelected(nodeId);
    }

    // ============================================================================
    // Algorithm
    // ============================================================================

    /**
     * Run a graph algorithm.
     * @deprecated Since 2.0. Use `run()`, which returns a `Run`: the result is on the object the
     *   call hands back, the work reports progress and can be canceled, and
     *   `graphty-run-change` follows it from the DOM. This method still works and is expressed in
     *   terms of `run`. (An inline link cannot appear in this tag: the custom-elements-manifest
     *   build serializes a raw compiler node for one and fails on the cycle inside it.)
     * @param namespace - Algorithm namespace (e.g., "graphty")
     * @param type - Algorithm type (e.g., "degree", "pagerank")
     * @param options - Algorithm options
     * @returns Promise that resolves when algorithm completes
     * @since 1.5.0
     * @see {@link Graphty.run} for the verb that replaces this one
     * @example
     * ```typescript
     * await element.runAlgorithm('graphty', 'degree');
     * await element.runAlgorithm('graphty', 'pagerank', { applySuggestedStyles: true });
     * ```
     */
    async runAlgorithm(
        namespace: string,
        type: string,
        options?: import("./utils/queue-migration").RunAlgorithmOptions,
    ): Promise<void> {
        // A forwarder for a deprecated verb has to call it; both go together.
        // eslint-disable-next-line @typescript-eslint/no-deprecated
        return this.#graph.runAlgorithm(namespace, type, options);
    }

    /**
     * Paint what an algorithm's finished runs suggest be drawn from them.
     *
     * Rarely needed: a run paints itself on its first completion, from the encoding its own
     * result shape derives. This is the verb for a run started with `{ style: false }`, or for
     * putting a picture back after a reader cleared it. Applying twice replaces the layer bound
     * to that run and channel rather than stacking a second one on it.
     *
     * It starts the style edits and returns at once. To wait for the picture -- for a
     * screenshot, an export or a test -- await `waitForStableFrame()` after the call: it
     * settles only once every suggested layer is added, stacked in the order named and painted.
     * @param algorithmKey - A catalog key such as "degree", a 1.10 address such as
     *     "graphty:degree", or an array of either.
     * @returns True if anything was applied, false when no finished run of that algorithm has
     *     anything per element to paint.
     * @since 1.5.0
     * @example
     * ```typescript
     * await element.run('degree', undefined, { style: false });
     * element.applySuggestedStyles('degree');
     * await element.waitForStableFrame();
     * ```
     */
    applySuggestedStyles(algorithmKey: string | string[]): boolean {
        return this.#graph.applySuggestedStyles(algorithmKey);
    }

    /**
     * What an algorithm's finished runs suggest be drawn from them, without painting any of it.
     * @param algorithmKey - A catalog key such as "degree", or a 1.10 address such as
     *     "graphty:degree".
     * @returns One suggestion per channel a run of that algorithm would paint, empty when it has
     *     finished no run or its result is read rather than painted.
     * @since 1.5.0
     * @example
     * ```typescript
     * const suggested = element.getSuggestedStyles('degree');
     * console.log(suggested.map((one) => one.channels).flat());
     * ```
     */
    getSuggestedStyles(algorithmKey: string): readonly import("./session/styles").StyleSuggestion[] {
        return this.#graph.getSuggestedStyles(algorithmKey);
    }

    // ============================================================================
    // Layout
    // ============================================================================

    /**
     * Set the layout algorithm.
     *
     * Takes a layout id from `catalog.layouts()` (such as `"force"`), which runs that layout's
     * default engine, or a registered engine name (such as `"ngraph"`).
     * @param type - Layout id or engine name
     * @param opts - Layout-specific options
     * @param options - Queue options, and `scope`: what the layout runs over. A live simulation
     *   moves the scope's nodes and holds the rest; absent keeps the scope already set, and
     *   `"graph"` clears it. See {@link Graphty.layoutScope}.
     * @returns Promise that resolves when layout is initialized
     * @since 1.5.0
     * @example
     * ```typescript
     * await element.setLayout('circular', { scale: 2 });
     * await element.setLayout('force'); // the catalogue id; runs the "ngraph" engine
     * await element.setLayout('ngraph', { springLength: 100 });
     * ```
     */
    async setLayout(
        type: string,
        opts?: object,
        options?: import("./utils/queue-migration").SetLayoutOptions,
    ): Promise<void> {
        return this.#graph.setLayout(type, opts ?? {}, options);
    }

    // ============================================================================
    // Utility
    // ============================================================================

    /**
     * Zoom the camera to fit all nodes in view.
     * @since 1.5.0
     * @example
     * ```typescript
     * await element.waitForSettled();
     * element.zoomToFit();
     * ```
     */
    zoomToFit(): void {
        this.#graph.zoomToFit();
    }

    /**
     * Whether the element is still framing the graph on its own: a layout is settling, or a framing
     * it owes has not landed, and nobody has placed the camera since. A camera read now is not where
     * the element will leave it, so a consumer that borrows the view and hands it back calls
     * `zoomToFit()` instead of restoring what it read.
     * @returns True while the element's own framing is under way.
     * @example
     * ```typescript
     * const framing = element.framing;
     * const camera = element.getCameraState();
     * // ... the canvas is used for something else, then:
     * if (framing) {
     *     element.zoomToFit();
     * } else {
     *     await element.setCameraState(camera);
     * }
     * ```
     */
    get framing(): boolean {
        return this.#graph.framing;
    }

    /**
     * Wait for every queued operation to finish.
     *
     * The QUEUE only -- data loading, layout changes, algorithm runs. The layout may still be
     * running, the camera may still be moving, and a picture (a background image, a node's image
     * or 3D model) may still be loading when this resolves. For a picture that will not change
     * again, wait for {@link Graphty.waitForStableFrame}.
     *
     * It does not wait for a frame either, and only a frame moves a new node's mesh to its layout
     * position: {@link Graphty.nodeScreenPosition} read right after this can still report a new
     * node at its mesh template's position, off screen. Wait for
     * {@link Graphty.waitForStableFrame} before reading where nodes are drawn.
     * @returns Promise that resolves when all operations are complete
     * @since 1.5.0
     * @example
     * ```typescript
     * await element.addNodes(nodes);
     * await element.waitForSettled();
     * console.log('Graph is ready');
     * ```
     */
    async waitForSettled(): Promise<void> {
        return this.#graph.waitForSettled();
    }

    /**
     * Wait until the picture is final.
     *
     * Resolves once every queued operation has run, the layout has converged, the camera has
     * finished framing what it arrived at, a frame has been drawn showing that, and that frame's
     * {@link Graphty.nodeLabelCounts} have been announced (`graphty-label-change`, when they
     * changed), so a page that shows the counts shows the final ones. This is what a screenshot, a video frame or a visual regression snapshot needs: the `graph-settled`
     * event fires one update pass earlier, before the final framing has even been requested, so
     * a picture taken on that event is a picture of a camera still in motion.
     *
     * With `autosave` on, it also waits for the restore to be decided and for the data the page
     * declared, which waits behind it, so it never resolves on the empty canvas before either.
     *
     * It rejects, naming what was still moving, rather than handing back a moving picture. When
     * the element is removed from the page during the wait, or already had been when the wait
     * started, it rejects at once with `E_DISPOSED`: a removed element never draws again.
     * @param options - How the wait is bounded.
     * @returns Promise that resolves once a frame of the finished picture has been drawn.
     * @throws Error when the picture is still changing when the timeout expires.
     * @throws A `GraphtyError` with `E_DISPOSED` when the element leaves the page before or during
     *   the wait.
     * @since 2.0.0
     * @example
     * ```typescript
     * await element.waitForStableFrame();
     * const shot = await element.captureScreenshot();
     * ```
     */
    async waitForStableFrame(options?: StableFrameOptions): Promise<void> {
        return this.#graph.waitForStableFrame(options);
    }

    /**
     * Resolve once every style change made so far is drawn on the canvas.
     *
     * `session.styles.settled()` resolves when the repaint passes have ended, but on a large graph
     * the renderer applies their paint over many frames, so the canvas can show the old colors for
     * seconds after it. This waits for the last batch too. Unlike {@link Graphty.waitForStableFrame}
     * it does not wait for the layout or the camera, so a running layout never holds it, and it
     * never rejects: an element removed from the page ends the wait.
     * @returns Promise that resolves once the canvas shows every style change made so far.
     * @beta
     * @since 3.34.0
     * @example
     * ```typescript
     * await element.session.styles.add(layer);
     * await element.waitForPainted();
     * ```
     */
    async waitForPainted(): Promise<void> {
        return this.#graph.waitForPainted();
    }

    /**
     * Whether the picture on screen is the finished one.
     *
     * True only when the layout has converged, the camera has finished framing the graph, and a
     * frame has been drawn in that state. The `graph-frame-stable` event announces the moment it
     * becomes true.
     * @returns True when the last frame drawn is the last frame that will change.
     * @since 2.0.0
     */
    get isFrameStable(): boolean {
        return this.#graph.isFrameStable;
    }

    /**
     * Whether a frame showing the graph's nodes has been drawn.
     *
     * True from the first frame that draws the nodes, while the layout may still be moving them,
     * until the graph is emptied of every node. The `graph-first-frame` event announces the moment
     * it becomes true, so a page can show its own loading placeholder until then; the element
     * draws none.
     * @returns True once the nodes are on screen.
     * @beta
     * @example
     * ```typescript
     * element.addEventListener("graph-first-frame", () => placeholder.remove(), { once: true });
     * ```
     */
    get isGraphDrawn(): boolean {
        return this.#graph.isGraphDrawn;
    }

    /**
     * Make several changes one undoable step.
     *
     * `fn` receives `tx`, the session as seen from inside the step: what it does through `tx` is
     * recorded as one step once `fn` settles, and a throw rolls all of it back. A call on the
     * element itself while `fn` runs is a step of its own, and logs a warning naming the `tx`
     * verb to use instead. The same as `session.transaction`, with a default label.
     * @param fn - The changes, made through `tx`.
     * @param label - The step's label in the history.
     * @returns Once the step is recorded and drawn.
     * @since 1.5.0
     * @example
     * ```typescript
     * await element.batchOperations(async (tx) => {
     *   await tx.data.addNodes(nodes);
     *   await tx.data.addEdges(edges);
     *   await tx.layout.set("circular");
     * });
     * ```
     */
    async batchOperations(fn: (tx: TransactionScope) => Promise<void> | void, label?: string): Promise<void> {
        return this.#graph.batchOperations(fn, label);
    }

    // ============================================================================
    // Events
    // ============================================================================

    /**
     * Subscribe to graph events.
     * @param type - Event type to listen for
     * @param callback - Callback function
     * @since 1.5.0
     * @example
     * ```typescript
     * element.on('graph-settled', () => {
     *   console.log('Graph layout has settled');
     * });
     * ```
     */
    on(type: import("./events").EventType, callback: import("./events").EventCallbackType): void {
        this.#graph.on(type, callback);
    }

    /**
     * Subscribe to graph events (alias for on).
     * @param type - Event type to listen for
     * @param callback - Callback function
     * @since 1.5.0
     */
    addListener(type: import("./events").EventType, callback: import("./events").EventCallbackType): void {
        this.#graph.addListener(type, callback);
    }

    /**
     * Get the total number of registered event listeners.
     * @returns Number of registered listeners
     * @since 1.5.0
     * @example
     * ```typescript
     * console.log('Active listeners:', element.listenerCount());
     * ```
     */
    listenerCount(): number {
        return this.#graph.listenerCount();
    }

    // ============================================================================
    // View
    // ============================================================================

    /**
     * Check if the graph is in 2D mode.
     * @returns True if in 2D mode, false otherwise
     * @since 1.5.0
     * @example
     * ```typescript
     * if (element.is2D()) {
     *   console.log('Graph is in 2D mode');
     * }
     * ```
     */
    is2D(): boolean {
        return this.getViewMode() === "2d";
    }

    // ============================================================================
    // XR
    // ============================================================================

    /**
     * Set XR (VR/AR) configuration.
     * @param config - XR configuration
     * @since 1.5.0
     * @example
     * ```typescript
     * element.setXRConfig({
     *   enabled: true,
     *   ui: { enabled: true, position: 'bottom-right' }
     * });
     * ```
     */
    setXRConfig(config: PartialXRConfig): void {
        this.#graph.setXRConfig(config);
    }

    /**
     * Get the current XR configuration.
     * @returns The current XR configuration, or undefined if not set
     * @since 1.5.0
     */
    getXRConfig(): import("./config/XRConfig").XRConfig | undefined {
        return this.#graph.getXRConfig();
    }

    /**
     * Exit XR (VR/AR) mode.
     * @returns Promise that resolves when XR session ends
     * @since 1.5.0
     * @example
     * ```typescript
     * await element.exitXR();
     * ```
     */
    async exitXR(): Promise<void> {
        return this.#graph.exitXR();
    }

    // ============================================================================
    // Camera
    // ============================================================================

    /**
     * Work out where a named camera view would put the viewer, without moving anything.
     *
     * The name may be one the element ships, one a third party registered with
     * `registerCameraView`, or a snapshot saved with `saveCameraPreset`.
     * @param preset - The view's name, for example "fitToGraph" or "topView".
     * @param options - What to frame and how to configure the view.
     * @param options.nodes - The nodes to measure the box over. Absent frames the whole graph.
     * @param options.params - The view's own options, filled in from its declared defaults.
     * @param options.extent - What each node counts as in the box: `"centers"` its center,
     *   `"drawn"` the box it is drawn in. The default is `"drawn"`.
     * @returns The resolved camera state.
     * @since 1.5.0
     * @example
     * ```typescript
     * const state = element.resolveCameraPreset('topView');
     * await element.setCameraState(state, { animate: true });
     * ```
     */
    resolveCameraPreset(
        preset: string,
        options?: {
            nodes?: Iterable<string | number>;
            params?: Readonly<Record<string, unknown>>;
            extent?: CameraViewExtent;
        },
    ): import("./screenshot/types.js").CameraState {
        return this.#graph.resolveCameraPreset(preset, options);
    }

    /**
     * Put the viewer where a named camera view says they should stand.
     *
     * The route that frames a SUBSET: the element measures the box over whatever the scope covers
     * and hands the smaller box to the view, so a view frames a selection with no code of its own.
     * @param id - The view's name.
     * @param options - The scope to frame, the view's own options, and how to get there.
     * @param options.scope - What to frame. Absent frames the whole graph. `"selection"` frames the
     *   selected nodes and both ends of every selected edge.
     * @param options.params - The view's own options, filled in from its declared defaults.
     * @param options.extent - What each node counts as in the box the view is handed: `"centers"`
     *   its center, `"drawn"` the box it is drawn in. The default is `"drawn"`.
     * @returns A promise that resolves once the camera has arrived.
     * @since 1.5.0
     * @example
     * ```typescript
     * await element.applyCameraView('isometric', { scope: 'selection', animate: true });
     * ```
     */
    async applyCameraView(
        id: string,
        options?: {
            scope?: ScopeInput;
            params?: Readonly<Record<string, unknown>>;
            extent?: CameraViewExtent;
        } & import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        return this.#graph.applyCameraView(id, options);
    }

    // ============================================================================
    // Input
    // ============================================================================

    /**
     * Enable or disable user input.
     * @param enabled - Whether input should be enabled
     * @since 1.5.0
     * @example
     * ```typescript
     * element.setInputEnabled(false); // Disable interaction
     * ```
     */
    setInputEnabled(enabled: boolean): void {
        this.#graph.setInputEnabled(enabled);
    }

    // ============================================================================
    // Lifecycle
    // ============================================================================

    /**
     * Shut down the graph and release resources.
     * @since 1.5.0
     * @example
     * ```typescript
     * element.shutdown();
     * ```
     */
    shutdown(): void {
        this.#graph.shutdown();
    }

    /**
     * Check if the graph is running.
     * @returns True if the graph is running, false otherwise
     * @since 1.5.0
     * @example
     * ```typescript
     * if (element.isRunning()) {
     *   console.log('Graph is active');
     * }
     * ```
     */
    isRunning(): boolean {
        return this.#graph.isRunning();
    }

    /**
     * Play or pause the layout.
     *
     * `setRunning(true)` on a layout that has already settled restarts it, so "play" is
     * something the reader can see; `setRunning(false)` stops the per-frame stepping and nothing
     * else -- work already handed to an accelerator lands, the scene keeps rendering, and the
     * camera, picking and styling stay live. `session.layout.motion` reads whether the layout is
     * `running`, `paused` or `settled`, and the session's `layout:motion-changed` event publishes
     * each change, this call's included.
     *
     * A pause holds until `setRunning(true)`. Loading more nodes, a freeze, an accelerator
     * attaching, setting another layout and dragging a node all still happen -- new nodes are
     * placed and a dragged node moves -- but none of them resumes the layout. To tell a paused,
     * half-finished arrangement from a converged one, read `session.layout.motion`.
     * @param running - True to run the layout, false to pause it.
     * @since 2.0.0
     * @example
     * ```typescript
     * element.setRunning(false); // pause
     * element.setRunning(true); // play again, from where it stopped
     * ```
     */
    setRunning(running: boolean): void {
        this.#graph.setRunning(running);
    }

    // ============================================================================
    // Coordinate Transform
    // ============================================================================

    /**
     * Convert world coordinates to screen coordinates.
     * @param worldPos - Position in world space
     * @param worldPos.x - X coordinate in world space
     * @param worldPos.y - Y coordinate in world space
     * @param worldPos.z - Z coordinate in world space
     * @returns Position in screen space
     * @since 1.5.0
     * @example
     * ```typescript
     * const node = element.getNode('node-1');
     * const screenPos = element.worldToScreen({
     *   x: node.mesh.position.x,
     *   y: node.mesh.position.y,
     *   z: node.mesh.position.z
     * });
     * // Position a tooltip at screenPos
     * ```
     */
    worldToScreen(worldPos: { x: number; y: number; z: number }): {
        /** The screen x coordinate, in pixels. */
        x: number;
        /** The screen y coordinate, in pixels. */
        y: number;
    } {
        return this.#graph.worldToScreen(worldPos);
    }

    /**
     * Where a node is drawn on screen, and whether it can be seen there.
     *
     * `x` and `y` are the node's center in CSS pixels from the element's top-left corner, the
     * same pixels {@link worldToScreen} returns: a click there selects the node. `visible` is
     * false when the center is outside the element, behind the camera, or the node is hidden by
     * a filter. `radius` is how big the node is drawn, in pixels; `bounds` is the rectangle it
     * covers, which follows a box's corners or a tall node's height. Read it again after the camera
     * or the layout moves; it is not a live value. It reads where a frame drew the node, so a node
     * no frame has drawn yet reports its mesh template's position, off screen and not visible:
     * wait for {@link Graphty.waitForStableFrame} first.
     * @param nodeId - The node's id.
     * @returns The position, or undefined for an id the graph does not hold.
     * @since 3.15.0
     * @example
     * ```typescript
     * await element.waitForStableFrame();
     * const at = element.nodeScreenPosition("Valjean");
     * if (at?.visible) {
     *     marker.style.left = `${at.x - at.radius}px`;
     *     marker.style.top = `${at.y - at.radius}px`;
     * }
     * ```
     */
    nodeScreenPosition(nodeId: string | number): NodeScreenPosition | undefined {
        return this.#graph.nodeScreenPosition(nodeId);
    }

    /**
     * The nodes drawn, even in part, inside a rectangle of the element -- what something laid over
     * that part of the canvas hides. A node counts when {@link nodeScreenPosition} calls it visible
     * and its drawn disc reaches into the rectangle. Read it again after the camera or the layout
     * moves; it is not a live value.
     * @param rect - The rectangle, CSS pixels from the element's top-left corner.
     * @param rect.x - Its left edge.
     * @param rect.y - Its top edge.
     * @param rect.width - Its width.
     * @param rect.height - Its height.
     * @returns The ids of the nodes inside, in the graph's order; empty when none is.
     * @since 3.17.0
     * @example
     * ```typescript
     * // A key over the canvas grew: frame the graph again only when it now hides a node, and the
     * // reader has not placed the camera since the last framing.
     * element.viewInsets = { top: key.offsetTop + key.offsetHeight };
     * const box = { x: key.offsetLeft, y: key.offsetTop, width: key.offsetWidth, height: key.offsetHeight };
     * if (!element.cameraPlaced && element.nodesInRect(box).length > 0) {
     *     element.zoomToFit();
     * }
     * ```
     */
    nodesInRect(rect: { x: number; y: number; width: number; height: number }): (string | number)[] {
        const inside: (string | number)[] = [];
        // Read off the row tables, so a row drawn with no `Node` gets none built for it (#8204).
        for (const { id, at } of this.#graph.drawnNodeSpots()) {
            if (
                at.visible &&
                at.x + at.radius > rect.x &&
                at.x - at.radius < rect.x + rect.width &&
                at.y + at.radius > rect.y &&
                at.y - at.radius < rect.y + rect.height
            ) {
                inside.push(id);
            }
        }

        return inside;
    }

    /**
     * Convert screen coordinates to world coordinates.
     * @param screenPos - Position in screen space
     * @param screenPos.x - X pixel coordinate
     * @param screenPos.y - Y pixel coordinate
     * @returns Position in world space, or null if not found
     * @since 1.5.0
     * @example
     * ```typescript
     * const worldPos = element.screenToWorld({ x: 100, y: 200 });
     * if (worldPos) {
     *   console.log('World position:', worldPos);
     * }
     * ```
     */
    screenToWorld(screenPos: { x: number; y: number }): {
        /** The world x coordinate. */
        x: number;
        /** The world y coordinate. */
        y: number;
        /** The world z coordinate. */
        z: number;
    } | null {
        return this.#graph.screenToWorld(screenPos);
    }

    /**
     * Everything a minimap needs: every placed node seen along the current view direction, laid
     * flat in a unit frame (x right, y down, 0 to 1, the same scale on both axes), and `viewport`,
     * the part of that frame the camera shows. {@link Graphty.minimap} draws a minimap from this; to
     * draw your own, read it and redraw on `overview-changed`.
     *
     * Up to `maxPoints` placed nodes (default 5000) it returns one point per node; above that a
     * `gridSize` by `gridSize` density grid (default 64) instead, so the result stays small.
     * Reading costs one pass over the nodes after the nodes or the view direction moved, and
     * nothing more while only the viewport moved (a 2D pan or zoom).
     * @param options - `maxPoints` and `gridSize`.
     * @returns The overview; empty, with a zero viewport, while no node is placed.
     * @example
     * ```ts
     * element.addEventListener("overview-changed", () => {
     *     const { points, viewport } = element.getOverview();
     *     ctx.clearRect(0, 0, 150, 150);
     *     for (let i = 0; i < points.length; i += 2) ctx.fillRect(points[i] * 150, points[i + 1] * 150, 2, 2);
     *     ctx.strokeRect(viewport.x * 150, viewport.y * 150, viewport.width * 150, viewport.height * 150);
     * });
     * ```
     */
    getOverview(options?: OverviewOptions): GraphOverview {
        return this.#graph.getOverview(options);
    }

    /**
     * Move the camera so the view is centered on a point of the overview frame, keeping its zoom
     * and direction: click-to-center and drag-to-scrub on a minimap. It changes only the camera,
     * so it is not an undo step. Does nothing while no node is placed.
     * @param point - The point, in the frame {@link Graphty.getOverview} returns (0 to 1, y down).
     * @param point.x - Frame x.
     * @param point.y - Frame y.
     * @param options - Animation options, as for `setCameraState`.
     * @returns Resolves once the camera is there.
     * @example
     * ```ts
     * minimap.addEventListener("pointerdown", (e) => {
     *     void element.centerOnOverview({ x: e.offsetX / 150, y: e.offsetY / 150 });
     * });
     * ```
     */
    async centerOnOverview(
        point: { x: number; y: number },
        options?: import("./screenshot/types.js").CameraAnimationOptions,
    ): Promise<void> {
        return this.#graph.centerOnOverview(point, options);
    }

    /**
     * The node under a point on the element: the node a click at that point would select.
     * @remarks
     * The point is in CSS pixels from the element's top-left corner, as `worldToScreen` returns.
     * For a pointer event, that is `event.clientX - rect.left` and `event.clientY - rect.top`
     * with `rect = element.getBoundingClientRect()`. A point on empty canvas gives `null`.
     *
     * Only nodes are found today: a point on an edge gives what is behind it, usually `null`.
     * The result's `kind` already allows `"edge"`, so handle it; edges will be returned there
     * once they can be clicked.
     * @param point - The point, in CSS pixels from the element's top-left corner.
     * @param point.x - X coordinate
     * @param point.y - Y coordinate
     * @returns `{ kind: "node", id }`, or `null` when no node is there.
     * @since 3.15.0
     * @example
     * ```typescript
     * element.addEventListener("contextmenu", (e) => {
     *   const rect = element.getBoundingClientRect();
     *   const hit = element.elementAt({ x: e.clientX - rect.left, y: e.clientY - rect.top });
     *   if (hit?.kind === "node") {
     *     console.log("right-clicked node", hit.id);
     *   }
     * });
     * ```
     */
    elementAt(point: { x: number; y: number }): ElementAtResult | null {
        return this.#graph.elementAt(point);
    }

    /**
     * What the element's shaders draw at this moment: per node shader (a surface, a sprite or an
     * effect), how many nodes draw it and how many play its entrance now (a reticle's snap, a
     * shockwave's ring). For tools, tests and an application that shows whether an effect plays;
     * read it again after a frame, it is not a live value.
     * @returns The counts.
     * @since 3.36.0
     * @example
     * ```typescript
     * const ring = element.drawnShaders().nodes.get("shockwave");
     * if ((ring?.entering ?? 0) > 0) console.log("a shockwave is playing");
     * ```
     */
    drawnShaders(): DrawnShaders {
        return this.#graph.drawnShaders();
    }

    // ============================================================================
    // Additional Data Methods
    // ============================================================================

    /**
     * Set graph data (both nodes and edges) at once.
     * @param data - Object containing nodes and edges arrays
     * @param data.nodes - Array of node data objects
     * @param data.edges - Array of edge data objects
     * @since 1.5.0
     * @example
     * ```typescript
     * element.setData({
     *   nodes: [{ id: 'a' }, { id: 'b' }],
     *   edges: [{ source: 'a', target: 'b' }]
     * });
     * ```
     */
    setData(data: { nodes: Record<string, unknown>[]; edges: Record<string, unknown>[] }): void {
        this.#graph.setData(data);
    }

    // ============================================================================
    // Manager Accessors
    // ============================================================================

    /**
     * Get the Styles object for direct style access.
     * @returns The Styles object
     * @since 1.5.0
     * @example
     * ```typescript
     * const styles = element.getStyles();
     * console.log('Background color:', styles.config.graph.background.color);
     * ```
     */
    getStyles(): import("./Styles").Styles {
        return this.#graph.getStyles();
    }

    /**
     * Get the DataManager for advanced data operations.
     * @returns The DataManager instance
     * @since 1.5.0
     */
    getDataManager(): import("./managers/DataManager").DataManager {
        return this.#graph.getDataManager();
    }

    /**
     * Get the LayoutManager for advanced layout operations.
     * @returns The LayoutManager instance
     * @since 1.5.0
     */
    getLayoutManager(): import("./managers/LayoutManager").LayoutManager {
        return this.#graph.getLayoutManager();
    }

    /**
     * Get the UpdateManager for update scheduling.
     * @returns The UpdateManager instance
     * @since 1.5.0
     */
    getUpdateManager(): import("./managers/UpdateManager").UpdateManager {
        return this.#graph.getUpdateManager();
    }

    /**
     * Get the StatsManager for performance statistics.
     * @returns The StatsManager instance
     * @since 1.5.0
     * @example
     * ```typescript
     * const stats = element.getStatsManager();
     * console.log('FPS:', stats.getSnapshot().fps);
     * ```
     */
    getStatsManager(): import("./managers/StatsManager").StatsManager {
        return this.#graph.getStatsManager();
    }

    /**
     * Get the SelectionManager for selection operations.
     * @returns The SelectionManager instance
     * @since 1.5.0
     */
    getSelectionManager(): import("./managers/SelectionManager").SelectionManager {
        return this.#graph.getSelectionManager();
    }

    /**
     * Get the EventManager for event operations.
     * @returns The EventManager instance
     * @since 1.5.0
     */
    getEventManager(): import("./managers/EventManager").EventManager {
        return this.#graph.getEventManager();
    }

    /**
     * Get the Babylon.js Scene for advanced rendering operations.
     * @returns The Babylon.js Scene
     * @since 1.5.0
     */
    getScene(): import("@babylonjs/core").Scene {
        return this.#graph.getScene();
    }

    /**
     * Get the MeshCache for mesh management.
     * @returns The MeshCache instance
     * @since 1.5.0
     */
    getMeshCache(): import("./meshes/MeshCache").MeshCache {
        return this.#graph.getMeshCache();
    }

    // ============================================================================
    // Camera and Rendering
    // ============================================================================

    /**
     * Activate the camera of the current view mode: `"orbit"` in 3D, `"2d"` in 2D.
     * @remarks
     * A camera from the other view mode is refused; change view mode with `viewMode` or
     * `setViewMode`, which switches the camera with it.
     * @param mode - Camera mode key
     * @param options - Queue options
     * @returns Promise that resolves when camera mode is set
     * @throws A `GraphtyError` with `E_BAD_COMMAND` when the camera belongs to another view mode
     * @since 1.5.0
     */
    async setCameraMode(
        mode: import("./cameras/CameraManager").CameraKey,
        options?: import("./utils/queue-migration").QueueableOptions,
    ): Promise<void> {
        return this.#graph.setCameraMode(mode, options);
    }

    /**
     * Get the current camera controller.
     * @returns The camera controller, or null if not available
     * @since 1.5.0
     */
    getCameraController(): import("./cameras/CameraManager").CameraController | null {
        return this.#graph.getCameraController();
    }

    /**
     * Set render settings: the `layoutBehavior.rendering` group.
     * @remarks
     * `onDemand` is the one setting, the same switch as `renderOnDemand`: whether a frame is
     * drawn only when the picture can have changed. A field left out keeps its value. A
     * preference of this view: it records no undo step and is not saved in a project file.
     * @example
     * ```typescript
     * await element.setRenderSettings({ onDemand: true });
     * ```
     * @param settings - The fields to change
     * @param options - Queue options; with `skipQueue` the settings apply at once
     * @returns Promise that resolves when settings are applied
     * @throws A `GraphtyError` with `E_UNKNOWN_OPTION` for a field that is not a render setting
     * (`details.available` lists them), or `E_OPTION_RANGE` for a value the setting does not take
     * @since 1.5.0
     */
    async setRenderSettings(
        settings: Record<string, unknown>,
        options?: import("./utils/queue-migration").QueueableOptions,
    ): Promise<void> {
        return this.#graph.setRenderSettings(settings, options);
    }

    /**
     * Get a node's mesh by its ID.
     * @param nodeId - The ID of the node
     * @returns The node's mesh, or null if not found
     * @since 1.5.0
     * @example
     * ```typescript
     * const mesh = element.getNodeMesh('node-1');
     * if (mesh) {
     *   console.log('Node position:', mesh.position);
     * }
     * ```
     */
    getNodeMesh(nodeId: string): import("@babylonjs/core").AbstractMesh | null {
        return this.#graph.getNodeMesh(nodeId);
    }

    /**
     * Get the XR session manager.
     * @returns The XR session manager, or undefined if not initialized
     * @since 1.5.0
     */
    getXRSessionManager(): import("./xr/XRSessionManager").XRSessionManager | undefined {
        return this.#graph.getXRSessionManager();
    }

    // ============================================================================
    // AI Control Methods
    // ============================================================================

    /**
     * Enable AI control for the graph.
     *
     * `provider: "webllm"` runs a model in the browser: install the optional package
     * `@mlc-ai/web-llm`; the model downloads on the first command.
     * @param config - AI manager configuration
     * @returns Promise that resolves when AI is enabled
     * @throws A `GraphtyError` with `E_MISSING_PACKAGE` when `provider` is `"webllm"` and
     * `@mlc-ai/web-llm` is not installed.
     * @since 1.5.0
     * @example
     * ```typescript
     * await element.enableAiControl({
     *   provider: { type: 'openai', apiKey: 'your-api-key' }
     * });
     * ```
     */
    async enableAiControl(config: import("./ai/AiManager").AiManagerConfig): Promise<void> {
        return this.#graph.enableAiControl(config);
    }

    /**
     * Disable AI control for the graph.
     * @since 1.5.0
     */
    disableAiControl(): void {
        this.#graph.disableAiControl();
    }

    /**
     * Send a command to the AI assistant.
     * @param message - The command message
     * @returns Promise with the execution result
     * @since 1.5.0
     * @example
     * ```typescript
     * const result = await element.aiCommand('Show me the most connected nodes');
     * console.log('AI response:', result.message);
     * ```
     * @param options - The saved conversation to send it into (with `history` set); an unknown
     *     one resolves `AI_HISTORY_UNAVAILABLE` with `{ reason: "unknown-conversation" }`. `via:
     *     "voice"` records that the reader spoke it (a transcript from `startVoiceInput`).
     */
    async aiCommand(
        message: string,
        options?: import("./ai/AiController").AiCommandOptions,
    ): Promise<import("./ai/AiController").ExecutionResult> {
        return this.#graph.aiCommand(message, options);
    }

    /**
     * The assistant's open conversation, as an application draws it: what the reader and the model
     * said, and the calls the model made with their outcomes as codes. Needs `history` in
     * `enableAiControl`; `ai-conversation-changed` says when to read it again.
     * @returns Its snapshot, or null without `history` or before AI is enabled.
     * @since 4.0.0
     * @example
     * ```typescript
     * await element.enableAiControl({ provider: "google", apiKey, history: "browser" });
     * element.addEventListener("ai-conversation-changed", () => draw(element.getAiConversation()));
     * ```
     */
    getAiConversation(): import("./ai/conversation/snapshot").AiConversationSnapshot | null {
        return this.#graph.getAiConversation();
    }

    /**
     * The approval requests waiting on the reader (`ai-approval-requested` asked, nothing ended
     * yet): held in this page, or reopened from the saved conversation after a reload, when they
     * are also asked again with `replayed: true`. Read it any time to draw approval cards.
     * @returns The requests, oldest first; none before AI is enabled.
     * @since 4.0.0
     * @example
     * ```typescript
     * await element.enableAiControl({ provider: "google", apiKey, history: "browser", approvals: "writes" });
     * for (const request of element.getPendingAiApprovals()) drawCard(request);
     * ```
     */
    getPendingAiApprovals(): readonly import("./events").AiApprovalRequest[] {
        return this.#graph.getPendingAiApprovals();
    }

    /**
     * The questions the model asked the reader and waits on (`ai-question-asked` asked, nothing
     * ended yet): asked in this page, or reopened from the saved conversation after a reload, when
     * they are also asked again with `replayed: true`. Read it any time to draw questions.
     * @returns The questions, oldest first; none before AI is enabled.
     * @since 4.0.0
     * @example
     * ```typescript
     * await element.enableAiControl({ provider: "google", apiKey, history: "browser", questions: true });
     * for (const question of element.getPendingAiQuestions()) drawQuestion(question);
     * ```
     */
    getPendingAiQuestions(): readonly import("./events").AiQuestionRequest[] {
        return this.#graph.getPendingAiQuestions();
    }

    /**
     * What the assistant can use with its provider and model: web search, reading web pages and
     * in-page code (`AiToolOptions`), each `"available"`, `"unsupported"`,
     * `"results-not-returned"` or `"unknown"`. Synchronous.
     * @returns The capabilities, or null before AI is enabled.
     * @since 4.0.0
     * @example
     * ```typescript
     * await element.enableAiControl({ provider: "google", apiKey, tools: { webSearch: true } });
     * const canSearch = element.getAiCapabilities()?.tools["web-search"] === "available";
     * ```
     */
    getAiCapabilities(): import("./catalog/ai").AiCapabilities | null {
        return this.#graph.getAiCapabilities();
    }

    /**
     * Press (`true`) or release (`false`) talk: while it is held the assistant listens, then sends
     * what was said as a command (`voice` in `enableAiControl`). Without `voice`, or before AI is
     * enabled, a press ends at once with `ai-voice-end` `{ code: "AI_NOT_ENABLED" }`.
     * With `{ endOnSilence: true }` the press also ends on its own once the speaker has spoken and
     * paused (`voice.silenceSeconds`); given while a press already listens, it applies to that press.
     * @param down - True to press, false to release.
     * @param options - How the press behaves.
     * @since 4.0.0
     * @example
     * ```typescript
     * talkButton.onpointerdown = () => element.aiTalk(true);
     * talkButton.onpointerup = () => element.aiTalk(false);
     * // Or: one click listens until the speaker stops.
     * talkButton.onclick = () => element.aiTalk(true, { endOnSilence: true });
     * ```
     */
    aiTalk(down: boolean, options?: import("./ai/AiManager").AiTalkOptions): void {
        this.#graph.aiTalk(down, options);
    }

    /**
     * Whether talk is on: pressed with `aiTalk(true)` (or toggled on) and still listening. It turns
     * false the moment talk is released, while what was heard is still being transcribed, and when
     * a press ends on its own (`ai-voice-end`). A talk button reads it to choose between starting
     * and stopping, and to label itself.
     * @returns True while talk is on.
     * @since 4.0.0
     * @example
     * ```typescript
     * talkButton.onclick = () => element.aiTalk(!element.isAiTalking());
     * ```
     */
    isAiTalking(): boolean {
        return this.#graph.isAiTalking();
    }

    /**
     * Stop speaking an answer at once (`ai-speech-end` `{ code: "AI_CANCELED" }`).
     * @since 4.0.0
     */
    stopAiSpeech(): void {
        this.#graph.stopAiSpeech();
    }

    /**
     * End a live conversation (`voice.mode: "live"`): its connection closes, a held press ends with
     * `AI_CANCELED`, and the next press opens another, with the conversation as saved. Does
     * nothing when none is open.
     * @since 4.0.0
     */
    endAiLive(): void {
        this.#graph.endAiLive();
    }

    /**
     * How speech would be carried in each direction now: the path, whether it is ready, why not,
     * and where the audio goes. It reads what the page and the provider offer, and starts nothing;
     * `ai-voice-support-change` says when the answer changes.
     * @returns Both directions; unavailable with `AI_NOT_ENABLED` without `voice`.
     * @since 4.0.0
     */
    getAiVoiceSupport(): Promise<import("./ai/AiManager").AiVoiceSupport> {
        return this.#graph.getAiVoiceSupport();
    }

    /**
     * The assistant's saved conversations, newest first: this element's scope, or every scope.
     * @param options - Which.
     * @param options.allKeys - True for every scope's.
     * @returns Their summaries; none without `history`.
     * @since 4.0.0
     */
    async listAiConversations(options?: {
        readonly allKeys?: boolean;
    }): Promise<readonly import("./ai/conversation/snapshot").AiConversationSummary[]> {
        return this.#graph.listAiConversations(options);
    }

    /**
     * Make a saved conversation the open one; the next `aiCommand` continues it. Called while
     * `enableAiControl` is still coming up, it waits for it, and a graph loaded later never replaces it.
     * @param id - Its id.
     * @returns Its snapshot, or null when there is none.
     * @since 4.0.0
     */
    async openAiConversation(id: string): Promise<import("./ai/conversation/snapshot").AiConversationSnapshot | null> {
        return this.#graph.openAiConversation(id);
    }

    /**
     * Start a new conversation; the open one stays saved and listed. Called while
     * `enableAiControl` is still coming up, it waits for it, and a graph loaded later never replaces it.
     * @returns Its snapshot, or null without `history`.
     * @since 4.0.0
     */
    async newAiConversation(): Promise<import("./ai/conversation/snapshot").AiConversationSnapshot | null> {
        return this.#graph.newAiConversation();
    }

    /**
     * Delete a saved conversation; deleting the open one starts a new one.
     * @param id - Its id.
     * @returns When it is deleted.
     * @since 4.0.0
     */
    async deleteAiConversation(id: string): Promise<void> {
        return this.#graph.deleteAiConversation(id);
    }

    /**
     * Name a saved conversation, or clear its name so `firstWords` titles it again. The name is the
     * reader's data: it is saved with the conversation, read back as `name` on
     * `getAiConversation()` and `listAiConversations()`, and renaming the open conversation fires
     * `ai-conversation-changed`. Renaming does not reorder the list.
     * @param id - Its id.
     * @param name - The name, trimmed; null or "" clears it.
     * @returns When it is saved; rejects when the store cannot save it.
     * @example
     * ```ts
     * await element.renameAiConversation(id, "Color by department");
     * ```
     */
    async renameAiConversation(id: string, name: string | null): Promise<void> {
        return this.#graph.renameAiConversation(id, name);
    }

    /**
     * Delete every saved conversation, of every scope: for a shared headset's or kiosk's "end session".
     * Works with no assistant enabled too: it then clears the browser's store.
     * @param options - Which store, with no assistant open on one.
     * @param options.database - The IndexedDB database `history.database` named; `graphty-ai` when absent.
     * @returns When they are deleted.
     * @since 4.0.0
     */
    async clearAiHistory(options?: { readonly database?: string }): Promise<void> {
        return this.#graph.clearAiHistory(options);
    }

    /**
     * Forget the reader's API keys, from memory and from both storages, whether or not an assistant
     * is enabled: for a "clear my data" page. An assistant already running keeps the key its provider
     * was given until `disableAiControl`.
     * @param options - Which keys.
     * @param options.provider - One provider's key; every provider's when absent.
     * @param options.prefix - `keyPersistence.prefix`, with no assistant enabled.
     * @returns When they are forgotten.
     */
    async forgetAiKeys(options?: Parameters<Graph["forgetAiKeys"]>[0]): Promise<void> {
        return this.#graph.forgetAiKeys(options);
    }

    /**
     * A saved conversation as JSON, in the published `graphty-ai-conversation` format (version 1).
     * @param id - Its id.
     * @returns The JSON text, or null when there is none.
     * @since 4.0.0
     */
    async exportAiConversation(id: string): Promise<string | null> {
        return this.#graph.exportAiConversation(id);
    }

    /**
     * Get the current AI status.
     * @returns The AI status, or null if AI is not enabled
     * @since 1.5.0
     */
    getAiStatus(): import("./ai/AiStatus").AiStatus | null {
        return this.#graph.getAiStatus();
    }

    /**
     * Subscribe to AI status changes.
     * @param callback - Callback function for status changes
     * @returns Unsubscribe function
     * @since 1.5.0
     * @example
     * ```typescript
     * const unsubscribe = element.onAiStatusChange((status) => {
     *   console.log('AI state:', status.state);
     * });
     * // Later: unsubscribe();
     * ```
     */
    onAiStatusChange(callback: import("./ai/AiStatus").StatusChangeCallback): () => void {
        return this.#graph.onAiStatusChange(callback);
    }

    /**
     * Cancel the current AI command.
     * @since 1.5.0
     */
    cancelAiCommand(): void {
        this.#graph.cancelAiCommand();
    }

    /**
     * Answer a request the assistant made for the reader's approval (`ai-approval-requested`): a
     * change it held because it was large, slow, replaced the graph, could not be undone, fetched a
     * URL the reader did not give, or the `approvals` policy asked. The message that made it
     * continues: approve runs the held calls (with any `calls[].arguments` the reader edited) as
     * one more step of the message; deny drops them; either way the model hears the decision and
     * answers. A new message, `cancelAiCommand()` or an undo of the message ends the request
     * instead (`ai-pending-resolved`).
     * @param id - The request's id, from the event.
     * @param answer - The reader's answer: `{ approve }`, and optionally `calls` with edited arguments.
     * @returns The message's final result, which `ai-command-complete` also carries:
     *     `AI_COMPLETED`, `AI_APPROVAL_DENIED` or `AI_APPROVAL_STALE` with the model's answer,
     *     `AI_CONFIRMATION_NEEDED` with a new request when another limit holds the calls again, or
     *     `AI_NOT_ENABLED`. An answer given while its message is still running waits for it.
     * @since 4.0.0
     * @example
     * ```typescript
     * element.addEventListener("ai-approval-requested", async (event) => {
     *     const { request } = event.detail;
     *     await element.resolveAiApproval(request.id, { approve: window.confirm("Apply it?") });
     * });
     * ```
     */
    async resolveAiApproval(
        id: string,
        answer: import("./ai/AiController").AiApprovalAnswer,
    ): Promise<import("./ai/AiController").ExecutionResult> {
        return this.#graph.resolveAiApproval(id, answer);
    }

    /**
     * Answer a question the model asked the reader (`ai-question-asked`, with `questions: true`).
     * The message that asked continues: the answer is its question's result, and the model goes
     * on. A new message, `cancelAiCommand()` or an undo of the message ends the question instead
     * (`ai-pending-resolved`).
     * @param id - The question's id, from the event.
     * @param answer - One of its choices, by value; or several, for a question that takes several.
     * @param options - How it was given: `typed` lets a text the reader wrote, outside the choices,
     *     go to the model as written.
     * @returns The message's final result, which `ai-command-complete` also carries;
     *     `AI_ANSWER_INVALID` when the answer is not among the choices (the question stays open);
     *     `AI_APPROVAL_STALE` when the question is no longer open; or `AI_NOT_ENABLED`.
     * @since 4.0.0
     * @example
     * ```typescript
     * element.addEventListener("ai-question-asked", (event) => {
     *     const { request } = event.detail;
     *     for (const choice of request.choices) {
     *         const button = document.createElement("button");
     *         button.textContent = choice;
     *         button.onclick = () => void element.answerAiQuestion(request.id, choice);
     *         document.body.append(button);
     *     }
     * });
     * ```
     */
    async answerAiQuestion(
        id: string,
        answer: string | readonly string[],
        options?: import("./ai/AiController").AiAnswerOptions,
    ): Promise<import("./ai/AiController").ExecutionResult> {
        return this.#graph.answerAiQuestion(id, answer, options);
    }

    /**
     * Get the AI manager.
     * @returns The AI manager, or null if not enabled
     * @since 1.5.0
     */
    getAiManager(): import("./ai/AiManager").AiManager | null {
        return this.#graph.getAiManager();
    }

    /**
     * Check if AI control is enabled.
     * @returns True if AI is enabled
     * @since 1.5.0
     */
    isAiEnabled(): boolean {
        return this.#graph.isAiEnabled();
    }

    /**
     * Retry the last AI command that failed.
     * @returns Promise with the execution result
     * @since 1.5.0
     */
    async retryLastAiCommand(): Promise<import("./ai/AiController").ExecutionResult> {
        return this.#graph.retryLastAiCommand();
    }

    /**
     * Get the API key manager.
     * @returns The API key manager, or null if not created
     * @since 1.5.0
     */
    getApiKeyManager(): import("./ai/keys/ApiKeyManager").ApiKeyManager | null {
        return this.#graph.getApiKeyManager();
    }

    /**
     * Create an API key manager for persistent key storage.
     * This is a static method - the manager is not tied to any specific graph instance.
     * @returns The created API key manager
     * @since 1.5.0
     * @example
     * ```typescript
     * const keyManager = await Graphty.createApiKeyManager();
     * await keyManager.setKey('openai', 'your-api-key');
     * ```
     */
    static createApiKeyManager(): Promise<import("./ai/keys/ApiKeyManager").ApiKeyManager> {
        return Graph.createApiKeyManager();
    }

    /**
     * Get the voice input adapter.
     * @returns The voice input adapter
     * @since 1.5.0
     */
    getVoiceAdapter(): import("./ai/input/VoiceInputAdapter").VoiceInputAdapter {
        return this.#graph.getVoiceAdapter();
    }

    /**
     * Start voice input for AI commands.
     * @param options - Voice input options
     * @param options.continuous - Whether to continue listening after results
     * @param options.interimResults - Whether to report interim (non-final) results
     * @param options.language - BCP 47 language tag (e.g., "en-US"); without one the browser
     *   recognizes the page's language (`<html lang>`)
     * @param options.onTranscript - Callback for this session's transcript results; it is not
     *   called again once the session ends or another starts
     * @param options.onStart - Callback when voice input starts
     * @returns True if voice input started successfully
     * @since 1.5.0
     * @example
     * ```typescript
     * const started = element.startVoiceInput({
     *   onTranscript: (text, isFinal) => {
     *     if (isFinal) element.aiCommand(text, { via: "voice" });
     *   },
     *   onStart: (started) => console.log('Voice started:', started)
     * });
     * ```
     */
    startVoiceInput(options?: {
        continuous?: boolean;
        interimResults?: boolean;
        language?: string;
        onTranscript?: (text: string, isFinal: boolean) => void;
        onStart?: (started: boolean, error?: string) => void;
    }): boolean {
        return this.#graph.startVoiceInput(options);
    }

    /**
     * Stop voice input.
     * @since 1.5.0
     */
    stopVoiceInput(): void {
        this.#graph.stopVoiceInput();
    }

    /**
     * Check if voice input is active.
     * @returns True if voice input is active
     * @since 1.5.0
     */
    isVoiceActive(): boolean {
        return this.#graph.isVoiceActive();
    }

    /**
     * Whether this graph may use hardware acceleration.
     *
     * `"auto"` uses an accelerator when one can be attached and runs on the CPU when one
     * cannot; `"off"` never looks; `"required"` turns absence into a thrown `E_NO_ACCELERATOR`
     * rather than a quiet CPU result. Acceleration itself is one import away:
     * `import "@graphty/graphty-element/webgpu"`, and nothing else.
     * @remarks
     * This is a session setting and the element never persists it. Remembering that a reader
     * switched acceleration off, and restoring the choice on their next visit, is the host
     * application's storage: an element that wrote to a host page's storage uninvited would be
     * a surprise the host cannot anticipate, and a restored preference would fight the
     * attribute the host page wrote in its own markup.
     * @returns What the consumer asked for. `"auto"` unless it was set.
     * @since 2.0.0
     * @example HTML attribute
     * ```html
     * <graphty-element acceleration="required"></graphty-element>
     * ```
     */
    @property({ attribute: "acceleration", reflect: true })
    get acceleration(): AccelerationPolicy {
        return this.#graph.acceleration.policy;
    }
    /**
     * Sets the acceleration policy and applies it immediately.
     *
     * An unrecognized value is reported and then ignored, leaving the previous policy in
     * force. It is not thrown. Lit drives this setter from `attributeChangedCallback`, so a
     * throw here would abort attribute processing and leave the element unrendered -- a typo
     * in markup would take the whole graph down. HTML has never behaved that way about an
     * attribute value, and an embedded component must not be the first thing that does.
     *
     * The report is deliberately loud, because the quiet failure is the dangerous one: a page
     * that meant `required` and wrote `requried` would otherwise run on the CPU and look
     * healthy.
     */
    set acceleration(value: AccelerationPolicy) {
        const oldValue = this.#graph.acceleration.policy;

        if (!isAccelerationPolicy(value)) {
            elementLogger.error(
                `acceleration must be "auto", "off" or "required", not ` +
                    `"${String(value)}". Keeping "${oldValue}". ` +
                    "See https://graphty.app/docs/graphty-element/guide/acceleration",
            );
            return;
        }

        // Written through the session, and read back off the one controller behind both, so the
        // attribute, `session.acceleration` and the hardware cannot disagree about the policy.
        this.#graph.getSession().acceleration = value;
        this.requestUpdate("acceleration", oldValue);
    }

    /**
     * Whether the graph's readers read only what is shown: the part of the graph the filters leave
     * visible. The time window is not part of it: a window step hides elements by drawing and never
     * moves the layout.
     * @remarks
     * On by default, since a filter means the subset you work with: a reader that names no scope
     * reads the working graph. Off, every reader reads
     * the whole graph, as before this option existed. The graph itself is not copied or
     * changed -- edits, undo and the project file act on all of it, hidden nodes keep their
     * positions, styles and results, and a reader that names the whole graph still reads all of it.
     * A session setting, the same one as `session.workingGraph`: it records no undo step and is not
     * saved in a project file.
     * @returns True when on.
     * @since 3.40.0
     * @example HTML attribute
     * ```html
     * <graphty-element working-graph="false"></graphty-element>
     * ```
     */
    @property({
        attribute: "working-graph",
        converter: { fromAttribute: (value: string | null): boolean => value !== "false" },
    })
    get workingGraph(): boolean {
        return this.#graph.getSession().workingGraph;
    }
    /**
     * Switches the working graph on or off.
     */
    set workingGraph(value: boolean) {
        const oldValue = this.workingGraph;
        this.#graph.getSession().workingGraph = value;
        this.requestUpdate("workingGraph", oldValue);
    }

    /**
     * Which renderer draws the graph: `"webgl"` (the default), `"webgpu"`, or `"auto"` for WebGPU
     * where the browser has it.
     *
     * Read once, when the element is first drawn; set it in markup or before the element is
     * connected. Where WebGPU is asked for and the browser cannot open it, the graph is drawn
     * with WebGL and {@link rendererStatus} says why -- the choice is made before the first
     * frame, never by switching mid-run.
     * @remarks
     * WebGL stays the default because WebXR has no WebGPU binding in any shipping browser: under
     * WebGPU the VR and AR buttons report the mode unavailable. See the renderer guide for what
     * else differs and the measured frame times.
     * @returns What the consumer asked for. `"webgl"` unless it was set.
     * @since 3.3.0
     * @example HTML attribute
     * ```html
     * <graphty-element renderer="auto"></graphty-element>
     * ```
     */
    @property({ attribute: "renderer", reflect: true })
    get renderer(): RendererRequest {
        return this.#graph.rendererRequest;
    }
    /**
     * Sets the renderer the element opens when it is first drawn.
     *
     * An unrecognized value, or a change once the element is drawing, is reported and ignored
     * rather than thrown, for the reason given on `acceleration`: Lit drives this setter from
     * `attributeChangedCallback`, and a throw there would leave the element unrendered.
     */
    set renderer(value: RendererRequest) {
        const oldValue = this.#graph.rendererRequest;

        try {
            this.#graph.setRenderer(value);
        } catch (error) {
            elementLogger.error(`${error instanceof Error ? error.message : String(error)}. Keeping "${oldValue}".`);
            return;
        }

        this.requestUpdate("renderer", oldValue);
    }

    /**
     * How nodes are drawn: `"objects"` (the default), a mesh per node, or `"batched"`, every
     * eligible node of one look in one draw call. A node a batch cannot draw stays an object, with
     * no change to the picture. It can change at any time.
     *
     * While a layout runs on the GPU, `"batched"` also skips the frames between two landings of
     * the layout's batches, even with `renderOnDemand` off: such a frame would show the same
     * positions again and take GPU time from the layout. A camera move, hover, a restyle or other
     * work still draws at once, and a settled graph is drawn every frame unless `renderOnDemand` is
     * on. `"objects"` draws every frame. The one change not drawn at once is your own code setting
     * a property of something already in the Babylon.js scene (through `graph.scene`, a material's
     * color, say): during the layout that waits for its next landing. Use `"objects"` if it must
     * show at once.
     *
     * `"batched"` needs WebGL2 or WebGPU. On a WebGL1 context every node is drawn as an object, as
     * under `"objects"`: `rowCounts.batchedNodes` stays 0, and `limits` are not in force
     * (`W_LIMITS_IGNORED`).
     *
     * To switch to `"batched"` by graph size, set `batchedAboveNodes`.
     * @returns The path asked for.
     * @example
     * ```html
     * <graphty-element render-path="batched"></graphty-element>
     * ```
     */
    @property({ attribute: "render-path" })
    get renderPath(): RenderPath {
        return this.#graph.renderPath;
    }
    /**
     * Sets how nodes are drawn. An unknown value is reported and ignored, as `renderer`'s is.
     */
    set renderPath(value: RenderPath) {
        const oldValue = this.#graph.renderPath;

        try {
            this.#graph.setRenderPath(value);
        } catch (error) {
            elementLogger.error(`${error instanceof Error ? error.message : String(error)}. Keeping "${oldValue}".`);
            return;
        }

        this.requestUpdate("renderPath", oldValue);
    }

    /**
     * The node count above which the element draws on renderPath `"batched"` by itself, or
     * undefined (the default) for never. Past it, `renderPath` becomes `"batched"` before the nodes
     * that cross it are stored, whether they arrive in one write or over many; it does not go back
     * when the graph shrinks, which draws the same picture. Set `renderPath` yourself to leave it.
     * @returns The threshold.
     * @example
     * ```html
     * <graphty-element batched-above-nodes="10000"></graphty-element>
     * ```
     */
    @property({ attribute: "batched-above-nodes", converter: { fromAttribute: sizeThresholdFromAttribute } })
    get batchedAboveNodes(): number | undefined {
        return this.#graph.batchedAboveNodes;
    }
    /**
     * Sets the node threshold. A value that is not a number of at least 0 is reported and ignored.
     */
    set batchedAboveNodes(value: number | undefined) {
        const oldValue = this.#graph.batchedAboveNodes;

        try {
            this.#graph.setBatchedAboveNodes(value);
        } catch (error) {
            elementLogger.error(
                `${error instanceof Error ? error.message : String(error)}. Keeping ${String(oldValue)}.`,
            );
            return;
        }

        this.requestUpdate("batchedAboveNodes", oldValue);
    }

    /**
     * The edge count above which an `antialias` of `true` draws as `"at-rest"`, or undefined (the
     * default) for never. Followed every frame, both ways: while the graph holds more edges,
     * `antialias` reads `"at-rest"`, and `true` again once it holds no more than this. Any other
     * `antialias` setting is left as it is.
     * @returns The threshold.
     * @example
     * ```html
     * <graphty-element at-rest-above-edges="100000"></graphty-element>
     * ```
     */
    @property({ attribute: "at-rest-above-edges", converter: { fromAttribute: sizeThresholdFromAttribute } })
    get atRestAboveEdges(): number | undefined {
        return this.#graph.atRestAboveEdges;
    }
    /**
     * Sets the edge threshold. A value that is not a number of at least 0 is reported and ignored.
     */
    set atRestAboveEdges(value: number | undefined) {
        const oldValue = this.#graph.atRestAboveEdges;

        try {
            this.#graph.setAtRestAboveEdges(value);
        } catch (error) {
            elementLogger.error(
                `${error instanceof Error ? error.message : String(error)}. Keeping ${String(oldValue)}.`,
            );
            return;
        }

        this.requestUpdate("atRestAboveEdges", oldValue);
    }

    /**
     * Whether the canvas is drawn with multisampling (4x), which smooths the edges of lines and
     * nodes. `false` turns it off: harder edges, and faster frames when there are very many edges.
     * Nothing else about the picture changes. Under renderPath "batched" it also draws plain straight
     * 3D edges with a cheaper line program that draws the same pixels.
     *
     * `"at-rest"` draws every frame while anything moves -- a layout running, the camera, a data or
     * style change, an animation, a pointer held down on the canvas -- as `false` does, and once the
     * scene is still draws one frame
     * multisampled, the same picture `true` draws, and keeps it on screen. It holds that frame by not
     * drawing again until something changes, as `layoutBehavior.rendering.onDemand` does, whether or
     * not that is set. A screenshot taken at any time is the multisampled picture.
     *
     * `"shader"` builds the canvas without multisampling, as `false` does, and draws plain straight
     * edges with their edges smoothed by the line shader itself: smooth lines, still or moving, at
     * close to `false`'s cost (under renderPath "batched", with the cheaper line program). Both render
     * paths draw the same picture. Everything else -- nodes, curved, looped, bent, arc, animated,
     * dashed and capped lines, and lines with `blending` off -- is smoothed after the frame is drawn,
     * by one full-canvas FXAA pass, whose cost does not grow with the graph.
     * @remarks
     * Set it as an attribute, in any position in the tag, or as a property before using any other
     * property or method of the element: the engine reads it once, when it is built. After that,
     * an element built with `true` or `"at-rest"` switches between those two at any time; any
     * other change takes effect only on a new element and raises the warning `W_ANTIALIAS_LATE`,
     * as a `graphty-warning` event.
     *
     * With `atRestAboveEdges` set, a `true` reads and draws as `"at-rest"` while the graph holds
     * more edges than that.
     * @experimental cosmograph
     * @example
     * ```html
     * <graphty-element render-path="batched" antialias="at-rest"></graphty-element>
     * <graphty-element render-path="batched" antialias="shader"></graphty-element>
     * ```
     * @returns The setting; true by default.
     */
    @property({ attribute: "antialias", converter: { fromAttribute: antialiasFromAttribute } })
    get antialias(): Antialias {
        return this.#builtGraph?.antialias ?? this.#antialias ?? antialiasFromAttribute(this.getAttribute("antialias"));
    }
    /**
     * Sets how the canvas multisamples. Once the engine is built, a change it cannot make raises
     * `W_ANTIALIAS_LATE` and changes nothing.
     */
    set antialias(value: Antialias) {
        const oldValue = this.antialias;
        const built = this.#builtGraph;
        if (built === undefined) {
            this.#antialias = value;
        } else if (!built.setAntialias(value)) {
            this.#warn({ code: "W_ANTIALIAS_LATE", params: { requested: value, active: built.antialias } });
            return;
        }

        this.requestUpdate("antialias", oldValue);
    }

    /**
     * Whether the WebGL canvas keeps each drawn frame (WebGL's `preserveDrawingBuffer`), so the
     * page can read the canvas between frames with `canvas.toDataURL()`, `toBlob()` or
     * `drawImage(canvas)`. `false` saves a full-frame copy on every frame drawn; a read of the
     * canvas outside a frame then gets a blank image. `captureScreenshot` and `captureAnimation`
     * work either way. Read once, when the element builds its engine; a WebGPU canvas never keeps
     * its frames.
     * @remarks
     * Set it as an attribute, in any position in the tag, or as a property before using any other
     * property or method of the element. A later change takes effect only on a new element and
     * raises the warning `W_PRESERVE_DRAWING_BUFFER_LATE`, as a `graphty-warning` event.
     * @example
     * ```html
     * <graphty-element preserve-drawing-buffer="false"></graphty-element>
     * ```
     * @returns Whether the canvas keeps each drawn frame; true by default.
     */
    @property({
        attribute: "preserve-drawing-buffer",
        converter: { fromAttribute: preserveDrawingBufferFromAttribute },
    })
    get preserveDrawingBuffer(): boolean {
        return (
            this.#builtGraph?.preserveDrawingBuffer ??
            this.#preserveDrawingBuffer ??
            preserveDrawingBufferFromAttribute(this.getAttribute("preserve-drawing-buffer"))
        );
    }
    /**
     * Sets whether the canvas keeps each drawn frame. Once the engine is built a different value
     * changes nothing and raises `W_PRESERVE_DRAWING_BUFFER_LATE`.
     */
    set preserveDrawingBuffer(value: boolean) {
        const oldValue = this.preserveDrawingBuffer;
        const built = this.#builtGraph;
        if (built === undefined) {
            this.#preserveDrawingBuffer = value;
        } else if (value !== built.preserveDrawingBuffer) {
            this.#warn({
                code: "W_PRESERVE_DRAWING_BUFFER_LATE",
                params: { requested: value, active: built.preserveDrawingBuffer },
            });
            return;
        }

        this.requestUpdate("preserveDrawingBuffer", oldValue);
    }

    /**
     * Re-dispatches a skybox's graph event under the element's own name, with plain values:
     * `graphty-skybox-loaded` (`{ url }`) or `graphty-skybox-failed` (`E_IMAGE_LOAD`, `params.url`).
     * @param event - Any graph event; only the skybox ones are announced.
     */
    #announceSkybox(event: GraphEvent): void {
        if (event.type !== "skybox-loaded" && event.type !== "skybox-failed") {
            return;
        }

        const url = typeof event.url === "string" ? event.url : "";
        const detail: GraphtySkyboxLoadedDetail | CodedFact<"E_IMAGE_LOAD"> =
            event.type === "skybox-loaded" ? { url } : { code: "E_IMAGE_LOAD", params: { url: url.slice(0, 256) } };
        this.dispatchEvent(new CustomEvent(`graphty-${event.type}`, { detail, bubbles: true, composed: true }));
    }

    /**
     * Dispatches a warning as a `graphty-warning` event.
     * @param warning - The code and its parameters.
     */
    #warn(warning: CodedFact<GraphtyWarningCode>): void {
        this.dispatchEvent(new CustomEvent("graphty-warning", { detail: warning, bubbles: true, composed: true }));
    }

    /**
     * The most nodes and edges a load may bring, past the shipped `DEFAULT_LIMITS` (100,000 nodes,
     * 1,000,000 edges); a field left out keeps its default. Honored under
     * `render-path="batched"`. Under `"objects"` the defaults stand, a larger load is still refused
     * with `E_TOO_LARGE`, and setting `limits` raises `limits-warning` with `W_LIMITS_IGNORED`
     * (`{ renderPath }`). A switch to `"objects"` while the graph is past the defaults is refused
     * with an `error` event carrying `E_TOO_LARGE`, and the path stays `"batched"`.
     * `session.capabilities.limits` reports the limits in force.
     *
     * `objectRows` and `objectEdges` (defaults 100,000 and 1,000,000) are how many nodes and edges
     * may be drawn as objects of their own, for a look no batch draws (a border, an arrow head).
     * Past either, later rows draw as plain bodies and plain lines, and `limits-warning` says so
     * with `W_OBJECT_CAP` (`{ of, wanted, cap }`).
     *
     * `fullDetailTriangleBudget` (default 1,000,000, honored on both render paths) is how many
     * triangles the nodes may draw at full detail, each node counted as the default shape's 320.
     * Past it a node no style layer gives a `node.meshDetail` is drawn `"low"`; a layer that sets
     * one keeps it. Raise it for full detail on a larger graph on a fast GPU, lower it for a slow one.
     * @returns The limits asked for.
     * @experimental cosmograph
     * @example
     * ```js
     * graph.renderPath = "batched";
     * graph.limits = { renderCeiling: 1_000_000 };
     * ```
     */
    @property({ attribute: false })
    get limits(): Readonly<LimitsOption> {
        return this.#graph.limits;
    }
    /**
     * Sets the limits. A value that is not a whole number of at least 1 is reported and ignored.
     */
    set limits(value: LimitsOption) {
        const oldValue = this.#graph.limits;

        try {
            this.#graph.setLimits(value);
        } catch (error) {
            elementLogger.error(`${error instanceof Error ? error.message : String(error)}.`);
            return;
        }

        this.requestUpdate("limits", oldValue);
    }

    /**
     * How many nodes and edges each render path is drawing, as of the last frame.
     * @returns The counts.
     */
    get rowCounts(): RowCounts {
        return this.#graph.rowCounts;
    }

    /**
     * Which renderer is drawing, and why when it is not the one asked for.
     *
     * `active` is `"webgl"` or `"webgpu"`; `reason` is set only when WebGPU was asked for and
     * WebGL is drawing instead (no `navigator.gpu`, or no adapter or device could be opened).
     * Null until the element has initialized its renderer, which it does once connected; the
     * `render-initialized` event fires after.
     * @returns The status, or null before the renderer has been chosen.
     * @since 3.3.0
     * @example
     * ```typescript
     * await element.updateComplete;
     * const { active, reason } = element.rendererStatus ?? {};
     * ```
     */
    get rendererStatus(): RendererStatus | null {
        return this.#graph.rendererStatus;
    }

    /**
     * Gets the graph drawn again after the browser took away its graphics device.
     *
     * When the WebGL context or the WebGPU device is lost (a driver reset, a GPU process crash),
     * the element fires `render-lost` and asks for the device back by itself; `render-restored`
     * follows once the graph is drawn again. The data, the styles, the camera and the undo
     * history are never touched. Call this when the device has not come back -- from a "Restart
     * viewer" button, say: it asks the browser again and rebuilds the picture from the graph in
     * memory, with nothing loaded again. It resolves at once while nothing is lost.
     * @returns A promise that resolves when the graph is drawn again.
     * @throws A `GraphtyError` with `E_RENDER_LOST` when the browser cannot give a WebGL context
     *     back, or `E_DEVICE_LOST` when no new WebGPU device can be opened.
     * @since 3.53.0
     * @example
     * ```js
     * const element = document.querySelector("graphty-element");
     * element.addEventListener("render-lost", () => {
     *     restartButton.hidden = false;
     * });
     * element.addEventListener("render-restored", () => {
     *     restartButton.hidden = true;
     * });
     * restartButton.addEventListener("click", () => element.restartRenderer());
     * ```
     */
    restartRenderer(): Promise<void> {
        return this.#graph.restartRenderer();
    }

    /**
     * The node count at or above which accelerated work uses the accelerator.
     *
     * Below it the element takes the CPU path even with an accelerator attached, and
     * `capabilities.acceleration.state` reads `"idle"`. Unset, layouts use the accelerator
     * whenever there is one and each algorithm keeps a built-in floor measured on one card (see
     * the acceleration guide). Any value you set, including 0, replaces those floors for every
     * layout and algorithm; set it when you have measured the machine your graphs are drawn on.
     * @since 2.0.0
     * @example
     * ```html
     * <graphty-element acceleration-min-nodes="5000"></graphty-element>
     * ```
     * @returns The threshold in force.
     */
    @property({ attribute: "acceleration-min-nodes", type: Number, reflect: true })
    get accelerationMinNodes(): number {
        return this.#graph.acceleration.minNodes;
    }
    /**
     * Sets the threshold and applies it immediately.
     *
     * A value that is not a whole number of 0 or more is reported and then ignored, leaving the
     * previous threshold in force, for the reason the `acceleration` setter states: Lit drives
     * this from `attributeChangedCallback`, and a throw there would leave the element unrendered.
     * @param value - The node count at or above which accelerated work uses the accelerator.
     */
    set accelerationMinNodes(value: number) {
        const oldValue = this.#graph.acceleration.minNodes;

        try {
            this.#graph.acceleration.setMinNodes(value);
        } catch (error: unknown) {
            // NaN is the one case the markup reads better than the value: Lit's `type: Number`
            // converter runs before this setter, so `acceleration-min-nodes="many"` arrives here
            // as NaN and an author told `not "NaN"` would have to work out which of their
            // attributes that was. Every other bad value names itself, including a property write
            // that never went near the attribute.
            const written = Number.isNaN(value)
                ? (this.getAttribute("acceleration-min-nodes") ?? "NaN")
                : String(value);

            elementLogger.error(
                `acceleration-min-nodes must be a whole number of 0 or more, ` +
                    `not "${written}". Keeping ${String(oldValue)}. ` +
                    "See https://graphty.app/docs/graphty-element/guide/acceleration",
                asError(error),
            );
            return;
        }

        this.requestUpdate("accelerationMinNodes", oldValue);
    }

    /**
     * The acceleration controller, which is the Graph's -- the element does not build one.
     *
     * Every transition the session publishes (acceleration and XR) is mirrored as a
     * `graphty-capabilities-change` DOM event, so a page with a tag and six lines of script can
     * show whether the GPU is in use, whether VR can be entered, say why not, and update itself
     * when a device is lost -- without importing a module or naming a single GPU type. The
     * mirror carries the same object `element.session.capabilities` returns, so the two channels
     * cannot disagree.
     * @returns The controller.
     */
    #ensureAcceleration(): AccelerationController {
        const controller = this.#graph.acceleration;

        if (!this.#capabilitiesMirrored) {
            this.#graph.getSession().on("capabilities:changed", ({ capabilities }) => {
                // The status carries the policy, so a policy written through
                // `element.session.acceleration` lands here too, and the attribute reflects it.
                this.requestUpdate("acceleration");
                this.dispatchEvent(
                    new CustomEvent("graphty-capabilities-change", {
                        detail: { capabilities } satisfies GraphtyCapabilitiesChangeDetail,
                        bubbles: true,
                        composed: true,
                    }),
                );
            });
            this.#capabilitiesMirrored = true;
        }

        return controller;
    }
}

// Type alias for easier importing
export type GraphtyElement = Graphty;

/*
 * Registration is guarded rather than done by Lit's `@customElement`, which throws when the tag is
 * taken. A page can evaluate this module twice (two bundles that each carry a copy, or a page that
 * registered its own element first), and a throw here would abort every script that imported it.
 * The first definition wins; a different class under the tag is reported, because elements the
 * second copy creates will not be instances of its own class.
 */
const registered = customElements.get("graphty-element");
if (registered === undefined) {
    customElements.define("graphty-element", Graphty);
} else if (registered !== Graphty) {
    elementLogger.warn(
        "is already defined by another class, so this copy of " +
            "@graphty/graphty-element was not registered. Two copies of the package are loaded; " +
            "make every import resolve to one.",
    );
}

/** The detail of `graphty-run-change`: the run as it stands now, and which phase it reached. */
export type GraphtyRunChangeDetail = Pick<RunChange, "run" | "phase">;

/**
 * The detail of `graphty-history-change`: the undo cursor and what the next undo and redo would do,
 * enough for an Undo and a Redo button. A history panel reads `session.history` for the steps.
 */
export interface GraphtyHistoryChangeDetail {
    /** Why the history changed. */
    readonly reason: SessionEventMap["history:changed"]["reason"];
    /** `session.history.version`: bumps on every change. */
    readonly version: number;
    /** `session.history.position`: how many steps are applied. */
    readonly position: number;
    /** How many steps the history holds. */
    readonly steps: number;
    /** Whether an undo would do anything. */
    readonly canUndo: boolean;
    /** Whether a redo would do anything. */
    readonly canRedo: boolean;
}

/** The detail of `graphty-note-change`: which note, what happened to it, and what caused it. */
export type GraphtyNoteChangeDetail = Pick<NoteChange, "id" | "change" | "fields" | "cause">;

/**
 * The detail of `graphty-model-change`: what happened to one model a style layer names, by what the
 * layer named (`ref`, the URL or asset id as written), with the layers that name it, its state and
 * its coded problems. Fires once per model and state, never once per node.
 */
export type GraphtyModelChangeDetail = ModelChange;

/**
 * The detail of `graphty-skybox-loaded`: the skybox image whose texture arrived. Fires once per new
 * skybox image; one that cannot be loaded fires `graphty-skybox-failed` (`E_IMAGE_LOAD`) instead.
 */
export interface GraphtySkyboxLoadedDetail {
    /** The image, as the background's `data` gave it: a URL or a `data:` address. */
    readonly url: string;
}

/** The detail of `graphty-capabilities-change`: the same document as `session.capabilities`. */
export interface GraphtyCapabilitiesChangeDetail {
    /** The acceleration and XR capabilities after the change. */
    readonly capabilities: SessionCapabilities;
}

/*
 * The tag, declared to TypeScript.
 *
 * `document.createElement("graphty-element")` and `document.querySelector("graphty-element")` are
 * how a page reaches a custom element, and without this block TypeScript answers both with a bare
 * `HTMLElement` -- so a consumer who wants `nodeData`, `layout` or `session` has to cast, and the
 * cast is the thing that goes stale when a property is renamed. The package's own extension
 * contract says a third party must be able to write against it "without casting or re-declaring a
 * type the element already has", and this is the declaration that makes the ordinary two lines of
 * DOM code obey it.
 *
 * It lives beside the `customElements.define` call on purpose: the tag name is written twice in this
 * file and nowhere else, so the two cannot drift apart unnoticed.
 */
declare global {
    interface HTMLElementTagNameMap {
        "graphty-element": Graphty;
    }

    // The DOM events the element dispatches about itself. Every one is prefixed, so declaring them
    // on every element names nothing a page could already be using, and
    // `element.addEventListener("graphty-run-change", (e) => e.detail)` type-checks without a cast.
    interface HTMLElementEventMap {
        /** Emitted when an algorithm run starts, progresses, finishes or fails, with the run as it stands now. */
        "graphty-run-change": CustomEvent<GraphtyRunChangeDetail>;
        /** Emitted while a load, a prepare or a run makes progress, and once when it stops. */
        "graphty-progress-change": CustomEvent<ProgressChange>;
        /** Emitted when the selection changes, with what was added and removed. */
        "graphty-selection-change": CustomEvent<SelectionDelta>;
        /** Emitted when a filter, a time window or the context flag changes what is visible. */
        "graphty-visibility-change": CustomEvent<VisibilityChange>;
        /** Emitted when the undo history changes: what an undo and a redo would now do. */
        "graphty-history-change": CustomEvent<GraphtyHistoryChangeDetail>;
        /** Emitted when a note is created, updated or removed, including by undo, redo and opening a project. */
        "graphty-note-change": CustomEvent<GraphtyNoteChangeDetail>;
        /** Emitted when a 3D model a style layer names changes state, once per model and state. */
        "graphty-model-change": CustomEvent<GraphtyModelChangeDetail>;
        /** Emitted when the project's name or its unsaved-changes flag changes. Nothing is emitted at startup. */
        "graphty-project-status": CustomEvent<ProjectStatus>;
        /** Emitted when `session.capabilities` changes, such as what acceleration is in use. */
        "graphty-capabilities-change": CustomEvent<GraphtyCapabilitiesChangeDetail>;
        /** Emitted when a node is clicked, with the node's id. */
        "graphty-node-click": CustomEvent<NodeEventDetail>;
        /** Emitted when the pointer moves onto a node, with the node's id. */
        "graphty-node-hover": CustomEvent<NodeEventDetail>;
        /** Emitted when a node starts being dragged, with the node's id. */
        "graphty-node-drag-start": CustomEvent<NodeEventDetail>;
        /** Emitted when a dragged node is let go, with the node's id. */
        "graphty-node-drag-end": CustomEvent<NodeEventDetail>;
        /** Emitted when the pointer moves onto an edge, with the edge's id and its tooltip's words. */
        "graphty-edge-hover": CustomEvent<EdgeEventDetail>;
        /** Emitted when an edge is clicked, with the edge's id and ends, the button and the modifier keys. */
        "graphty-edge-click": CustomEvent<EdgeEventDetail>;
        /** Emitted when how many node labels are drawn, or hidden and why, changes. */
        "graphty-label-change": CustomEvent<NodeLabelCounts>;
        /** Emitted once the element has started, with the experiments it switched on and the ids it did not recognize. */
        "graphty-features": CustomEvent<EnabledFeatures>;
        /** Emitted when expanding nodes from their data source begins, with the seed node ids. */
        "graphty-source-expand-start": CustomEvent<SourceExpandStart>;
        /** Emitted when expanding nodes from their data source has added their neighbors. */
        "graphty-source-expanded": CustomEvent<SourceExpanded>;
        /** Emitted when expanding nodes from their data source failed, with a code and its facts. */
        "graphty-source-expand-failed": CustomEvent<SourceExpandFailed>;
        /** Emitted when a load added a data source, or replaced one in place: which source, where it came from and how it was loaded. */
        "graphty-source-loaded": CustomEvent<SourceLoaded>;
        /** Emitted when where autosave stands changes. */
        "graphty-autosave-status": CustomEvent<AutosaveStatus>;
        /** Emitted when autosave restored the project automatically, with what it brought back. */
        "graphty-autosave-restored": CustomEvent<AutosaveRestored>;
        /** Emitted when an autosaved project could be restored but was not restored automatically, and why. */
        "graphty-autosave-available": CustomEvent<AutosaveAvailable>;
        /** Emitted once when the browser may delete this site's storage while unsaved work is only in autosave (`W_AUTOSAVE_ORIGIN_EPHEMERAL`). */
        "graphty-autosave-at-risk": CustomEvent<AutosaveAtRisk>;
        /** Emitted for a notice that stops nothing, as a code and its facts. */
        "graphty-warning": CustomEvent<CodedFact<GraphtyWarningCode>>;
        /** Emitted when a new skybox image has loaded. */
        "graphty-skybox-loaded": CustomEvent<GraphtySkyboxLoadedDetail>;
        /** Emitted when a skybox image could not be loaded (`E_IMAGE_LOAD`, with its `url`). */
        "graphty-skybox-failed": CustomEvent<CodedFact<"E_IMAGE_LOAD">>;
    }

    // Every one bubbles and is composed, so a listener on the document is typed the same way: the
    // document's map takes every graphty- entry of the element's map above.
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- merging into the global map needs an interface; its members are the supertype's
    interface DocumentEventMap extends GraphtyElementEventMap {}
}

/**
 * The DOM events `<graphty-element>` dispatches about itself, by name. Each one bubbles, crosses
 * shadow roots, and carries plain values as its `detail`.
 */
export type GraphtyElementEventMap = {
    [K in keyof HTMLElementEventMap as K extends `graphty-${string}` ? K : never]: HTMLElementEventMap[K];
};
