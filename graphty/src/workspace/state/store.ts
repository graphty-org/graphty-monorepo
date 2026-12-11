/**
 * The workspace's chrome state: what is open, where, and how big.
 *
 * Nothing about the graph lives here. The graph, its runs, styles, selection and history are
 * graphty-element's, read through its session; this store holds only the reader's chrome (which
 * place, which dialog, panel sizes, the notice). One store per mounted workspace, so stories and
 * tests each get their own.
 */

import type { DataTableSort } from "@graphty/compact-mantine";
import type { AutosaveEntry, Graphty as GraphtyElement, Lighting } from "@graphty/graphty-element";
import type { AiPointing } from "@graphty/graphty-element/ai";
import type { AiResultCode, AiResultParams, GeneratorParams } from "@graphty/graphty-element/catalog";
import { GraphtyLogger } from "@graphty/graphty-element/logging";
import type { Channel } from "@graphty/graphty-element/schema";
import type {
    DataSourceInput,
    DocumentSection,
    GraphSession,
    GraphtyErrorCode,
    JoinChoices,
    LoadDraft,
    NodeId,
    NoteTargetInput,
    ScopeInput,
    ScoreTerm,
    SourceKey,
    SourceStorage,
    UnionLeaf,
} from "@graphty/graphty-element/session";
import { type ReactNode, useSyncExternalStore } from "react";

import type { FeedbackDraft } from "../../components/FeedbackModal";
import type { StartSample } from "../../data/sampleManifest";
import type { InspectedKind } from "../commands/registry";
import type { DataPageWork } from "../data-page/useLoadDraft";
import type { ExportDraft } from "../export/choices";
import type { JoinHow } from "../join/commands";
import type { NoteView } from "../notes/NotesPlace";
import type { Verb } from "../selection/model";
import type { ServerFormState } from "../server/commands";
import {
    layoutOf,
    MAP_DEPTH_INDEPENDENT_SIZE,
    readPreference,
    readWorkspaceLayout,
    writeWorkspaceLayout,
} from "../settings/preferences";
import type { Card } from "../style/cards";
import type { KeptCustomModel } from "../style/CustomModelDialog";
import type { KeptGroupList } from "../style/Groups";
import type { DataBinding, DataChoice, KeptBulk } from "../style/row";
import type { KeptShaderDrafts } from "../style/ShaderEditorDialog";
import type { KeptArrangement } from "../table/TableDock";

/**
 * How the open project was opened, when opening it again gives the same project: one of the app's
 * samples, a dataset, a generated graph or a network sample. Never a file, a form or a credential.
 */
export type Opener =
    | { readonly kind: "sample"; readonly sample: StartSample }
    | { readonly kind: "dataset"; readonly dataset: string }
    | { readonly kind: "generator"; readonly generator: string; readonly params: GeneratorParams }
    | { readonly kind: "network"; readonly name: string; readonly source: string; readonly example: string };

/** A left-panel place on the rail (tier1-design.md section 2.2). */
type Place = "graph" | "data" | "views" | "assistant" | "notes";

/** What takes the area right of the rail: the panels, or the Data page (section 2.10). */
type Page = "panels" | "data-page";

/** One notice (section 2.4): one message and at most one action. */
export interface Notice {
    /** Its words; the notice shows them unless it has content. */
    readonly message: string;
    /** A failure: it stays until the reader dismisses it, rather than going after 6 s. */
    readonly error?: boolean;
    /** Stays until it is answered or dismissed, rather than going after 6 s; it is no failure. */
    readonly lasting?: boolean;
    /** Describes the selection that just went: a new selection takes it down at once. */
    readonly endsWithSelection?: boolean;
    /** What it shows instead of the words, such as the replace receipt's chips. */
    readonly content?: ReactNode;
    readonly action?: { readonly label: string; readonly run: () => void };
}

/** An inspector tab: Style, Values, or Notes, which shows only for an item with notes. */
export type InspectorTab = "style" | "values" | "notes";

/** What the inspector shows: a kind and, for an element or row, its id. */
interface Inspected {
    readonly kind: string;
    readonly id?: string;
    /** The tab to open on, for a link that opens a row for one tab's contents (a layer's look). */
    readonly tab?: "style" | "values";
}

/** One result pinned to the report: the run, and the reader's note for it. */
export interface ReportPin {
    /** The run's id in graphty-element. */
    readonly run: string;
    /** The reader's words about it, put in the report as written; blank leaves it out. */
    readonly note: string;
}

/**
 * How the join workspace opens (the source-steps experiment): on a new blank card, on one whose first
 * source the reader pressed, on a join already made, or holding the removal of a join or a source (from
 * its Remove), whose effects it shows before Done.
 */
export interface JoinWorkspaceOpen {
    /** The source the first card starts with. */
    readonly source?: SourceKey;
    /** The id space whose nodes the first card starts with (a node's Join in the inspector). */
    readonly into?: string;
    /** The join it opens on, by its place in `data.steps()`. */
    readonly step?: number;
    /** The join the opened draft takes out, by its place in `data.steps()`. */
    readonly without?: number;
    /** The source the opened draft removes. */
    readonly remove?: SourceKey;
}

/** The chrome state. */
export interface WorkspaceState {
    /**
     * The open project, or null for the start screen (section 2.11); `blank` when it opened empty,
     * so a reload brings it back even with nothing written; `opened` when opening it again gives it
     * back, for a reload before graphty-element's autosave wrote it. `id` changes when another
     * project opens, which mounts a fresh element.
     */
    readonly project: {
        /**
         * The name the app shows. graphty-element owns the project's name (`session.project.name`):
         * this follows it on every `project:status` (ProjectDialogs), and is the app's own name for
         * the project (its data's) only while the element holds none. Never write a rename here:
         * rename through `session.project.rename`.
         */
        readonly name: string;
        readonly id: number;
        readonly blank?: true;
        readonly opened?: Opener;
        /** The autosave entry its work was written to, once one was. */
        readonly entry?: string;
    } | null;
    readonly page: Page;
    readonly place: Place;
    /**
     * The open modal, by the id its package gives it ("export", "settings"), or null. Kept across a
     * reload, with the fields it opened with, except a dialog that asks about work in flight (see
     * {@link askingDialog}).
     */
    readonly dialog: string | null;
    /** Whether the project name is being renamed in place. */
    readonly renaming: boolean;
    /**
     * The row whose name is being edited in place: a paint-tree row by its id, or a Data place
     * filter card as `filter:<its condition or draft id>`; null when none is.
     */
    readonly renamingRow: string | null;
    readonly inspected: Inspected | null;
    /**
     * The style tree row the reader last opened, kept while a node or edge is inspected: the layer
     * a selection's Style tab edits. Null until one is opened (the row that paints every element
     * stands in).
     */
    readonly styleRow: string | null;
    /** The tab last chosen per inspected kind. */
    readonly tabs: Readonly<Record<string, InspectorTab>>;
    /**
     * The inspector tab the reader last picked and the item it was picked on (its identity), which
     * wins over the tab that item opens on until a link opens a row on a tab of its own; null: none.
     */
    readonly inspectorPick: { readonly identity: string; readonly tab: InspectorTab } | null;
    /**
     * A run's settings as the reader changed them in the inspector and has not yet run again, by
     * the run's id in graphty-element; null: none.
     */
    readonly runDraft: { readonly run: string; readonly values: Readonly<Record<string, unknown>> } | null;
    /**
     * The Style tab's Node or Edge tab, one for the whole panel: kept while the next row styles
     * that kind, else the kind the row styles (combined Style panel, 2026-10-16).
     */
    readonly styleSide: "node" | "edge";
    /**
     * Style panel v2: the things a section's "+" added that the row does not set yet, waiting for their first
     * value, by row, kind and section (`<row ids>:<kind>:<section>`).
     */
    readonly styleWaiting: Readonly<Partial<Record<string, readonly string[]>>>;
    /** Style panel v2: the words in the Style tab's find box. */
    readonly styleQuery: string;
    readonly leftWidth: number;
    /** The Assistant panel's width once the reader resized it; null for its default. */
    readonly assistantWidth: number | null;
    /** Where closing the Assistant returns to; null while it is shut, or after a reload. */
    readonly assistantFrom: {
        readonly page: Page;
        readonly place: Place;
        readonly focus: HTMLElement | null;
    } | null;
    /** How many times something sent the reader to the Assistant's composer: each one focuses it. */
    readonly composerCalls: number;
    /** What the reader is typing to the Assistant, kept while its panel is away. */
    readonly assistantDraft: string;
    /** How many times the element's assistant was set up: the panel listens to the newest. */
    readonly assistantLinks: number;
    /** How many approvals and questions wait on the reader: the rail's dot. */
    readonly assistantWaiting: number;
    /** A press of Talk from outside the panel, held until the panel's Talk takes it. */
    readonly assistantTalkPress: boolean;
    /** What the reader pointed at, while a spoken message waits in the composer; else null. */
    readonly assistantSpoken: { readonly pointing?: AiPointing } | null;
    /**
     * The reader picked Selection in the composer's options: messages are about the selection until
     * they pick Whole graph again or the selection empties. Off, every message is about the whole graph.
     */
    readonly assistantScopeSelection: boolean;
    /** The open question refused the composer's text: it stays open with one line. */
    readonly assistantRefused: boolean;
    /** How the last message ended, when the conversation cannot say: nothing reached it. */
    readonly assistantEnded: {
        /** An `AiResultCode`, or the element's `GraphtyError` code when setting up threw one. */
        readonly code: AiResultCode | GraphtyErrorCode;
        readonly params: AiResultParams;
        /**
         * It failed while the panel was open: the newest turn's row is the alert until the reader
         * leaves the panel, so a reopened log never says an old failure again.
         */
        readonly news?: boolean;
    } | null;
    readonly rightWidth: number;
    readonly dockHeight: number;
    readonly dockOpen: boolean;
    /**
     * Whether both side panels (the left panel and the inspector) are hidden. Only Hide panels hides
     * them, at every window width; Show panels or going to any place brings them back (panelsRule).
     * Nothing else, the timeline's dock included, opens or closes them.
     */
    readonly panelsHidden: boolean;
    /** How fast the timeline plays: 1, 2 or 4 steps a second. The reader's choice, not saved with the project. */
    readonly timeSpeed: 1 | 2 | 4;
    /**
     * The table dock's tab: "nodes", "edges" or a group run's "g:<run id>". Kept while the dock
     * is closed, and set by whatever opens the dock on a table (the Data place's source rows).
     */
    readonly dockTab: string;
    /**
     * The reader's arrangement of the table dock, kept while it is closed: each table's sort,
     * column order and hidden keys and results, the members chip, Shown / All, and the issue its
     * rows are narrowed to.
     */
    readonly dockArrangement: KeptArrangement;
    /**
     * A table column to bring into view once the dock shows it (`a:<attribute>`), set by Show in
     * table and cleared by the dock; null when none is asked for.
     */
    readonly dockColumn: string | null;
    /**
     * An issue whose rows the table narrows to once the dock shows its table, set by an issue
     * list's Show rows outside the table and cleared by the dock; null when none is asked for.
     */
    readonly dockIssue: string | null;
    /**
     * The rows a table tab narrows to once the dock shows it, set by the Assistant's Show in table
     * and cleared by the dock: its Nodes or Edges tab, and the rows; null when none is asked for.
     */
    readonly dockRows: { readonly kind: "node" | "edge"; readonly scope: ScopeInput } | null;
    /**
     * The selection open in an editor (a style layer's Which nodes / Which edges, or a filter
     * card), as graphty-element holds it, and the group a filter's count chip narrowed the matches
     * strip to; null while none is open. The canvas key's preview reads it; the data table never does.
     */
    readonly editingSelection: {
        /** The editor that holds the slot: only it replaces or clears it. */
        readonly owner: string;
        readonly rule: UnionLeaf;
        readonly branch: string | null;
        /** What the canvas key's preview is titled by: "Which nodes", or a filter card's name. */
        readonly title: string;
    } | null;
    /**
     * The selection editor whose workspace is open over the canvas column
     * (design/ui/selection-groups/spec.md, section 3.0): one at a time, so opening another
     * switches it. Null while it is closed. Kept across a reload: the editor that mounts under the
     * same key reopens it, and a filter card's unwritten edits come back from graphty-element's
     * autosave (its open filter drafts).
     */
    readonly selectionWorkspace: {
        /**
         * The editor that opened it, by its workspace key (`selector:<layer id>:<side>`,
         * `filter:<condition id>:<side>`): only it draws the workspace, and only it clears it.
         */
        readonly owner: string;
        /** Its host: a style layer's selector covers the left panel, a filter card the inspector. */
        readonly host: "selector" | "filter";
        /** The row whose pane it shows (a step's id, or the title), or null. */
        readonly selected?: string | null;
        /** The name being edited in place: a group's id, or `title` for the selection's own; or null. */
        readonly renaming?: string | null;
        /** The cards folded to their header line, by group id. */
        readonly folded?: readonly string[];
        /**
         * The step being added: its group, its verb, whether its value picker is open, the row
         * selected before it and the letters typed to open the picker; or null.
         */
        readonly adding?: {
            readonly branch: string;
            readonly op: Verb;
            readonly open: boolean;
            readonly back?: string | null;
            readonly seed?: string;
        } | null;
    } | null;
    /**
     * Whether each selection workspace host (a style layer's selector, a filter card) draws its
     * preview in group colors and shows its matches strip; null: both on for both.
     */
    readonly selectionShown: {
        readonly colors: Readonly<Record<"selector" | "filter", boolean>>;
        readonly strip: Readonly<Record<"selector" | "filter", boolean>>;
    } | null;
    /**
     * A new filter card to open once the Filters section shows it: on a field
     * (`<node|edge>:<path>`, an attribute's Filter to...), or "+" for its add list (the Filters
     * command); cleared by the section. Null when none is asked for.
     */
    readonly filterDraft: string | null;
    /**
     * A Fields entry to bring into view and focus once Data > Fields shows it
     * (`<nodes|edges>:<entry>`, the Overview's Set in Data); cleared by Fields. Null when none is
     * asked for.
     */
    readonly fieldsEntry: string | null;
    /**
     * Whether the open table dock fills the canvas area, with the configuration beside it (data
     * prototype spec section 3.5). A file with problems opens it so.
     */
    readonly dockMaximized: boolean;
    /**
     * A table read to join onto the graph, waiting for the join screen (spec section 3.6): a second
     * file dropped, picked, pasted or chosen in Samples while the graph holds data. The join screen
     * loads or disposes the draft and sets this back to null.
     */
    readonly joining: {
        readonly name: string;
        readonly draft: LoadDraft;
        /** What the draft was read from, for Replace data and Open as a separate graph. */
        readonly source?: DataSourceInput;
        /** One of the app's own samples, for a table added as rows. */
        readonly origin?: "sample";
        /** The load's `callerKey`, echoed on `source:loaded` whichever way the join screen loads it. */
        readonly callerKey?: string;
        /** The load holding the same columns as this file: the screen opens on Replace of it. */
        readonly matches?: SourceKey;
    } | null;
    /** A joined table whose join the join screen is editing (its row's Edit join), or null. */
    readonly editingJoin: SourceKey | null;
    /**
     * What the reader chose on the join screen so far, for the table it names (a joined table's
     * key, or the file's name): the match, how it joins and the load Replace data replaces. Null
     * once the join is done or canceled.
     */
    readonly joinDraft: {
        readonly subject: string;
        readonly choices: JoinChoices;
        readonly how: JoinHow;
        readonly target: SourceKey | null;
    } | null;
    /**
     * The edge ends picked for a load whose rows are still nodes (Fields' Rows are, or a header's
     * Role): the load is read again as edges once both are picked.
     */
    readonly ends: { readonly load: SourceKey; readonly source: string | null; readonly target: string | null } | null;
    /** The join workspace is open over the canvas, and how it opened (the source-steps experiment, issue #9796). */
    readonly joinWorkspace: false | JoinWorkspaceOpen;
    /**
     * Edges picked in a staged source's Rows are before both ends are (the source-steps
     * experiment): held here until both are, then written to the element. While it is set, that
     * source cannot be added, since the element still holds its old rows.
     */
    readonly stagedEnds: {
        readonly source: SourceKey;
        readonly rows: "edges" | "both";
        readonly from: string | null;
        readonly to: string | null;
    } | null;
    /**
     * A data write the element refused while a source card's draft is open (`E_DRAFT_OPEN`, the
     * source-steps experiment): the question Commit / Discard / Cancel, and the write to try again
     * after Commit or Discard.
     */
    readonly draftOpen: { readonly retry: () => Promise<unknown> } | null;
    /** The Sources row the reader picked, kept while they visit another place; null: the newest load. */
    readonly pickedSource: SourceKey | null;
    /** The Data place's tab: what was loaded or what was calculated; kept per project, Loaded first. */
    readonly dataTab: "loaded" | "calculated";
    /**
     * Whether the timeline dock is shown under the canvas while a time field is set;
     * `timeline.toggle` (T) flips it. Shut until the reader asks: the canvas keeps its size.
     */
    readonly timelineOpen: boolean;
    /** Whether the phone's Time window sheet is up over its dock. */
    readonly timeSheetOpen: boolean;
    /** The one legend switch (round 7): the canvas card and Export read it. */
    readonly legendShown: boolean;
    /**
     * Whether the graph has anything a key lists: the canvas reads it from the element's legend.
     * The Legend toggle reads pressed while the switch is on and there is a key to draw, or the
     * reader asked for it (`legendAsked`).
     */
    readonly keyHasEntries: boolean;
    /**
     * Whether the reader pressed Legend to turn it on: then the key shows, and the toggle reads
     * pressed, even with nothing keyed, and says nothing is styled yet.
     */
    readonly legendAsked: boolean;
    /**
     * Whether every label is drawn, overlapping or not (on by default, owner 2026-11-11); off
     * (Graph settings' "Hide overlapping labels"), a label that would overlap another is hidden.
     * The reader's preference, not the project's; the element's tag carries it.
     */
    readonly allLabelsShown: boolean;
    /**
     * A kind of text the Style tab is asked to add or show, by its words channel ("node.label"),
     * set by "Add label line" with no attribute open and cleared by the Text section that takes it.
     */
    readonly textNext: Channel | null;
    /**
     * Which Shaders "+" should take focus next, set by a notice's Show in Style (node, edge) or by
     * the graph's Background section, and cleared by the section that takes it.
     */
    readonly shaderNext: "node" | "edge" | "background" | null;
    /**
     * Graph settings, Labels: move a label off the nodes and edges it would cover, and with the
     * overlap rule on, hide one with no place clear of labels and nodes. Off by default (owner,
     * 2026-11-19): a label is drawn where its style puts it, even over nodes or other labels.
     */
    readonly labelsAvoid: boolean;
    /**
     * Graph settings, Canvas, Marks: keep a node's chart, picture and pie the same way up on screen as
     * the 3D camera orbits (graphty-element's `layoutBehavior.node.upright`). On by default.
     */
    readonly keepUpright: boolean;
    /**
     * Graph settings, Labels: how node labels draw their words (graphty-element's `labels.labelText`):
     * "canvas", each label on its own canvas, or "glyphs", plain labels from one shared atlas. Null is
     * unset: the element's own default.
     */
    readonly labelText: "canvas" | "glyphs" | null;
    /**
     * Graph settings, Labels: the side, in CSS pixels, of the screen cells label sampling keeps one node
     * label in (graphty-element's `labels.sampleCell`). Null is unset: every label is built.
     */
    readonly labelSampleCell: number | null;
    /**
     * The layout form's "Shown nodes only": a layout runs over only what the filter shows, and runs
     * again when the filter changes (graphty-element's `layout.visibleOnly`). On by default, so a
     * filtered graph fills the space; off, the shown nodes keep the places the whole graph gave them.
     */
    readonly layoutShownOnly: boolean;
    /**
     * Graph settings, Same size at any depth: null follows whether a node size is bound to data;
     * true or false is the reader's own choice.
     */
    readonly sameSizeAtAnyDepth: boolean | null;
    /**
     * Settings, General: while the map layout is drawn, every node keeps one size on screen. On by
     * default; kept in this browser.
     */
    readonly mapDepthIndependentSize: boolean;
    /** Graph settings, Lighting: how the 3D nodes are lit. A view preference, never saved. */
    readonly lighting: Lighting;
    /** Camera > Auto-rotate: whether the 3D view turns on its own. A view preference, never saved. */
    readonly autoRotate: boolean;
    /**
     * Views > Cameras > Focus selected: the camera glides to the selection and keeps it centered while it
     * moves (graphty-element's `camera.pivotOnSelection`). On by default; a view preference, never saved.
     */
    readonly followSelection: boolean;
    /**
     * Where the Export dialog opens (section T13): on Image (a camera's Export image...) or Video (a
     * tour's Export video...), or on Data with the nodes or the edges table. Export... (Ctrl+E) and
     * the table dock's Export... set the table that is showing whenever the dock is open (tier 4, R14).
     */
    readonly exportOn: "image" | "video" | "nodes" | "edges";
    /**
     * The saved camera last gone to (a Camera menu row, a Go button or a camera key), by name: the
     * Views place marks its card. Null until one has been applied.
     */
    readonly lastView: string | null;
    /** The tour playing now, from graphty-element's `tour-progress`; null once `tour-ended` fires. */
    readonly tourProgress: { readonly tour: string | null; readonly stop: number; readonly stops: number } | null;
    /** Whether the Views place's Cameras section is open. Open by default. */
    readonly viewsCamerasOpen: boolean;
    /** Whether the Views place's Video tours section is open. Open by default. */
    readonly viewsToursOpen: boolean;
    /** A door asked the Views place to put focus on one of its sections; the place clears it. */
    readonly viewsFocus: "cameras" | "tours" | null;
    /** A camera just saved by Save camera, which the Views place unfolds and opens to rename; it clears it. */
    readonly viewsRename: string | null;
    /** The saved tour the Export dialog's Video opens on (a tour's Record...), else null. */
    readonly exportTour: string | null;
    /** The saved camera the Export dialog's Image opens on (a camera's Export image...), else null. */
    readonly exportView: string | null;
    /** The algorithm Analyze opens on (a Quick actions row picked it, by key), else null. */
    readonly analyzeOn: string | null;
    /** The settings Analyze opens that algorithm with (a result's Run again with changes...), else null. */
    readonly analyzeValues: Readonly<Record<string, unknown>> | null;
    /**
     * What the Path popover holds so far: each end's text and the node picked for it, and its
     * other settings. Null until the reader changes one, and again once the popover closes.
     */
    readonly pathDraft: {
        readonly source: { readonly text: string; readonly node: NodeId | null };
        readonly target: { readonly text: string; readonly node: NodeId | null };
        readonly values: Readonly<Record<string, unknown>>;
    } | null;
    /**
     * What the reader chose in Save as so far: the name typed, the sections, the file's form and
     * each source's copy or reference. Null until one is changed, and again once it closes.
     */
    readonly saveAsDraft: {
        readonly name: string;
        readonly chosen: readonly DocumentSection[];
        readonly form: "full" | "section";
        readonly storage: Readonly<Record<string, SourceStorage>>;
    } | null;
    /**
     * What the Export dialog holds: the output shown, each output's choices (the Report's title
     * and words among them) and the files exported. Null until the reader changes one.
     */
    readonly exportDraft: ExportDraft | null;
    /** The shader editor's unsent drafts, one per target, kept when it closes without adding; null: none yet. */
    readonly shaderDrafts: KeptShaderDrafts | null;
    /** The terms the Custom score dialog opens with (a result's Combine into a score...), else null. */
    readonly scoreOn: {
        readonly kind: "node" | "edge";
        readonly terms: readonly ScoreTerm[];
        /** The name the reader typed; absent: the first free one. */
        readonly name?: string;
    } | null;
    /** The Notes place's Status, Tag, Author and Sort; null: every note, newest first. */
    readonly notesView: NoteView | null;
    /** What the reader typed in Report a problem (its attachments cannot come back); null: nothing yet. */
    readonly feedbackDraft: FeedbackDraft | null;
    /**
     * The name being edited in place and what names its row (`source:<key>`, `chat:<id>`); null: no
     * rename open.
     */
    readonly renameDraft: { readonly on: string; readonly text: string } | null;
    /** Whether the Assistant shows its chat list in place of the log. */
    readonly assistantListing: boolean;
    /** What the reader typed in the Graph place's find box; "": nothing. */
    readonly findText: string;
    /**
     * The open condition cards of a Which nodes or Which edges row, by its side and layer rows
     * (`node:<row ids>`): true when they show the cards rather than the selection editor.
     */
    readonly conditionCardsOpen: Readonly<Record<string, boolean>>;
    /**
     * The open condition cards of a Which nodes or Which edges row, in the reader's order, by its
     * side and layer rows: a card with no value yet is in no layer's selector, so only this keeps it.
     */
    readonly conditionCards: Readonly<Record<string, readonly Card[]>>;
    /**
     * Text typed in an open condition card and not yet committed (its number or date boxes, its
     * value search), by the card's place and key and what holds the text.
     */
    readonly conditionDrafts: Readonly<Record<string, Readonly<Partial<Record<string, string>>>>>;
    /**
     * A selection step's card as typed before it is committed, and its links condition with no
     * count yet, by the step's place.
     */
    readonly stepDrafts: Readonly<Record<string, Card>>;
    /** Links where... picked in a step's Advanced before its condition is written, by the step's place. */
    readonly linksWhere: Readonly<Record<string, boolean>>;
    /**
     * What the reader made on the open Data page: the door it was opened from, the file settings,
     * column roles, table and rows shown, under one key while the page is open. The file itself
     * comes back from graphty-element's autosave (`data.prepared()`).
     */
    readonly dataPageWork: Readonly<Record<string, DataPageWork>>;
    /**
     * A style row's Text section as the reader left it, by side and layer rows (`node:<row ids>`),
     * and by entry (`node:<row ids>:<kind>`): the kind whose fixed words are being typed, the words
     * so far, and whether its settings are open. Also the words typed and not yet written in a
     * property row's text field (`node:<row ids>:<channel>`, words only) and in a pop-out's text
     * field (`field:<channel>:<field name>`). And the table column being renamed (`dock:rename`,
     * its id as `typing`) with the name typed so far (`dock:rename:words`). And the timeline's Time
     * window pop-over, open (`time:window`, as `settings`), with the From and To typed in it
     * (`time:window:from`, `time:window:to`), each for the range it opened on (as `typing`). And
     * the saved report picked in the Export dialog's Report (`export:report:saved`, its name as
     * `typing`). And the Views place's unfolded camera and tour (`views:cameras:open`,
     * `views:tours:open`, its name as `typing`), and a tour's folded stops
     * (`views:tours:<tour>:folded`, their places in the tour as `words`, space separated). And the
     * Map layout form's custom map picked before its address is written (`layout:map`, Tiles or
     * Image as `typing`), with a credit typed before that address (as `words`). And in the Style
     * tab, by side and layer rows: a label card's row words typed and not yet written
     * (`node:<row ids>:label:card:<place>`, as `words`), Find a setting's words (`node:<row ids>:find`,
     * as `words`), and a part's settings page, open (`node:<row ids>:page:<part>[:<item>]`, as
     * `settings`), with the page an item shows (`...:shown:<item>`, its name as `typing`). And a
     * label setting's words typed and not yet written (`node:<row ids>:<kind>:field:<key>`, as
     * `words`), the Shaders gallery, open (`node:<row ids>:shaders:gallery`, as `settings`), with
     * its search (`...:gallery:search`, as `words`, the origin picked as `typing`), and in the
     * shader editor a parameter's name typed and not yet written
     * (`shader-editor:param:<place>:name`, as `words`).
     */
    readonly textDrafts: Readonly<
        Record<string, { readonly typing?: string; readonly words?: string; readonly settings?: true }>
    >;
    /**
     * A bound property's binding pop-out as the reader left it: open, by side, layer rows and
     * channel (`node:<row ids>:<channel>`), with, for several layers, the binding it holds until it
     * closes; and a Range with one end typed and the other not yet, by the layers it writes to and
     * channel (`range:<layer ids>:<channel>`).
     */
    readonly bindingDrafts: Readonly<
        Record<
            string,
            {
                readonly open?: true;
                readonly draft?: DataBinding;
                readonly low?: number;
                readonly high?: number;
            }
        >
    >;
    /**
     * A property's binding pop-out for several layers, open, by side, layer rows and channel
     * (`node:<row ids>:<channel>`): the binding it holds, each layer's value when it opened, and
     * whether the reader changed anything in it.
     */
    readonly bulkBindings: Readonly<Record<string, KeptBulk>>;
    /**
     * The field last picked for a property of several layers, by side and layer rows
     * (`node:<row ids>`): another property of the same layers opens on it.
     */
    readonly bulkFields: Readonly<Record<string, DataChoice>>;
    /**
     * A binding pop-out's group list as the reader left it, by the layers it lists for and channel
     * (`groups:<layer ids>:<channel>`): the groups whose detail is open, the whole list shown, its
     * search, sort and picked rows, and a name being typed; and a group detail's Name being typed
     * (`name:<layer id>:<path>:<groups>`).
     */
    readonly groupLists: Readonly<Record<string, KeptGroupList>>;
    /**
     * The selection workspace's matches strip as the reader left it (`strip`): the search typed and
     * the column it is sorted by.
     */
    readonly matchesWork: Readonly<Record<string, { readonly words?: string; readonly sort?: DataTableSort }>>;
    /**
     * The choices the reader has picked on a question the Assistant waits on, not yet answered, by
     * the question's request id.
     */
    readonly questionPicks: Readonly<Record<string, { readonly picked?: readonly string[] }>>;
    /**
     * The toolbar's Layout popover as the reader left it (`popover`): the layout row whose form is
     * open beside the list (null: the list alone).
     */
    readonly layoutWork: Readonly<Record<string, { readonly picked: string | null }>>;
    /**
     * The toolbar's Analyze popover as the reader left it (`popover`): the filter typed, the
     * algorithm whose row is chosen (by key; null: none) with the settings changed for it, and
     * whether the Shortest path pop-over is open beside the list.
     */
    readonly analyzeWork: Readonly<
        Record<
            string,
            {
                readonly filter: string;
                readonly chosen: string | null;
                readonly values: Readonly<Record<string, unknown>>;
                readonly path: boolean;
            }
        >
    >;
    /**
     * What the reader edited in each layout form and has not applied, by layout row
     * (`<layout id>/<engine>`), with the values the form opened on: a form closed without Apply
     * opens again on the edits while it would still open on the same values.
     */
    readonly layoutDrafts: Readonly<
        Record<
            string,
            { readonly basis: Readonly<Record<string, unknown>>; readonly values: Readonly<Record<string, unknown>> }
        >
    >;
    /**
     * What the reader set in the Load custom model dialog: the address loaded, the layer's own
     * settings and each model's Name and settings (the loaded files cannot come back); null: nothing.
     */
    readonly customModelDraft: KeptCustomModel | null;
    /** The style row whose Shape line opened the Load custom model dialog (its layer ids), else null. */
    readonly customModelOn: string | null;
    /**
     * The shader list the shader editor was opened from (`background`, or a style row's side and
     * layer ids), and the shader a Duplicate and edit copies; null while it is closed. Its text is
     * in `shaderDrafts`.
     */
    readonly shaderEditorOn: { readonly list: string; readonly duplicateOf?: string } | null;
    /** The source a Sources row's Export... opened Data on (its key), else null. */
    readonly exportSource: string | null;
    /** The source the server form opens on (a catalog id, Open network data's card), else null. */
    readonly serverKind: string | null;
    /** The network source the server form edits (its key); null when the form adds a new one. */
    readonly serverEdit: SourceKey | null;
    /**
     * The network data form as the reader left it, by the source it opened on (`form:<serverEdit or
     * serverKind>`), less the password and API key, which are never kept; and the node Expand rows'
     * settings (`expand`).
     */
    readonly serverWork: Readonly<
        Record<
            string,
            {
                readonly form?: Omit<ServerFormState, "secret" | "apiKey">;
                readonly expandWith?: ServerFormState["expandWith"];
            }
        >
    >;
    /** Single-key shortcuts on (WCAG 2.1.4); Settings > Accessibility writes it. */
    readonly singleKeyShortcuts: boolean;
    readonly notice: Notice | null;
    /**
     * The note being written in the Notes place: what it is about, fixed when its door opened
     * it, and the text and tags so far, kept until it is saved or cleared. Null when no editor is open.
     */
    readonly noteDraft: {
        readonly targets: readonly NoteTargetInput[];
        readonly text: string;
        readonly tags?: readonly string[];
    } | null;
    /** The reader closed the "no author name" warning over the note editor, for this page view. */
    readonly authorWarningClosed: boolean;
    /**
     * The one polite status line for the core path: a load finished with its size, a run
     * started, a run finished. Each replaces the last.
     */
    readonly announcement: string;
    /**
     * How many times the status line has been written, counting a write of the same words again,
     * so the line can be spoken again when a repeat is a new event.
     */
    readonly announced: number;
    /**
     * What to load once the element of a project that was just opened has come up (a sample or
     * a file from the start screen), with the name it is known by; run once, then cleared.
     */
    readonly opening: Opening | null;
    /**
     * The latest open's whole run -- a new project's (a sample, a dataset, a file, kept work), to
     * its load read and focus handed on, or a first graph's into an empty project, to its load
     * read: resolves then, or rejects with the load's error. Kept work reopened in this tab asks
     * for focus on the graph's heading, which moves once the heading is drawn, so focus there may
     * move after this settles. A data file opened from the start screen settles once the Data page
     * shows. An open replaced by a newer one, or whose project closes before its element comes up,
     * never settles. The node count arrives before the
     * rest of an open, so whatever waits for an open to finish (a test after a click) awaits this
     * instead. Null before the first open.
     */
    readonly opened: Promise<void> | null;
    /**
     * Whether graphty-element keeps the reader's work in the browser (its autosave). The
     * application turns it on; stories and tests leave it off, so one never reopens another's work.
     */
    readonly autosave: boolean;
    /** Work kept from an earlier visit that the start screen offers to restore, or null. */
    readonly recovered: AutosaveEntry | null;
    /**
     * The results the reader pinned to the report, in the order pinned: the report's Pinned items.
     * Which results go in a report is the reader's choice, not the graph's, so it lives here; a
     * project that opens starts with none.
     */
    readonly reportPins: readonly ReportPin[];
}

/**
 * What a reload of this tab does with each field of {@link WorkspaceState}: "kept" puts it back as
 * the reader left it, and stashes it with the project's autosaved work so restoring that work in
 * another tab or on a later visit puts it back too ("kept: element-id" when what it holds is a
 * graphty-element id, which must still name something after a restore); "this tab: <why>" puts it back after a reload
 * of this tab only; "fresh: <kind>: <why>" starts it from its default, and is allowed only for
 * the kinds of state in fresh-kinds.json (requests, work in flight, notices, readings, derived
 * state, pointer state, secrets); "gap #<issue>: <why>" is state the reader made that should come back but
 * does not yet, tracked by that issue (onReload.test.ts lets the number of gaps only go down).
 * Every field is listed once, so a new field does not compile until someone decides. The graph
 * itself, and a filter draft open in it, are graphty-element's and come back through its autosave.
 */
export const ON_RELOAD = {
    project:
        "fresh: derived: reopened from graphty-element's autosave; its name, entry and opener are saved beside the kept fields",
    page: "kept",
    place: "kept",
    dialog: "kept",
    renaming: "kept",
    renamingRow: "kept: element-id",
    inspected: "kept: element-id",
    styleRow: "kept: element-id",
    tabs: "kept",
    inspectorPick: "kept",
    runDraft: "kept",
    styleSide: "kept",
    styleWaiting: "kept",
    styleQuery: "kept",
    leftWidth: "this tab: changes on every drag step, too often to write to autosaved work",
    assistantWidth: "this tab: changes on every drag step, too often to write to autosaved work",
    assistantFrom: "fresh: pointer: holds an element to focus, which the reload replaced",
    composerCalls: "fresh: request: a count of requests, not a place",
    assistantDraft:
        "this tab: typed text changes on every key, and autosaved work is stored unencrypted beyond the tab",
    assistantLinks: "fresh: derived: counts this page's assistant set-ups",
    assistantWaiting: "fresh: read: read from the element's assistant",
    assistantTalkPress: "fresh: in flight: a press in flight",
    assistantSpoken: "fresh: in flight: a spoken message in flight",
    assistantScopeSelection: "fresh: derived: about the selection, which a reload does not keep",
    assistantRefused: "fresh: notice: about the question that was open",
    assistantEnded: "fresh: notice: a notice about the last message",
    rightWidth: "this tab: changes on every drag step, too often to write to autosaved work",
    dockHeight: "this tab: changes on every drag step, too often to write to autosaved work",
    dockOpen: "kept",
    panelsHidden: "kept",
    timeSpeed: "kept",
    dockTab: "kept",
    dockArrangement: "kept",
    dockColumn: "fresh: request: a one-time request the dock clears",
    dockIssue: "fresh: request: a one-time request the dock clears",
    dockRows: "fresh: request: a one-time request the dock clears",
    editingSelection: "fresh: derived: the selection editor that reopens writes it again",
    selectionWorkspace: "kept: element-id",
    selectionShown: "kept",
    filterDraft: "fresh: request: a one-time request the Filters section clears",
    fieldsEntry: "fresh: request: a one-time request Fields clears",
    dockMaximized: "kept",
    joining: "fresh: read: read again from graphty-element's prepared load (data.prepared()), which its autosave keeps",
    editingJoin: "kept",
    joinDraft: "kept",
    ends: "kept",
    joinWorkspace: "kept",
    stagedEnds: "kept",
    draftOpen: "fresh: in flight: asks about a write this page made, which a reload ends",
    pickedSource: "kept",
    dataTab: "kept",
    timelineOpen: "kept",
    timeSheetOpen: "kept",
    legendShown: "kept",
    keyHasEntries: "fresh: read: read from the element's legend",
    legendAsked: "kept",
    allLabelsShown: "kept",
    textNext: "fresh: request: a one-time request the Style tab clears",
    shaderNext: "fresh: request: a one-time request the Style tab clears",
    labelsAvoid: "kept",
    keepUpright: "kept",
    labelText: "kept",
    labelSampleCell: "kept",
    layoutShownOnly: "kept",
    sameSizeAtAnyDepth: "kept",
    lighting: "kept",
    autoRotate: "kept",
    followSelection: "kept",
    exportOn: "kept",
    lastView: "kept",
    tourProgress: "fresh: read: read from graphty-element's tour-progress, whose keepCamera plays the tour on",
    viewsCamerasOpen: "kept",
    viewsToursOpen: "kept",
    viewsFocus: "fresh: request: a one-time request the Views place clears",
    viewsRename: "fresh: request: a one-time request the Views place clears",
    exportTour: "kept",
    exportView: "kept",
    exportSource: "kept",
    serverKind: "kept",
    analyzeOn: "kept",
    analyzeValues: "kept",
    pathDraft: "kept",
    saveAsDraft: "kept",
    exportDraft: "kept",
    shaderDrafts: "kept",
    scoreOn: "kept",
    notesView: "kept",
    feedbackDraft: "kept",
    renameDraft: "kept",
    assistantListing: "kept",
    findText: "kept",
    conditionCardsOpen: "kept",
    conditionCards: "kept",
    conditionDrafts: "kept",
    stepDrafts: "kept",
    linksWhere: "kept",
    dataPageWork: "kept",
    textDrafts: "kept",
    bindingDrafts: "kept",
    bulkBindings: "kept",
    bulkFields: "kept",
    groupLists: "kept",
    matchesWork: "kept",
    questionPicks: "kept",
    layoutWork: "kept",
    analyzeWork: "kept",
    layoutDrafts: "kept",
    customModelDraft: "kept",
    customModelOn: "kept",
    shaderEditorOn: "kept",
    serverEdit: "kept",
    serverWork: "kept",
    singleKeyShortcuts: "fresh: read: read from this browser's settings at start",
    mapDepthIndependentSize: "fresh: read: read from this browser's settings at start",
    notice: "fresh: notice: a notice",
    noteDraft: "kept",
    authorWarningClosed: "fresh: notice: closed for this page view only",
    announcement: "fresh: notice: a status line already spoken",
    announced: "fresh: notice: a count of status lines",
    opening: "fresh: in flight: an open in flight",
    opened: "fresh: in flight: an open in flight",
    autosave: "fresh: read: set by the application at start",
    recovered: "fresh: read: looked up again at start",
    reportPins: "kept",
} as const satisfies Record<
    keyof WorkspaceState,
    "kept" | "kept: element-id" | `this tab: ${string}` | `fresh: ${string}: ${string}` | `gap #${number}: ${string}`
>;

/**
 * The kept fields that name something graphty-element holds by id (a style row, a layer's
 * selection editor): after a restore each must still name something, or the reader's pick is
 * silently gone (restoreCheck.ts checks each one, issue #9973).
 */
export type ElementIdKey = {
    [K in keyof typeof ON_RELOAD]: (typeof ON_RELOAD)[K] extends "kept: element-id" ? K : never;
}[keyof WorkspaceState];

/** The fields a reload of this tab puts back. */
type KeptKey = {
    [K in keyof typeof ON_RELOAD]: (typeof ON_RELOAD)[K] extends "kept" | "kept: element-id" | `this tab: ${string}`
        ? K
        : never;
}[keyof WorkspaceState];

/** The fields a reload of this tab puts back, in the order the table lists them. */
export const KEPT_FIELDS = (Object.keys(ON_RELOAD) as (keyof WorkspaceState)[]).filter(
    (key): key is KeptKey => ON_RELOAD[key].startsWith("kept") || ON_RELOAD[key].startsWith("this tab:"),
);

/** The fields stashed with the project's autosaved work: the kept ones, not the this-tab ones. */
export const STASHED_FIELDS = KEPT_FIELDS.filter((key) => ON_RELOAD[key].startsWith("kept"));

/** The part of the chrome a reload of this tab puts back. */
export type KeptPlace = Pick<WorkspaceState, KeptKey>;

/**
 * The kept fields of a state, or of what was saved (fields since made fresh are left out).
 * @param from - the state, or a saved snapshot.
 * @param fields - the fields to take: every kept field, or only the stashed ones.
 * @returns the kept fields it holds.
 */
function keptFields(from: object, fields: readonly string[] = KEPT_FIELDS): Partial<KeptPlace> {
    return Object.fromEntries(
        Object.entries(from)
            .filter(([key]) => fields.includes(key))
            .map(([key, value]) => [key, key === "dialog" && ASKING.has(value as string) ? null : value]),
    );
}

/** The dialogs a reload does not reopen: see {@link askingDialog}. */
const ASKING = new Set<string>();

/**
 * Names a dialog that asks about work in flight (the changes an open would discard, a file being
 * opened, a save waiting on an answer), which a reload ends: it is not reopened after one.
 * @param id - the dialog's id.
 * @returns the id.
 */
export function askingDialog<T extends string>(id: T): T {
    ASKING.add(id);
    return id;
}

/** Panel sizes: 240 is the design's panel width (PANEL_GRID.WIDTH). */
export const PANEL_MIN = 240;
export const PANEL_MAX = 480;
export const DOCK_MIN = 120;
export const DOCK_MAX = 480;
/**
 * The table opens with room for ten whole rows: its 65 px of chrome (TableDock), then the header
 * and ten rows, each 32 px and a 1 px rule (rounded up to twelve 32 px rows).
 */
export const DOCK_DEFAULT = 65 + 32 * 12;

const INITIAL: WorkspaceState = {
    project: null,
    page: "panels",
    place: "graph",
    dialog: null,
    renaming: false,
    renamingRow: null,
    inspected: null,
    styleRow: null,
    tabs: {},
    inspectorPick: null,
    runDraft: null,
    styleSide: "node",
    styleWaiting: {},
    styleQuery: "",
    leftWidth: PANEL_MIN,
    assistantWidth: null,
    assistantFrom: null,
    composerCalls: 0,
    assistantDraft: "",
    assistantLinks: 0,
    assistantWaiting: 0,
    assistantTalkPress: false,
    assistantSpoken: null,
    assistantScopeSelection: false,
    assistantRefused: false,
    assistantEnded: null,
    rightWidth: PANEL_MIN,
    dockHeight: DOCK_DEFAULT,
    dockOpen: false,
    panelsHidden: false,
    timeSpeed: 1,
    dockTab: "nodes",
    dockArrangement: {
        views: {
            node: { hidden: [], order: [], sort: null, issue: null },
            edge: { hidden: [], order: [], sort: null, issue: null },
        },
        members: null,
        all: false,
    },
    dockColumn: null,
    dockIssue: null,
    dockRows: null,
    editingSelection: null,
    selectionWorkspace: null,
    selectionShown: null,
    filterDraft: null,
    fieldsEntry: null,
    dockMaximized: false,
    joining: null,
    editingJoin: null,
    joinDraft: null,
    ends: null,
    joinWorkspace: false,
    stagedEnds: null,
    draftOpen: null,
    pickedSource: null,
    dataTab: "loaded",
    timelineOpen: false,
    timeSheetOpen: false,
    legendShown: true,
    keyHasEntries: false,
    legendAsked: false,
    allLabelsShown: true,
    textNext: null,
    shaderNext: null,
    labelsAvoid: false,
    keepUpright: true,
    labelText: null,
    labelSampleCell: null,
    layoutShownOnly: true,
    sameSizeAtAnyDepth: null,
    mapDepthIndependentSize: true,
    lighting: "studio",
    autoRotate: false,
    followSelection: true,
    exportOn: "nodes",
    lastView: null,
    tourProgress: null,
    viewsCamerasOpen: true,
    viewsToursOpen: true,
    viewsFocus: null,
    viewsRename: null,
    exportTour: null,
    exportView: null,
    exportSource: null,
    serverKind: null,
    analyzeOn: null,
    analyzeValues: null,
    pathDraft: null,
    saveAsDraft: null,
    exportDraft: null,
    shaderDrafts: null,
    scoreOn: null,
    notesView: null,
    feedbackDraft: null,
    renameDraft: null,
    assistantListing: false,
    findText: "",
    conditionCardsOpen: {},
    conditionCards: {},
    conditionDrafts: {},
    stepDrafts: {},
    linksWhere: {},
    dataPageWork: {},
    textDrafts: {},
    bindingDrafts: {},
    bulkBindings: {},
    bulkFields: {},
    groupLists: {},
    matchesWork: {},
    questionPicks: {},
    layoutWork: {},
    analyzeWork: {},
    layoutDrafts: {},
    customModelDraft: null,
    customModelOn: null,
    shaderEditorOn: null,
    serverEdit: null,
    serverWork: {},
    singleKeyShortcuts: true,
    notice: null,
    noteDraft: null,
    authorWarningClosed: false,
    announcement: "",
    announced: 0,
    opening: null,
    opened: null,
    autosave: false,
    recovered: null,
    reportPins: [],
};

/** Settles an open's `opened`: with nothing once it is done, else with the failure. */
export type SettleOpen = (failure?: { readonly error: unknown }) => void;

/** What to load once the element of a just-opened project has come up; see `WorkspaceState.opening`. */
export interface Opening {
    readonly name: string;
    readonly load: (session: GraphSession, element: GraphtyElement) => Promise<void>;
    /** Where focus goes once it is loaded, when not to the opened graph's heading. */
    readonly focus?: () => void;
    /** The load brings back kept work, its own style included, so the reader's default style is not added. */
    readonly restores?: true;
    /** Called by the workspace once the load is read and focus handed on, or it failed. */
    readonly settle: SettleOpen;
}

/**
 * A new `opened` promise and what settles it, for an open that is about to start.
 * @returns the promise and its settle.
 */
export function openRun(): { readonly opened: Promise<void>; readonly settle: SettleOpen } {
    let settle: SettleOpen = () => undefined;
    const opened = new Promise<void>((resolve, reject) => {
        settle = (failure) => {
            if (failure === undefined) {
                resolve();
            } else {
                reject(failure.error);
            }
        };
    });
    // A failed open is the reader's notice; one nothing awaits is not an unhandled rejection.
    opened.catch(() => undefined);
    return { opened, settle };
}

/**
 * The fields that start an open the workspace runs: its `opening`, and the `opened` it settles.
 * @param entry - what to load, its name and where focus goes.
 * @returns the fields to set.
 */
export function startOpening(entry: Omit<Opening, "settle">): Pick<WorkspaceState, "opening" | "opened"> {
    const { opened, settle } = openRun();
    return { opening: { ...entry, settle }, opened };
}

/** Where the workspace folds for a phone: frame.css's narrow width. */
export const PHONE_WIDTH = "(max-width: 720px)";

/**
 * What a write does to the side panels besides what it names, for every writer at once (owner,
 * 2026-09-14: "remove the panel locks and remove autohide. the panels are always open unless the
 * user clicks the button to hide them"): going to a place shows them. Nothing else hides or shows
 * them, and showing or hiding them changes nothing else.
 * @param fields - the write.
 * @returns the fields to merge in besides the write's own.
 */
function panelsRule(fields: Partial<WorkspaceState>): Partial<WorkspaceState> {
    return fields.panelsHidden === undefined && "place" in fields ? { panelsHidden: false } : {};
}

/** The store. */
export interface WorkspaceStore {
    /**
     * The state now.
     * @returns the state.
     */
    get: () => WorkspaceState;
    /**
     * Merges a change and tells every subscriber.
     * @param change - the fields to change, or a function of the state returning them.
     */
    set: (change: Partial<WorkspaceState> | ((state: WorkspaceState) => Partial<WorkspaceState>)) => void;
    /**
     * Listens for changes.
     * @param listener - called after each change.
     * @returns a function that stops listening.
     */
    subscribe: (listener: () => void) => () => void;
}

let lastProjectId = 0;

/**
 * An id for a project that is about to open: never one this page has given before, nor the open
 * project's, so state kept per project (where Save writes, its Recent projects entry) never
 * carries over to another project.
 * @param state - the state now.
 * @returns the id.
 */
export function newProjectId(state: WorkspaceState): number {
    lastProjectId = Math.max(lastProjectId, state.project?.id ?? 0) + 1;
    return lastProjectId;
}

/**
 * Makes a store.
 * @param initial - fields to start from (a story's or test's state).
 * @returns the store.
 */
export function createWorkspaceStore(initial: Partial<WorkspaceState> = {}): WorkspaceStore {
    let state: WorkspaceState = {
        ...INITIAL,
        mapDepthIndependentSize: readPreference(MAP_DEPTH_INDEPENDENT_SIZE) === "on",
        // The application (autosave on) opens as the reader arranged it on the last visit;
        // stories and tests start from the design's sizes.
        ...(initial.autosave === true ? readWorkspaceLayout() : {}),
        ...initial,
    };
    const listeners = new Set<() => void>();
    return {
        get: () => state,
        set: (change) => {
            const given = typeof change === "function" ? change(state) : change;
            if (given.notice !== undefined && given.notice !== null) {
                GraphtyLogger.getLogger(["graphty", "workspace"]).info("notice", {
                    message: given.notice.message,
                    error: given.notice.error === true,
                });
            }
            // A notice that is not a failure is spoken once, politely, by the status line (its
            // toast is not an alert); a failure's toast is its own alert. A write that says its
            // own words keeps them.
            const spoken =
                given.notice !== undefined &&
                given.notice !== null &&
                given.notice.error !== true &&
                !("announcement" in given)
                    ? { ...given, announcement: given.notice.message }
                    : given;
            const fields = { ...spoken, ...panelsRule(spoken) };
            // Opening a layer row selects that layer: a selection's Style tab goes on editing it.
            const opened = fields.inspected?.kind === "layer-row" ? fields.inspected.id : undefined;
            // A link that opens a row on a tab of its own (a layer's look opens on Style) wins over the last pick.
            const linked = fields.inspected?.tab !== undefined && !("inspectorPick" in fields);
            // Another project opening starts with nothing pinned, unless the write puts its kept pins back.
            const otherProject =
                fields.project !== undefined && fields.project?.id !== state.project?.id && !("reportPins" in fields);
            // A write that changes nothing tells no one: every panel reading the whole state
            // would draw again for it (#9423).
            if (
                !("announcement" in fields) &&
                Object.entries(fields).every(([key, value]) => Object.is(state[key as keyof WorkspaceState], value))
            ) {
                return;
            }
            state = {
                ...state,
                ...(otherProject ? { reportPins: [] } : {}),
                ...fields,
                ...(opened === undefined ? {} : { styleRow: opened }),
                ...(linked ? { inspectorPick: null } : {}),
                ...("announcement" in fields ? { announced: state.announced + 1 } : {}),
            };
            listeners.forEach((listener) => {
                listener();
            });
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}

/**
 * Reads one value from the store and re-renders when it changes.
 * @param store - the workspace store.
 * @param select - picks the value; return a primitive or a stable object.
 * @returns the value.
 */
export function useStoreValue<T>(store: WorkspaceStore, select: (state: WorkspaceState) => T): T {
    // on reload: fresh: derived: a store value; the field itself comes back as ON_RELOAD says
    return useSyncExternalStore(store.subscribe, () => select(store.get()));
}

/**
 * The tab an inspected kind opens on: its fixed tab, else the reader's last choice, else its
 * default, else its first tab. A remembered Notes counts only when this item has notes; with
 * none there is no Notes tab, and it opens as though Notes had never been chosen.
 * @param kind - the kind, or undefined when it is not registered.
 * @param remembered - the tab memory.
 * @param hasNotes - whether the inspected item has notes, so a Notes tab.
 * @returns the tab, or null for a kind with no tabs.
 */
export function tabFor(
    kind: InspectedKind | undefined,
    remembered: WorkspaceState["tabs"],
    hasNotes = false,
): InspectorTab | null {
    if (kind === undefined || kind.tabs.length === 0) {
        return null;
    }
    const last = remembered[kind.kind];
    const usable = last === "notes" && !hasNotes ? undefined : last;
    return kind.alwaysOpenOn ?? usable ?? kind.defaultTab ?? kind.tabs[0];
}

/** The session storage item the reader's place is kept under, for a reload of this tab. */
const PLACE_ITEM = "app.graphty.workspace.place";

/**
 * Keeps the reader's place in this tab's session storage while a project is open, so a reload
 * (or a tab the browser discarded and loaded again) can put it back; forgets it once no project
 * is open. Presentation state only: the graph is graphty-element's to keep.
 * @param store - the workspace store.
 * @returns a function that stops keeping it.
 */
export function keepPlace(store: WorkspaceStore): () => void {
    let last = "";
    const write = (): void => {
        const state = store.get();
        const { project } = state;
        const blank = project?.blank === true ? { blank: true } : {};
        const opened = project?.opened === undefined ? {} : { opened: project.opened };
        const entry = project?.entry === undefined ? {} : { entry: project.entry };
        const text =
            project === null
                ? ""
                : JSON.stringify({
                      ...keptFields(state),
                      name: project.name,
                      ...blank,
                      ...opened,
                      ...entry,
                  });
        if (text === last) {
            return;
        }
        last = text;
        try {
            if (text === "") {
                sessionStorage.removeItem(PLACE_ITEM);
            } else {
                sessionStorage.setItem(PLACE_ITEM, text);
            }
        } catch {
            // No session storage here: a reload starts on the Graph place.
        }
    };
    return store.subscribe(write);
}

/**
 * Keeps the panel widths, the table dock and the legend switch in this browser as they change, so
 * the next visit opens arranged the same way (Settings' preferences, never the project's work).
 * @param store - the workspace store.
 * @returns a function that stops keeping it.
 */
export function keepLayout(store: WorkspaceStore): () => void {
    let last = JSON.stringify(layoutOf(store.get()));
    return store.subscribe(() => {
        const layout = layoutOf(store.get());
        const text = JSON.stringify(layout);
        if (text !== last) {
            last = text;
            writeWorkspaceLayout(layout);
        }
    });
}

/** The name the reader's place is stashed under with graphty-element's autosaved work. */
const PLACE_STASH = "app.graphty.workspace.place";

/**
 * Stashes the reader's place with the open project's autosaved work as it changes, so work
 * restored in another tab opens where the reader left it.
 * @param store - the workspace store.
 * @param element - the project's element.
 * @returns a function that stops it.
 */
export function stashPlace(store: WorkspaceStore, element: GraphtyElement): () => void {
    let last = "";
    // Not while the project opens: restored work brings its own place, which the opening puts back.
    let ready = false;
    const put = (): void => {
        // Only with work already written: a stash on its own would start an entry for a project
        // that holds nothing to keep.
        if (!ready || element.autosaver.status.entry === null) {
            return;
        }
        const kept = keptFields(store.get(), STASHED_FIELDS);
        const text = JSON.stringify(kept);
        if (text !== last) {
            last = text;
            element.autosaver.stash(PLACE_STASH, kept);
        }
    };
    void (store.get().opened ?? Promise.resolve())
        .catch(() => undefined)
        .finally(() => {
            ready = true;
            put();
        });
    element.addEventListener("graphty-autosave-status", put);
    const stop = store.subscribe(put);
    return () => {
        stop();
        element.removeEventListener("graphty-autosave-status", put);
    };
}

/**
 * The reader's place stashed with work graphty-element restored.
 * @param element - the element it was restored into.
 * @returns the place, or an empty change when none was stashed.
 */
export function stashedPlace(element: GraphtyElement): Partial<KeptPlace> {
    const kept = element.autosaver.stashed(PLACE_STASH);
    return typeof kept === "object" && kept !== null ? keptFields(kept, STASHED_FIELDS) : {};
}

/**
 * The place this tab kept before it was reloaded.
 * @returns the place, or an empty change when none was kept.
 */
export function keptPlace(): Partial<KeptPlace> {
    return keptFields(readKept());
}

/**
 * The autosave entry the project this tab kept its place for was written to.
 * @returns the entry's id, or null when nothing was written.
 */
export function keptEntry(): string | null {
    return readKept().entry ?? null;
}

/**
 * The name the project this tab kept its place for had in the header.
 * @returns the name, or null.
 */
export function keptName(): string | null {
    return readKept().name ?? null;
}

/**
 * How the project this tab kept its place for was opened, when opening it again gives it back.
 * @returns the opener, or null.
 */
export function keptOpener(): Opener | null {
    return readKept().opened ?? null;
}

/**
 * Whether the project this tab kept its place for opened empty.
 * @returns true for a blank project.
 */
export function keptBlank(): boolean {
    return readKept().blank === true;
}

/**
 * What this tab kept before it was reloaded.
 * @returns the place and whether the project was blank, or an empty object when none was kept.
 */
function readKept(): Partial<KeptPlace> & { blank?: boolean; opened?: Opener; name?: string; entry?: string } {
    try {
        const text = sessionStorage.getItem(PLACE_ITEM);
        return text === null
            ? {}
            : (JSON.parse(text) as Partial<KeptPlace> & {
                  blank?: boolean;
                  opened?: Opener;
                  name?: string;
                  entry?: string;
              });
    } catch {
        return {};
    }
}
