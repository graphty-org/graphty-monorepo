/**
 * @file What the assistant deliberately does not reach, each with a reason code. Everything else
 * graphty-element can do -- every op, every door that dispatches or is exempt, every read of the
 * session, every catalog entry and option -- is reached by some tool action, and
 * `test/ai/tools/coverage.test.ts` fails the build when a new one is neither. Deleting a row is how
 * a decision is reversed.
 */

import { DOOR_ROOTS, type DoorRoot, RENDER } from "../../session/commands/doors";

/** Why the assistant does not reach something. */
type ExclusionReason =
    /** A manager, mesh, render object or id bookkeeping. */
    | "internal-handle"
    /** The assistant's own connection, keys, voice or status. */
    | "assistant-config"
    /** Acceleration, machine calibration, renderer, input, profiling, label decluttering, render on demand. */
    | "machine-preference"
    /**
     * A default the application chooses for every later call, saved in no project: the palette a
     * binding naming none takes. Changing it repaints layers outside any undo step.
     */
    | "app-default"
    /** Connect, dispose, subscriptions, waiting for a frame. */
    | "lifecycle"
    /** A getter whose members are the operations. */
    | "namespace"
    /** Masks, snapshots, typed arrays, screen coordinates. */
    | "raw-data"
    /** Needs a `File`, a host download, a host file write or a whole document. */
    | "needs-host"
    /** Fetch settings a model must not choose (headers, credentials). */
    | "network"
    /** Replaces or discards the whole project or history. */
    | "replaces-project"
    /** Takes or returns a whole style or notes document. */
    | "whole-document"
    /** Computation in progress, not an operation. */
    | "in-flight"
    /** What the tools themselves call (`session.execute`, `session.transaction`). */
    | "mechanism"
    /** The same capability through another action, named in `by`. */
    | "covered-by"
    /** An option whose descriptor has no type a schema can offer (a union of shapes). */
    | "unoffered-type"
    /** What a settings panel reads or arranges (folders, pins, hover): it paints nothing a reader asks about. */
    | "panel-state"
    /** The reader's own trust, which the assistant must never decide for them. */
    | "reader-trust"
    /** Behind an experiment that is off by default; the assistant gets it when the experiment ships. */
    | "experimental";

/** One thing the assistant does not reach, and why. Names exactly one of root, door, op, catalog or option. */
export interface Exclusion {
    /** A door root of `doors.ts`; with `members`, those doors of it. */
    readonly root?: string;
    readonly members?: readonly string[];
    /** One door: `<root>.<member>`. */
    readonly door?: string;
    /** An op of the command vocabulary. */
    readonly op?: string;
    /** A catalog entry: `<table>/<id>`. */
    readonly catalog?: string;
    /** An option: `<table>/<id>/<option>`. */
    readonly option?: string;
    readonly reason: ExclusionReason;
    /** `by-design` stands; `defect` carries an owner and an expiry. */
    readonly kind: "by-design" | "defect";
    /**
     * For `covered-by`: the `tool.action` that reaches the same capability. A door that dispatches
     * is covered by an action that dispatches its op; one that does not, by an action of its effect
     * (a read by a read, a camera or selection change by an exempt action).
     */
    readonly by?: string;
    readonly owner?: string;
    readonly expires?: string;
}

/**
 * Whether a root may be excluded with no member list: it is answered whole, or every door of it
 * only reads.
 * @param root - The root.
 * @returns True when it may.
 */
export function isWholeRoot(root: DoorRoot): boolean {
    return root.whole !== undefined || Object.values(root.doors ?? {}).every((door) => door.kind === "readOnly");
}

/** A by-design row. */
const BY_DESIGN = "by-design" as const;

/** The camera verbs of the graph and the element, by the `view` action that does the same. */
const CAMERA_VERBS: Readonly<Record<string, readonly string[]>> = {
    "view.camera": [
        "setCameraState",
        "setCameraPosition",
        "setCameraTarget",
        "centerOnOverview",
        "setCameraZoom",
        "setCameraPan",
        "zoomStep",
        "cameraStep",
        "setCameraMode",
        // The camera action applies a saved view's camera by name; view.restore brings back the
        // rest it keeps too, a write.
        "loadCameraPreset",
    ],
    "view.fit": ["resetCamera", "zoomToFit"],
    "view.zoom_to": ["zoomToSelection", "zoomToNodes"],
};

/** The assistant's own connection on the graph and the element. */
const ASSISTANT_VERBS = [
    "enableAiControl",
    "disableAiControl",
    "aiCommand",
    "onAiStatusChange",
    "cancelAiCommand",
    "resolveAiApproval",
    "answerAiQuestion",
    "openAiConversation",
    "newAiConversation",
    "deleteAiConversation",
    "renameAiConversation",
    "clearAiHistory",
    "forgetAiKeys",
    "retryLastAiCommand",
    "startVoiceInput",
    "stopVoiceInput",
    "aiTalk",
    "stopAiSpeech",
    "endAiLive",
    "getAiVoiceSupport",
] as const;

/** The data writes of the graph and the element, by the `edit_data` action that does the same. */
const DATA_VERBS: Readonly<Record<string, readonly string[]>> = {
    "edit_data.add_nodes": ["addNode", "addNodes"],
    "edit_data.add_edges": ["addEdge", "addEdges"],
    "edit_data.update_nodes": ["updateNodes"],
    "edit_data.update_edges": ["updateEdges"],
    "edit_data.remove_nodes": ["removeNodes"],
    "edit_data.remove_edges": ["removeEdges"],
    "edit_data.delete_all": ["clearData"],
};

/**
 * Rows of a root's members, each covered by its own action.
 * @param root - The root.
 * @param byAction - The members, by the `tool.action` that covers them.
 * @returns The rows.
 */
function coveredBy(root: string, byAction: Readonly<Record<string, readonly string[]>>): Exclusion[] {
    return Object.entries(byAction).map(([by, members]) => ({
        root,
        members,
        reason: "covered-by",
        by,
        kind: BY_DESIGN,
    }));
}

/** The session's namespaces (`session.data`, `session.views`, ...): each has its own members. */
const SESSION_NAMESPACES = [
    "data",
    "runs",
    "results",
    "scope",
    "sets",
    "notes",
    "journal",
    "selection",
    "visibility",
    "styles",
    "fonts",
    "views",
    "tours",
    "graphs",
    "layout",
    "positions",
    "hidden",
    "config",
    "capabilities",
    "history",
    "project",
];

/**
 * What the assistant does not reach. The graph's and the element's own members are the session's
 * capabilities a second time, so most of their rows say which tool covers the same op.
 */
export const NOT_FOR_THE_ASSISTANT: readonly Exclusion[] = [
    // The command vocabulary.
    { op: "batch", reason: "mechanism", kind: BY_DESIGN },
    { op: "style.template", reason: "whole-document", kind: BY_DESIGN },
    { op: "note.merge", reason: "whole-document", kind: BY_DESIGN },
    // An uploaded font is a file the reader hands the page; the assistant has none to give.
    { op: "font.set", reason: "needs-host", kind: BY_DESIGN },
    { root: "FontsApi", members: ["add", "list", "remove"], reason: "needs-host", kind: BY_DESIGN },
    { op: "layout.transport", reason: "in-flight", kind: BY_DESIGN },
    // Where a saved view sits in the list is how a panel arranges them; nothing a reader asks for.
    { op: "view.move", reason: "panel-state", kind: BY_DESIGN },
    // A saved view's key chord is what the application binds; save sets one with the view.
    { op: "view.key", reason: "panel-state", kind: BY_DESIGN },
    // The starting cameras are the application's option, written once per project by the element.
    { op: "view.starting", reason: "mechanism", kind: BY_DESIGN },
    { root: "SessionViews", members: ["move", "setKey", "setStartingCameras"], reason: "panel-state", kind: BY_DESIGN },
    // Where a saved tour sits in the list, and what it is called or whether it is kept, is how the
    // tour editor arranges them; the assistant lists, plays and writes tours, it does not manage the list.
    { op: "tour.move", reason: "panel-state", kind: BY_DESIGN },
    { op: "tour.remove", reason: "panel-state", kind: BY_DESIGN },
    { op: "tour.rename", reason: "panel-state", kind: BY_DESIGN },
    { root: "SessionTours", members: ["move", "remove", "rename"], reason: "panel-state", kind: BY_DESIGN },

    // What the door list already calls render bookkeeping: a decision made once, in `doors.ts`.
    ...DOOR_ROOTS.flatMap((root): Exclusion[] =>
        root.whole === RENDER
            ? [{ root: root.name, reason: "internal-handle", kind: BY_DESIGN }]
            : Object.entries(root.doors ?? {})
                  .filter(([, door]) => door === RENDER)
                  .map(([member]) => ({ door: `${root.name}.${member}`, reason: "internal-handle", kind: BY_DESIGN })),
    ),

    // Catalog options no schema can offer.
    {
        option: "engines/force@forceatlas2/nodeMass",
        reason: "unoffered-type",
        kind: "defect",
        owner: "WAIVER_OWNER_UNASSIGNED",
        expires: "2027-01-11",
    },
    // The table formats' missing-value texts are a list of strings, a type no option schema offers yet.
    ...["json", "csv", "xlsx"].map((format): Exclusion => ({
        option: `formats/${format}/missing`,
        reason: "unoffered-type",
        kind: "defect",
        owner: "WAIVER_OWNER_UNASSIGNED",
        expires: "2027-01-11",
    })),

    // An annotation is a union of shapes (shape, text, arrow, picture) no tool schema offers yet; the
    // assistant reaches the annotations only through a load that writes a file's own.
    ...[
        { op: "annotations.patch" },
        { root: "SessionAnnotations", members: ["list", "scale", "add", "update", "remove", "clear"] },
    ].map((row): Exclusion => ({
        ...row,
        reason: "unoffered-type",
        kind: "defect",
        owner: "WAIVER_OWNER_UNASSIGNED",
        expires: "2027-01-11",
    })),

    // The surface added beside the tools: each member is reached, or left out here for its reason.
    ...[
        "location-map/map",
        "location-map/gazetteer",
        "fixed/graphvizAttributes",
        ...["dot", "neato", "fdp", "sfdp", "circo", "twopi", "osage", "patchwork"].map(
            (engine) => `graphviz-${engine}/attributes`,
        ),
    ].map((option): Exclusion => ({ option: `layouts/${option}`, reason: "unoffered-type", kind: BY_DESIGN })),
    ...(["GraphSession", "ElementSession"] as const).flatMap((root): Exclusion[] => [
        {
            root,
            members: ["assets", "network", "time", "shaders", "features", "groups", "annotations", "recipes", "files"],
            reason: "namespace",
            kind: BY_DESIGN,
        },
        { root, members: ["recipe"], reason: "whole-document", kind: BY_DESIGN },
        { root, members: ["recommendLayout"], reason: "raw-data", kind: BY_DESIGN },
    ]),
    {
        root: "ElementSession",
        members: ["publishModelChange", "emptyClick", "elementClick", "cameraGestureEnd", "layoutMotion"],
        reason: "lifecycle",
        kind: BY_DESIGN,
    },
    ...(["Graphty", "Graph"] as const).flatMap((root): Exclusion[] => [
        { root, members: ["nodeThumbnail", "modelThumbnail", "modelPreview"], reason: "raw-data", kind: BY_DESIGN },
        { root, members: ["cancelCameraAnimation"], reason: "in-flight", kind: BY_DESIGN },
    ]),
    // How a capture's camera ends a tour and is put back: the capture's own machinery.
    { root: "Graph", members: ["replaceTour", "applyCaptureCamera"], reason: "internal-handle", kind: BY_DESIGN },
    // How autosave's keepCamera plays a running tour on after a reload: autosave's own machinery.
    { root: "Graph", members: ["resumeTour"], reason: "internal-handle", kind: BY_DESIGN },
    // A figure is a file for the reader to save; its SVG text is nothing the assistant reads or acts on.
    { root: "Graphty", members: ["exportFigure"], reason: "raw-data", kind: BY_DESIGN },
    // The live handle modelPreview returns: it draws in a canvas of its own, which no tool can show.
    { root: "ModelPreview", reason: "internal-handle", kind: BY_DESIGN },
    {
        root: "Graph",
        members: [
            "setCameraTransitionDuration",
            "setReducedMotion",
            "setColorScheme",
            "setPixelRatio",
            "setZoomToPointer",
            "setCameraKeysRoot",
            "setLighting",
            "setGlobeLook",
            "setViewInsets",
        ],
        reason: "machine-preference",
        kind: BY_DESIGN,
    },
    {
        root: "Graphty",
        members: [
            "lighting",
            "autoRotate",
            "fitInsets",
            "pixelRatio",
            "globeLook",
            "cameraTransitionDuration",
            "reducedMotion",
            "colorScheme",
            "zoomToPointer",
            "cameraKeysRoot",
            "viewInsets",
            "autosave",
            "autosaveRestore",
            "autosaveOptions",
            "features",
        ],
        reason: "machine-preference",
        kind: BY_DESIGN,
    },
    { root: "Graphty", members: ["attributeChangedCallback"], reason: "lifecycle", kind: BY_DESIGN },
    {
        root: "Graphty",
        members: ["edgeTimePath", "nodeTimePath", "edgeTimeEndPath", "nodeTimeEndPath", "edgeTimeUnit", "nodeTimeUnit"],
        reason: "covered-by",
        by: "time.set_field",
        kind: BY_DESIGN,
    },
    { root: "Graphty", members: ["renderPath"], reason: "machine-preference", kind: BY_DESIGN },
    // The working graph: a setting the application chooses for its readers, saved in no project.
    { root: "Graphty", members: ["workingGraph"], reason: "app-default", kind: BY_DESIGN },
    { root: "GraphSession", members: ["workingGraph"], reason: "app-default", kind: BY_DESIGN },
    { root: "ElementSession", members: ["workingGraph"], reason: "app-default", kind: BY_DESIGN },
    // A filter editor's live preview: what the panel shows while a reader edits a condition.
    {
        root: "FilterDraft",
        members: ["commit", "update", "cancel", "counts", "condition", "open"],
        reason: "panel-state",
        kind: BY_DESIGN,
    },
    {
        root: "VisibilityApi",
        members: ["draft", "draftOf", "openDrafts", "notDrawn"],
        reason: "panel-state",
        kind: BY_DESIGN,
    },
    {
        root: "SessionVisibilityApi",
        members: ["draft", "draftOf", "openDrafts", "notDrawn"],
        reason: "panel-state",
        kind: BY_DESIGN,
    },
    { root: "SessionVisibilityApi", members: ["drawsContext"], reason: "panel-state", kind: BY_DESIGN },
    { root: "SessionVisibilityApi", members: ["workingGraphChanged"], reason: "internal-handle", kind: BY_DESIGN },
    {
        root: "Graphty",
        members: ["antialias", "batchedAboveNodes", "atRestAboveEdges", "preserveDrawingBuffer", "limits"],
        reason: "machine-preference",
        kind: BY_DESIGN,
    },
    {
        root: "Graph",
        members: ["setLimits", "setBatchedAboveNodes", "setAtRestAboveEdges"],
        reason: "machine-preference",
        kind: BY_DESIGN,
    },
    { root: "Graphty", members: ["shaderSettings"], reason: "reader-trust", kind: BY_DESIGN },
    { root: "Graphty", members: ["downloadGraph"], reason: "needs-host", kind: BY_DESIGN },
    { root: "Graphty", members: ["loadFromSource"], reason: "network", kind: BY_DESIGN },
    { root: "LayoutManager", members: ["placeGroups"], reason: "in-flight", kind: BY_DESIGN },
    { root: "LayoutManager", members: ["reducedMotion"], reason: "internal-handle", kind: BY_DESIGN },
    { root: "CredentialStore", reason: "assistant-config", kind: BY_DESIGN },
    {
        root: "AssetsApi",
        members: [
            "accept",
            "add",
            "addEach",
            "allowHosts",
            "copy",
            "dropPart",
            "files",
            "offer",
            "ready",
            "remove",
            "rename",
            "setLimits",
            "supply",
            "find",
            "get",
            "inspect",
            "list",
            "states",
            "usedBy",
            "waiting",
        ],
        reason: "needs-host",
        kind: BY_DESIGN,
    },
    { root: "NetworkApi", reason: "reader-trust", kind: BY_DESIGN },
    {
        root: "AutosaveApi",
        members: ["flush", "remove", "removeAll", "stash", "requestPersistence", "restore", "discard"],
        reason: "needs-host",
        kind: BY_DESIGN,
    },
    {
        root: "NodeDragHandler",
        members: ["onPointerDown", "onPointerMove", "onPointerUp", "cancelPress", "onHover"],
        reason: "internal-handle",
        kind: BY_DESIGN,
    },
    { root: "SessionDataApi", members: ["ignoreIssue"], reason: "covered-by", by: "issues.ignore", kind: BY_DESIGN },
    // The source-steps experiment's op and doors: refused while the experiment is off, and not
    // offered to the assistant until the experiment ships.
    ...[
        { op: "data.steps-set" },
        {
            root: "SessionDataApi",
            members: [
                "steps",
                "staged",
                "spaces",
                "types",
                "edits",
                "ref",
                "nodeRef",
                "typeOf",
                "stage",
                "declareType",
                "typeByValue",
                "removeEdit",
                "settleEdit",
                "resolveStep",
                "merge",
                "connect",
                "extract",
                "moveColumns",
                "pick",
                "use",
                "removeStep",
                "setStepOff",
                "add",
                "lineage",
                "values",
                "cell",
                "conflicts",
                "draft",
                "currentDraft",
                "matchCounts",
                "matchValues",
                "sourceTable",
                "profile",
                "setMapping",
            ],
        },
        {
            root: "SourceDraft",
            members: [
                "id",
                "open",
                "stage",
                "import",
                "add",
                "merge",
                "connect",
                "extract",
                "link",
                "moveColumns",
                "renameColumn",
                "declareType",
                "pick",
                "use",
                "editStep",
                "removeStep",
                "moveStep",
                "replaceStep",
                "removeSource",
                "removeEdit",
                "setMapping",
                "undo",
                "redo",
                "canUndo",
                "canRedo",
                "steps",
                "types",
                "edits",
                "commit",
                "dispose",
                "matchCounts",
                "matchValues",
                "sourceTable",
                "profile",
                "preview",
                "pickAll",
                "clearPicks",
                "exclude",
                "include",
                "answerOverlap",
                "displayed",
                "side",
                "display",
                "show",
                "batch",
                "suggestMatches",
                "sideFields",
                "joinRows",
                "joinOutcomes",
                "spaces",
                "columns",
                "renameJoin",
            ],
        },
        { root: "SourceTable", members: ["source", "summary", "profile", "rows"] },
        {
            root: "SourceDraftPreview",
            members: [
                "draft",
                "before",
                "after",
                "nodes",
                "edges",
                "steps",
                "sources",
                "edits",
                "issues",
                "rows",
                "elements",
                "cells",
                "questions",
                "marks",
                "ids",
                "made",
            ],
        },
        { root: "VisibilityApi", members: ["held"] },
        { root: "SessionVisibilityApi", members: ["held"] },
    ].map((row): Exclusion => ({
        ...row,
        reason: "experimental",
        kind: "defect",
        owner: "WAIVER_OWNER_UNASSIGNED",
        expires: "2027-01-11",
    })),
    {
        root: "SessionDataApi",
        members: [
            "editJoin",
            "editJoinReport",
            "matchesSource",
            "replaceSource",
            "reloadSource",
            "remap",
            "sourceSettings",
            "sourceInput",
            "copies",
            "setCopy",
        ],
        reason: "needs-host",
        kind: BY_DESIGN,
    },
    {
        root: "SessionDataApi",
        members: [
            "testSource",
            "listSource",
            "previewSource",
            "checkSource",
            "refresh",
            "more",
            "runPendingSourceLoad",
            "readExample",
        ],
        reason: "network",
        kind: BY_DESIGN,
    },
    { root: "LoadDraft", members: ["graphtyDocument", "styles"], reason: "whole-document", kind: BY_DESIGN },
    { root: "LoadDraft", members: ["suggestJoin", "joinReport", "lookup"], reason: "needs-host", kind: BY_DESIGN },
    {
        root: "RunsApi",
        members: ["answered", "layers", "readers"],
        reason: "covered-by",
        by: "results.list",
        kind: BY_DESIGN,
    },
    {
        root: "SessionLayout",
        members: ["arrangedDimension", "optionInEffect", "locationColumns", "motion", "step"],
        reason: "panel-state",
        kind: BY_DESIGN,
    },
    { root: "SessionLayout", members: ["play", "pause", "tick", "settle"], reason: "in-flight", kind: BY_DESIGN },
    // The package versions and hardware that draw the layout: what a save records, not a question a reader asks.
    { root: "SessionLayout", members: ["provenance"], reason: "internal-handle", kind: BY_DESIGN },
    {
        // `editableBase` is the deprecated alias of `hideUnpainted`, which the status reads.
        root: "SessionConfig",
        members: ["backgroundColor", "editableBase"],
        reason: "covered-by",
        by: "project.status",
        kind: BY_DESIGN,
    },
    { root: "SessionConfig", members: ["inEffect"], reason: "panel-state", kind: BY_DESIGN },
    ...(["SelectionApi", "SelectionOwner"] as const).flatMap((root): Exclusion[] => [
        { root, members: ["count"], reason: "covered-by", by: "query.overview", kind: BY_DESIGN },
        { root, members: ["previous"], reason: "covered-by", by: "query.overview", kind: BY_DESIGN },
        { root, members: ["restore"], reason: "covered-by", by: "select.set", kind: BY_DESIGN },
        {
            root,
            members: [
                "originPaths",
                "layerSelector",
                "checkRule",
                "members",
                "hovered",
                "hover",
                "hoverPreview",
                "previewHover",
                "peeked",
                "peek",
            ],
            reason: "panel-state",
            kind: BY_DESIGN,
        },
    ]),
    {
        root: "SelectionOwner",
        members: ["edgeRemovalChangesNothing", "endPeek", "hoverAt"],
        reason: "panel-state",
        kind: BY_DESIGN,
    },
    ...(["VisibilityApi", "SessionVisibilityApi"] as const).map((root): Exclusion => ({
        root,
        members: ["summaryOf"],
        reason: "covered-by",
        by: "query.overview",
        kind: BY_DESIGN,
    })),
    { root: "SessionVisibilityApi", members: ["restoreConditions"], reason: "mechanism", kind: BY_DESIGN },
    {
        root: "SessionVisibilityApi",
        members: [
            "drawnMasks",
            "keptMasks",
            "ghosted",
            "ghosts",
            "outsideWindow",
            "outsideWindowBytes",
            "windowMasks",
            "windowCounts",
            "insideMasks",
        ],
        reason: "raw-data",
        kind: BY_DESIGN,
    },
    { root: "SessionVisibilityApi", members: ["rule"], reason: "covered-by", by: "conditions.list", kind: BY_DESIGN },
    { root: "SessionVisibilityApi", members: ["previewSteps"], reason: "panel-state", kind: BY_DESIGN },
    { root: "SessionVisibilityApi", members: ["ghosting"], reason: "covered-by", by: "time.status", kind: BY_DESIGN },
    {
        root: "SessionVisibilityApi",
        members: ["commitWindow"],
        reason: "covered-by",
        by: "time.window",
        kind: BY_DESIGN,
    },
    { root: "SessionVisibilityApi", members: ["slideWindow", "windowRun"], reason: "in-flight", kind: BY_DESIGN },
    {
        root: "SessionVisibilityApi",
        members: ["restoreWindow", "restorePlayback"],
        reason: "mechanism",
        kind: BY_DESIGN,
    },
    { root: "SessionVisibilityApi", members: ["filterBytes", "passingBytes"], reason: "raw-data", kind: BY_DESIGN },
    { root: "SessionVisibilityApi", members: ["hold"], reason: "panel-state", kind: BY_DESIGN },
    { root: "TimeApi", members: ["commit"], reason: "in-flight", kind: BY_DESIGN },
    {
        root: "TimeApi",
        members: ["timeZone", "spanOf", "committed"],
        reason: "covered-by",
        by: "time.status",
        kind: BY_DESIGN,
    },
    { root: "TimeApi", members: ["series"], reason: "raw-data", kind: BY_DESIGN },
    { root: "TimeApi", members: ["parse", "parseSpan", "calendarOf"], reason: "mechanism", kind: BY_DESIGN },
    { root: "SessionShaders", members: ["approve"], reason: "reader-trust", kind: BY_DESIGN },
    { root: "SessionShaders", members: ["thumbnail"], reason: "raw-data", kind: BY_DESIGN },
    { root: "SessionShaders", members: ["describe"], reason: "covered-by", by: "shaders.list", kind: BY_DESIGN },
    // What a write naming a catalog shader does itself to copy it in.
    { root: "SessionShaders", members: ["fromCatalog"], reason: "mechanism", kind: BY_DESIGN },
    {
        root: "BasemapManager",
        members: ["globeLook"],
        reason: "machine-preference",
        kind: BY_DESIGN,
    },
    { root: "BasemapManager", members: ["dispose"], reason: "lifecycle", kind: BY_DESIGN },
    ...(["StylesApi", "SessionStylesApi"] as const).flatMap((root): Exclusion[] => [
        ...coveredBy(root, {
            "style.add": ["addRow", "duplicateRow"],
            "style.update": [
                "writeRow",
                "updateMany",
                "replaceColor",
                "setValueEntry",
                "setValueEntries",
                "setFoldBelow",
                "moveListItems",
                "renameRow",
                "hideRow",
                "switchFamily",
            ],
            "style.remove": ["deleteRow"],
            "style.move": ["moveRow"],
            "style.highlight": ["mark"],
            "style.get": ["parts", "valueAt", "familyMember", "familyValues"],
            "style.list": ["tree"],
            "style.legend": ["colors", "grayCollisions", "categories", "groups"],
        }),
        {
            root,
            members: [
                "addFolder",
                "pinRow",
                "lockRow",
                "layersUnder",
                "layerGroups",
                "highlightStyle",
                "preview",
                "sequence",
                "defaultValue",
                "showBranches",
                "showDraft",
                "showingBranches",
                "shownBranches",
                "shownDraft",
            ],
            reason: "panel-state",
            kind: BY_DESIGN,
        },
        { root, members: ["toFile"], reason: "whole-document", kind: BY_DESIGN },
        // a fresh id for a label entry a write then names: id bookkeeping, which the style tools do themselves
        { root, members: ["newLabelId"], reason: "internal-handle", kind: BY_DESIGN },
        // the label ids a lower layer adds, for an editor offering them by id: id bookkeeping, as newLabelId
        { root, members: ["labelsBeneath"], reason: "internal-handle", kind: BY_DESIGN },
        { root, members: ["setHighlightColor"], reason: "app-default", kind: BY_DESIGN },
        // what one node of a data channel (a pie, a stripe) draws, for an editor's sample row: the picture the
        // reader already sees, which style.get describes by its setting
        { root, members: ["dataFacts", "dataSample"], reason: "panel-state", kind: BY_DESIGN },
        // A saved palette paints nothing until a binding names it; the assistant reads saved ones
        // through catalog.palettes() and names them with style.update like any palette.
        {
            root,
            members: ["savedPalettes", "savePalette", "removeSavedPalette"],
            reason: "panel-state",
            kind: BY_DESIGN,
        },
    ]),
    { root: "SessionStylesApi", members: ["modelUrlFromCode"], reason: "reader-trust", kind: BY_DESIGN },

    // The session.
    { root: "GraphSession", members: SESSION_NAMESPACES, reason: "namespace", kind: BY_DESIGN },
    {
        root: "GraphSession",
        members: ["acceleration", "setAccelerator", "calibrate"],
        reason: "machine-preference",
        kind: BY_DESIGN,
    },
    { root: "GraphSession", members: ["snapshot", "fingerprint"], reason: "raw-data", kind: BY_DESIGN },
    { root: "GraphSession", members: ["run"], reason: "covered-by", by: "run_algorithm.run", kind: BY_DESIGN },
    { root: "GraphSession", members: ["execute", "transaction", "plan"], reason: "mechanism", kind: BY_DESIGN },
    { root: "GraphSession", members: ["on", "afterFrame", "dispose"], reason: "lifecycle", kind: BY_DESIGN },
    { root: "ElementSession", members: ["paint"], reason: "internal-handle", kind: BY_DESIGN },
    { root: "ElementSession", members: SESSION_NAMESPACES, reason: "namespace", kind: BY_DESIGN },
    {
        root: "ElementSession",
        members: ["acceleration", "setAccelerator", "calibrate"],
        reason: "machine-preference",
        kind: BY_DESIGN,
    },
    { root: "ElementSession", members: ["snapshot", "fingerprint"], reason: "raw-data", kind: BY_DESIGN },
    // What the renderer fades edges by age with: render bookkeeping, not a question a reader asks.
    { root: "ElementSession", members: ["edgeAges"], reason: "internal-handle", kind: BY_DESIGN },
    { root: "ElementSession", members: ["run"], reason: "covered-by", by: "run_algorithm.run", kind: BY_DESIGN },
    { root: "ElementSession", members: ["execute", "transaction", "plan"], reason: "mechanism", kind: BY_DESIGN },
    { root: "ElementSession", members: ["on", "afterFrame", "dispose"], reason: "lifecycle", kind: BY_DESIGN },
    {
        root: "Run",
        members: ["distinguishedBy", "siblingsDifferBy", "determinate", "engine", "record", "journalId"],
        reason: "internal-handle",
        kind: BY_DESIGN,
    },
    {
        root: "RunsApi",
        members: ["batch", "stability", "sweep"],
        reason: "covered-by",
        by: "run_algorithm.run",
        kind: BY_DESIGN,
    },
    { root: "RunsApi", members: ["bindings", "painting"], reason: "covered-by", by: "style.list", kind: BY_DESIGN },
    { root: "ScopeApi", members: ["resolve"], reason: "covered-by", by: "query.count", kind: BY_DESIGN },
    { root: "ScopeApi", members: ["remove"], reason: "covered-by", by: "sets.remove", kind: BY_DESIGN },
    // Saving a scope makes a set that keeps matching it, as `sets.create` does from a selector.
    { root: "ScopeApi", members: ["save"], reason: "covered-by", by: "sets.create", kind: BY_DESIGN },
    { root: "ScopeApi", members: ["list"], reason: "covered-by", by: "sets.list", kind: BY_DESIGN },
    // The steps panel's live reading, its brushes and its edit visits: what a panel arranges.
    {
        root: "ScopeApi",
        members: ["watchSteps", "histogram", "asUnion", "checkStep", "options", "edit"],
        reason: "panel-state",
        kind: BY_DESIGN,
    },
    { root: "ScopeApi", members: ["setOptions"], reason: "machine-preference", kind: BY_DESIGN },
    { root: "ScopeApi", members: ["allowRun"], reason: "reader-trust", kind: BY_DESIGN },
    { root: "ScopeApi", members: ["cancelRun"], reason: "in-flight", kind: BY_DESIGN },
    { root: "ScopeEdit", members: ["commit", "discard", "started"], reason: "panel-state", kind: BY_DESIGN },
    { root: "StepsWatch", members: ["current", "end"], reason: "panel-state", kind: BY_DESIGN },
    { root: "StepsReading", reason: "panel-state", kind: BY_DESIGN },
    { root: "SetsApi", members: ["pathKind"], reason: "covered-by", by: "sets.get", kind: BY_DESIGN },
    { root: "NotesApi", members: ["toDocument", "mergeDocument"], reason: "whole-document", kind: BY_DESIGN },
    // How an editor holds a note being written across a reload; the assistant writes notes whole.
    { root: "NotesApi", members: ["savedTarget"], reason: "panel-state", kind: BY_DESIGN },
    {
        root: "ProjectApi",
        members: ["save", "markSaved", "assetChoices", "describe", "inspect"],
        reason: "needs-host",
        kind: BY_DESIGN,
    },
    { root: "ProjectApi", members: ["open"], reason: "replaces-project", kind: BY_DESIGN },
    { root: "RecipesApi", members: ["export", "apply"], reason: "needs-host", kind: BY_DESIGN },
    { root: "FilesApi", members: ["kindOf"], reason: "needs-host", kind: BY_DESIGN },
    // Showing another graph replaces the session's graph and starts its history afresh, as an open does.
    {
        root: "SessionGraphs",
        members: ["currentId", "list", "create", "switch"],
        reason: "replaces-project",
        kind: BY_DESIGN,
    },
    { root: "SessionConfig", members: ["acceleration"], reason: "machine-preference", kind: BY_DESIGN },
    {
        root: "SessionDataApi",
        members: ["store", "snapshot", "undirected", "fingerprint", "importColumns"],
        reason: "raw-data",
        kind: BY_DESIGN,
    },
    { root: "SessionDataApi", members: ["nodes"], reason: "covered-by", by: "query.nodes", kind: BY_DESIGN },
    { root: "SessionDataApi", members: ["edges"], reason: "covered-by", by: "query.edges", kind: BY_DESIGN },
    {
        root: "SessionDataApi",
        members: ["preparePage"],
        reason: "covered-by",
        by: "query.nodes",
        kind: BY_DESIGN,
    },
    { root: "SessionDataApi", members: ["count"], reason: "covered-by", by: "query.statistics", kind: BY_DESIGN },
    // A node's name, and an edge's as its two ends' names: `query.node` returns each node's name.
    {
        root: "SessionDataApi",
        members: ["nodeName", "edgeName"],
        reason: "covered-by",
        by: "query.node",
        kind: BY_DESIGN,
    },
    { root: "SessionDataApi", members: ["prepare", "prepared"], reason: "needs-host", kind: BY_DESIGN },
    // The column a role would pick: `columns.list` gives each column's facts to choose from.
    {
        root: "SessionDataApi",
        members: ["roleCandidate"],
        reason: "covered-by",
        by: "columns.list",
        kind: BY_DESIGN,
    },
    {
        root: "SessionDataApi",
        members: ["structureValue"],
        reason: "covered-by",
        by: "columns.list",
        kind: BY_DESIGN,
    },
    {
        root: "LoadDraft",
        members: ["type", "tables", "mapping", "missing", "resolve", "report", "rows", "load", "dispose", "findings"],
        reason: "needs-host",
        kind: BY_DESIGN,
    },
    { root: "SessionGraphStore", reason: "raw-data", kind: BY_DESIGN },
    { root: "JournalApi", members: ["entries", "get"], reason: "covered-by", by: "results.list", kind: BY_DESIGN },
    { root: "JournalApi", members: ["subscribe"], reason: "lifecycle", kind: BY_DESIGN },
    { root: "JournalApi", members: ["clear"], reason: "replaces-project", kind: BY_DESIGN },
    { root: "JournalApi", members: ["cap"], reason: "machine-preference", kind: BY_DESIGN },
    {
        root: "SessionHistory",
        members: ["version", "pending", "bytes"],
        reason: "covered-by",
        by: "undo.recent",
        kind: BY_DESIGN,
    },
    { root: "SessionHistory", members: ["limitBytes", "limitSteps"], reason: "machine-preference", kind: BY_DESIGN },
    { root: "SessionHistory", members: ["restoreTo", "clear"], reason: "replaces-project", kind: BY_DESIGN },
    { root: "SessionHistory", members: ["cancel"], reason: "in-flight", kind: BY_DESIGN },
    // where a host's gesture ends, so two edits of one setting are two undo steps: the tools' own steps already are
    { root: "SessionHistory", members: ["endStep"], reason: "mechanism", kind: BY_DESIGN },
    {
        root: "SessionPositions",
        members: [
            "capacity",
            "count",
            "placedCount",
            "pinnedCount",
            "generation",
            "isPlaced",
            "isPinned",
            "read",
            "get",
            "pinnedMask",
            "snapshot",
            "restore",
        ],
        reason: "raw-data",
        kind: BY_DESIGN,
    },
    { root: "ReadonlyElementPositions", reason: "raw-data", kind: BY_DESIGN },
    { root: "SelectionApi", members: ["nodeMask", "edgeMask"], reason: "raw-data", kind: BY_DESIGN },
    { root: "SelectionApi", members: ["promote"], reason: "covered-by", by: "select.save_as_set", kind: BY_DESIGN },
    { root: "SelectionOwner", members: ["promote"], reason: "covered-by", by: "select.save_as_set", kind: BY_DESIGN },
    {
        root: "SelectionApi",
        members: ["cap", "origin", "has", "statistics"],
        reason: "covered-by",
        by: "query.overview",
        kind: BY_DESIGN,
    },
    { root: "SelectionOwner", members: ["nodeMask", "edgeMask"], reason: "raw-data", kind: BY_DESIGN },
    {
        root: "SelectionOwner",
        members: ["cap", "origin", "has", "statistics"],
        reason: "covered-by",
        by: "query.overview",
        kind: BY_DESIGN,
    },
    {
        root: "SelectionOwner",
        members: ["applyNow", "applyAtNextRead", "nodeMembers", "edgeMembers", "remapNodes", "remapEdges", "byInput"],
        reason: "internal-handle",
        kind: BY_DESIGN,
    },
    { root: "VisibilityApi", members: ["nodeMask", "edgeMask", "nodes", "edges"], reason: "raw-data", kind: BY_DESIGN },
    { root: "VisibilityApi", members: ["isVisible"], reason: "covered-by", by: "query.overview", kind: BY_DESIGN },
    { root: "VisibilityApi", members: ["showContext"], reason: "covered-by", by: "filter.context", kind: BY_DESIGN },
    {
        root: "SessionVisibilityApi",
        members: ["nodeMask", "edgeMask", "nodes", "edges", "masks"],
        reason: "raw-data",
        kind: BY_DESIGN,
    },
    {
        root: "SessionVisibilityApi",
        members: ["isVisible"],
        reason: "covered-by",
        by: "query.overview",
        kind: BY_DESIGN,
    },
    {
        root: "SessionVisibilityApi",
        members: ["showContext"],
        reason: "covered-by",
        by: "filter.context",
        kind: BY_DESIGN,
    },
    {
        root: "StylesApi",
        members: ["agreement", "drawnValues"],
        reason: "covered-by",
        by: "style.explain",
        kind: BY_DESIGN,
    },
    { root: "StylesApi", members: ["drawnCount"], reason: "covered-by", by: "style.get", kind: BY_DESIGN },
    { root: "StylesApi", members: ["resolveToStatic"], reason: "covered-by", by: "style.update", kind: BY_DESIGN },
    { root: "StylesApi", members: ["settled"], reason: "lifecycle", kind: BY_DESIGN },
    { root: "StylesApi", members: ["applyTemplate", "toDocument"], reason: "whole-document", kind: BY_DESIGN },
    { root: "StylesApi", members: ["setDefaultPalettes"], reason: "app-default", kind: BY_DESIGN },
    {
        root: "SessionStylesApi",
        members: ["agreement", "drawnValues"],
        reason: "covered-by",
        by: "style.explain",
        kind: BY_DESIGN,
    },
    { root: "SessionStylesApi", members: ["drawnCount"], reason: "covered-by", by: "style.get", kind: BY_DESIGN },
    {
        root: "SessionStylesApi",
        members: ["resolveToStatic"],
        reason: "covered-by",
        by: "style.update",
        kind: BY_DESIGN,
    },
    { root: "SessionStylesApi", members: ["settled"], reason: "lifecycle", kind: BY_DESIGN },
    { root: "SessionStylesApi", members: ["applyTemplate", "toDocument"], reason: "whole-document", kind: BY_DESIGN },
    { root: "SessionStylesApi", members: ["setDefaultPalettes"], reason: "app-default", kind: BY_DESIGN },
    { root: "SessionStylesApi", members: ["compiled", "refreshDraftView"], reason: "internal-handle", kind: BY_DESIGN },
    { root: "ElementPaint", reason: "internal-handle", kind: BY_DESIGN },
    { root: "ElementMask", reason: "raw-data", kind: BY_DESIGN },
    { root: "RunResult", reason: "covered-by", by: "results.summary", kind: BY_DESIGN },
    { root: "ScopeVisibilitySource", reason: "internal-handle", kind: BY_DESIGN },
    { root: "EnabledFeatures", reason: "internal-handle", kind: BY_DESIGN },
    { root: "NumericColumnView", reason: "raw-data", kind: BY_DESIGN },
    { root: "Layer", reason: "covered-by", by: "style.get", kind: BY_DESIGN },
    { root: "GraphtyError", reason: "internal-handle", kind: BY_DESIGN },

    // The element and the graph: the session's capabilities a second time.
    ...(["Graphty", "Graph"] as const).flatMap((root): Exclusion[] => [
        { root, members: ["run", "runAlgorithm"], reason: "covered-by", by: "run_algorithm.run", kind: BY_DESIGN },
        ...coveredBy(root, DATA_VERBS),
        // A batch of data writes as one step is what one batch of the assistant's calls is.
        { root, members: ["batchOperations"], reason: "mechanism", kind: BY_DESIGN },
        {
            root,
            members: ["addDataFromSource", "loadFromUrl", "loadFromFile"],
            reason: "covered-by",
            by: "import_data.import",
            kind: BY_DESIGN,
        },
        { root, members: ["setLayout"], reason: "covered-by", by: "layout.set", kind: BY_DESIGN },
        { root, members: ["setViewMode"], reason: "covered-by", by: "view.dimension", kind: BY_DESIGN },
        {
            root,
            members: ["saveCameraPreset", "importCameraPresets"],
            reason: "covered-by",
            by: "view.save",
            kind: BY_DESIGN,
        },
        { root, members: ["removeCameraPreset"], reason: "covered-by", by: "view.remove_saved", kind: BY_DESIGN },
        { root, members: ["applySuggestedStyles"], reason: "covered-by", by: "style.encode", kind: BY_DESIGN },
        { root, members: ["setData"], reason: "replaces-project", kind: BY_DESIGN },
        ...coveredBy(root, CAMERA_VERBS),
        ...coveredBy(root, {
            "select.set": ["select"],
            "select.add": ["selectNode"],
            "select.remove": ["deselectNode"],
        }),
        ...coveredBy(root, { "immersive.exit": ["exitXR"], "immersive.enter": ["setXRConfig"] }),
        { root, members: [...ASSISTANT_VERBS], reason: "assistant-config", kind: BY_DESIGN },
        {
            root,
            members: ["on", "addListener", "shutdown", "render", "restartRenderer"],
            reason: "lifecycle",
            kind: BY_DESIGN,
        },
        {
            root,
            members: ["setRunning", "setRenderSettings", "setInputEnabled", "enableDetailedProfiling"],
            reason: "machine-preference",
            kind: BY_DESIGN,
        },
    ]),
    {
        root: "Graphty",
        members: ["nodeData", "edgeData", "dataSource", "dataSourceConfig"],
        reason: "replaces-project",
        kind: BY_DESIGN,
    },
    {
        root: "Graphty",
        members: [
            "nodeIdPath",
            "edgeSrcIdPath",
            "edgeDstIdPath",
            "edgeIdPath",
            "repeatedEdges",
            "nodeLabelPath",
            "edgeWeightPath",
            "positionScale",
            "directed",
            "layoutBehavior",
            "selectionStyle",
            "algorithmsOnLoad",
            "background",
            "runAlgorithmsOnLoad",
        ],
        reason: "covered-by",
        by: "project.settings",
        kind: BY_DESIGN,
    },
    { root: "Graphty", members: ["layout", "layoutConfig"], reason: "covered-by", by: "layout.set", kind: BY_DESIGN },
    { root: "Graphty", members: ["layoutScope"], reason: "covered-by", by: "layout.scope", kind: BY_DESIGN },
    { root: "Graphty", members: ["viewMode", "layout2d"], reason: "covered-by", by: "view.dimension", kind: BY_DESIGN },
    ...coveredBy("Graphty", { "layout.pin": ["pin"], "layout.unpin": ["unpin"] }),
    { root: "Graphty", members: ["xr"], reason: "covered-by", by: "immersive.enter", kind: BY_DESIGN },
    { root: "Graphty", members: ["downloadProject"], reason: "needs-host", kind: BY_DESIGN },
    {
        root: "Graphty",
        members: [
            "connectedCallback",
            "firstUpdated",
            "asyncFirstUpdated",
            "disconnectedCallback",
            "addEventListener",
            "removeEventListener",
        ],
        reason: "lifecycle",
        kind: BY_DESIGN,
    },
    {
        // The page's own words for a screen reader, given as functions, and a list for its readers.
        root: "Graphty",
        members: ["accessibleDescription", "accessibleAnnouncement", "accessibleNodeList"],
        reason: "needs-host",
        kind: BY_DESIGN,
    },
    {
        root: "Graphty",
        members: ["setDefaultPalettes"],
        reason: "app-default",
        kind: BY_DESIGN,
    },
    {
        root: "Graphty",
        members: [
            "labelDeclutter",
            "legend",
            "legendPosition",
            "legendLabel",
            "minimap",
            "minimapLabel",
            "renderOnDemand",
            "startingCameraDistance",
            "autoFrame",
            "historyKeys",
            "acceleration",
            "accelerationMinNodes",
            "renderer",
        ],
        reason: "machine-preference",
        kind: BY_DESIGN,
    },
    {
        root: "Graph",
        members: ["runAlgorithmsFromTemplate"],
        reason: "covered-by",
        by: "run_algorithm.run",
        kind: BY_DESIGN,
    },
    {
        root: "Graph",
        members: ["runAlgorithmsOnLoad", "setBackground", "setSelectionStyle", "setLayoutBehavior"],
        reason: "covered-by",
        by: "project.settings",
        kind: BY_DESIGN,
    },
    { root: "Graph", members: ["setLayoutScope"], reason: "covered-by", by: "layout.scope", kind: BY_DESIGN },
    { root: "Graph", members: ["setNodes", "setEdges"], reason: "replaces-project", kind: BY_DESIGN },
    { root: "Graph", members: ["enterXR"], reason: "covered-by", by: "immersive.enter", kind: BY_DESIGN },
    {
        root: "Graph",
        members: [
            "element",
            "canvas",
            "engine",
            "scene",
            "camera",
            "skybox",
            "xrHelper",
            "needRays",
            "initialized",
            "input",
        ],
        reason: "internal-handle",
        kind: BY_DESIGN,
    },
    {
        root: "Graph",
        members: ["fetchNodes", "fetchEdges", "fetchNeighborEdges"],
        reason: "needs-host",
        kind: BY_DESIGN,
    },
    {
        root: "Graph",
        members: [
            "pinOnDrag",
            "setRenderer",
            "setStartingCameraDistance",
            "setAutoFrame",
            "setRenderPath",
            "setAntialias",
            "startInputRecording",
            "stopInputRecording",
        ],
        reason: "machine-preference",
        kind: BY_DESIGN,
    },
    {
        root: "Graph",
        members: ["init", "update", "removeListener", "dispose", "expectRenderer"],
        reason: "lifecycle",
        kind: BY_DESIGN,
    },

    // The renderer's parts.
    ...coveredBy("DataManager", {
        "edit_data.add_nodes": ["addNode", "addNodes"],
        "edit_data.remove_nodes": ["removeNodeAndIncidentEdges"],
        "edit_data.add_edges": ["addEdge", "addEdges"],
        "edit_data.remove_edges": ["removeEdge"],
        "edit_data.delete_all": ["clear"],
        "import_data.import": ["addDataFromSource"],
    }),
    { root: "DataManager", members: ["setNodes", "setEdges"], reason: "replaces-project", kind: BY_DESIGN },
    {
        root: "DataManager",
        members: [
            "edgeVersion",
            "nodeCache",
            "meshCache",
            "getSnapshot",
            "builtEdgesOfPairs",
            "positions",
            "updateStyles",
            "setGraphContext",
            "setLayoutEngine",
            "bindSession",
            "reconcile",
            "beginLoad",
            "supersedeLoads",
            "startLabelAnimations",
        ],
        reason: "internal-handle",
        kind: BY_DESIGN,
    },
    { root: "DataManager", members: ["init", "dispose"], reason: "lifecycle", kind: BY_DESIGN },
    { root: "DataManager", members: ["renderLimits"], reason: "internal-handle", kind: BY_DESIGN },
    ...coveredBy("Node", { "layout.pin": ["pin"], "layout.unpin": ["unpin"] }),
    {
        root: "Node",
        members: [
            "parentGraph",
            "opts",
            "mesh",
            "label",
            "tooltip",
            "dragHandler",
            "dragging",
            "pinOnDrag",
            "size",
            "shapeType",
            "update",
            "setMeshPosition",
            "updateStyle",
            "applySessionPaint",
            "dispose",
            "setRenderState",
            "setSelected",
            "showTooltip",
            "hideTooltip",
        ],
        reason: "internal-handle",
        kind: BY_DESIGN,
    },
    {
        root: "Edge",
        members: [
            "parentGraph",
            "opts",
            "dstNode",
            "srcNode",
            "mesh",
            "arrowCap",
            "arrowTailCap",
            "arrowMesh",
            "arrowTailMesh",
            "ray",
            "label",
            "arrowHeadText",
            "arrowTailText",
            "parallelRank",
            "parallelCount",
            "invalidatePositionCache",
            "update",
            "updateStyle",
            "applySessionPaint",
            "dispose",
            "setRenderVisible",
            "setSelected",
            "transformEdgeMesh",
            "transformArrowCap",
        ],
        reason: "internal-handle",
        kind: BY_DESIGN,
    },
    {
        root: "LayoutManager",
        members: [
            "running",
            "setPaused",
            "setGraphContext",
            "updateStyles",
            "init",
            "dispose",
            "loadArrangement",
            "tookRowsOnly",
            "step",
            "stepBatch",
            "takeFrameHold",
            "updatePositions",
            "publishOrReport",
            "answered",
            "onRest",
            "restoring",
            "replacing",
            "graphWritesWaiting",
            "setScopeSource",
            "releaseDetachedScope",
            "clustersChanged",
            "followView",
        ],
        reason: "internal-handle",
        kind: BY_DESIGN,
    },
    {
        root: "RenderManager",
        members: [
            "engine",
            "scene",
            "camera",
            "graphRoot",
            "init",
            "dispose",
            "startRenderLoop",
            "stopRenderLoop",
            "holdFrames",
            "requestFrame",
            "applyBackground",
        ],
        reason: "internal-handle",
        kind: BY_DESIGN,
    },
    {
        root: "ElementPositions",
        members: [
            "view",
            "grow",
            "remap",
            "setPinned",
            "pinnedView",
            "moved",
            "write",
            "fillUnplaced",
            "owe",
            "forgive",
            "settle",
        ],
        reason: "internal-handle",
        kind: BY_DESIGN,
    },
    {
        root: "LayoutEngine",
        members: [
            "init",
            "step",
            "updatePositions",
            "dispose",
            "publishPositions",
            "loadArrangement",
            "setHoldMask",
            "wakeForResize",
            "wakeForClusters",
            "wakeForLift",
        ],
        reason: "internal-handle",
        kind: BY_DESIGN,
    },
    {
        root: "NodeDragHandler",
        members: ["onDragStart", "onDragUpdate", "onDragEnd", "setPositionDirect", "select", "dispose"],
        reason: "internal-handle",
        kind: BY_DESIGN,
    },
    {
        root: "AlgorithmManager",
        members: ["runAlgorithmsFromTemplate", "runAlgorithm"],
        reason: "covered-by",
        by: "run_algorithm.run",
        kind: BY_DESIGN,
    },
    {
        root: "AlgorithmManager",
        members: ["init", "dispose", "execute", "runLegacy"],
        reason: "internal-handle",
        kind: BY_DESIGN,
    },
    {
        root: "DefaultGraphContext",
        members: ["getConfig", "updateConfig", "setRunning"],
        reason: "internal-handle",
        kind: BY_DESIGN,
    },
    { root: "GraphContext", members: ["getConfig", "setRunning"], reason: "internal-handle", kind: BY_DESIGN },
    ...[
        "UpdateManager",
        "StatsManager",
        "SelectionManager",
        "EventManager",
        "MeshCache",
        "CameraController",
        "XRSessionManager",
        "CameraManager",
        "AccelerationController",
        "OperationQueueManager",
        "StylePainter",
        "InputManager",
        "RichTextLabel",
        "PatternedLineMesh",
        "EdgeLineBatch",
        "ArrowCap",
        "MockDeviceInputSystem",
        "LifecycleManager",
        "LabelDeclutter",
        "Manager",
    ].map((root): Exclusion => ({ root, reason: "internal-handle", kind: BY_DESIGN })),

    // The assistant itself.
    ...["ApiKeyManager", "VoiceInputAdapter", "LlmProvider", "SchemaManager"].map((root): Exclusion => ({
        root,
        reason: "assistant-config",
        kind: BY_DESIGN,
    })),
    {
        root: "AiManager",
        members: [
            "init",
            "registerCommand",
            "execute",
            "setApiKey",
            "onStatusChange",
            "cancel",
            "retry",
            "resolveAiApproval",
            "answerQuestion",
            "talk",
            "stopSpeech",
            "endLive",
            "getVoiceSupport",
            "openConversation",
            "newConversation",
            "deleteConversation",
            "renameConversation",
            "clearHistory",
            "dispose",
        ],
        reason: "assistant-config",
        kind: BY_DESIGN,
    },
    {
        root: "AiController",
        members: [
            "execute",
            "resolveAiApproval",
            "answerQuestion",
            "openConversation",
            "newConversation",
            "deleteConversation",
            "renameConversation",
            "clearHistory",
            "clearLastError",
            "onStatusChange",
            "cancel",
            "dispose",
        ],
        reason: "assistant-config",
        kind: BY_DESIGN,
    },
    {
        root: "CommandRegistry",
        members: ["register", "unregister", "clear"],
        reason: "assistant-config",
        kind: BY_DESIGN,
    },
    { root: "GraphCommand", members: ["execute"], reason: "mechanism", kind: BY_DESIGN },
];
