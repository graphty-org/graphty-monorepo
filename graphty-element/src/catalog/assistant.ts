/**
 * @file What graphty-element's assistant offers a model, as plain data: its tools and their
 * actions, the kinds of thing its `catalog` tool finds, and the codes its tool results carry. An
 * application that renders a transcript, or names the tools in its own words, reads these; the
 * assistant's own tools are generated to match them (`test/ai/tools/manifest.test.ts`).
 */

/** The kinds of thing the assistant's `catalog` tool finds. */
export const CATALOG_KINDS = Object.freeze([
    "algorithm",
    "layout",
    "format",
    "palette",
    "scale",
    "channel",
    "camera",
    "setting",
    "tool",
] as const);

/** One kind of thing the assistant's `catalog` tool finds. */
export type CatalogKind = (typeof CATALOG_KINDS)[number];

/** A set of tools a model is offered: every core tool, or a handful for a small model. */
export type AssistantToolProfile = "standard" | "small";

/** One built-in assistant tool. */
export interface AssistantToolDescriptor {
    /**
     * The name a model calls it by. A consumer command registered under the same name is offered
     * to the model as `app_<name>` instead.
     */
    readonly name: string;
    /** The default name an application may show for it. */
    readonly plainName: string;
    /**
     * Offered on every turn of a profile that offers it (`true`), or once a `catalog` result
     * names it.
     */
    readonly core: boolean;
    /**
     * The profiles that offer it directly. The small profile reaches every other tool through
     * `call`. Empty for a tool the assistant's loop offers when a setting switches it on.
     */
    readonly profiles: readonly AssistantToolProfile[];
    /** Its actions, the values of its `action` field. OPEN LIST: actions may be added in a minor release. */
    readonly actions: readonly string[];
}

/** Both profiles. */
const BOTH: readonly AssistantToolProfile[] = Object.freeze(["standard", "small"]);

/** The standard profile only. */
const STANDARD: readonly AssistantToolProfile[] = Object.freeze(["standard"]);

/**
 * Every built-in assistant tool. OPEN LIST: tools may be added in a minor release; a consumer
 * command that already uses a new tool's name keeps working, offered to the model as
 * `app_<name>`. `call` exists only in the small-model profile, where it reaches every other tool.
 */
export const ASSISTANT_TOOLS: readonly AssistantToolDescriptor[] = Object.freeze([
    { name: "catalog", plainName: "Catalog", core: true, profiles: BOTH, actions: ["search", "describe"] },
    {
        name: "query",
        plainName: "Query data",
        core: true,
        profiles: BOTH,
        actions: [
            "overview",
            "nodes",
            "edges",
            "node",
            "neighbors",
            "find",
            "attributes",
            "histogram",
            "statistics",
            "distances",
            "count",
        ],
    },
    {
        name: "select",
        plainName: "Select",
        core: true,
        profiles: STANDARD,
        actions: ["set", "add", "remove", "clear", "neighborhood", "save_as_set"],
    },
    { name: "run_algorithm", plainName: "Run an algorithm", core: true, profiles: STANDARD, actions: ["run"] },
    {
        name: "results",
        plainName: "Algorithm results",
        core: true,
        profiles: STANDARD,
        actions: ["list", "summary", "top", "histogram", "page", "rerun", "cancel", "remove", "move"],
    },
    {
        name: "style",
        plainName: "Style",
        core: true,
        profiles: STANDARD,
        actions: [
            "add",
            "update",
            "get",
            "remove",
            "move",
            "encode",
            "apply_suggestion",
            "highlight",
            "hide_value",
            "clear_mine",
            "list",
            "legend",
            "explain",
        ],
    },
    {
        name: "filter",
        plainName: "Filter",
        core: true,
        profiles: STANDARD,
        actions: ["show_only", "hide", "clear", "range", "keep_neighbors", "context"],
    },
    {
        name: "layout",
        plainName: "Layout",
        core: true,
        profiles: STANDARD,
        actions: ["set", "scope", "pin", "unpin", "set_positions"],
    },
    {
        name: "view",
        plainName: "View",
        core: true,
        profiles: STANDARD,
        actions: ["dimension", "camera", "zoom_to", "fit", "save", "restore", "remove_saved", "rename", "list_saved"],
    },
    {
        name: "tour",
        plainName: "Camera tours",
        core: false,
        profiles: STANDARD,
        actions: ["list", "save", "play"],
    },
    {
        name: "hidden",
        plainName: "Hidden nodes",
        core: false,
        profiles: STANDARD,
        actions: ["hide", "show"],
    },
    {
        name: "edit_data",
        plainName: "Edit data",
        core: true,
        profiles: STANDARD,
        actions: [
            "add_nodes",
            "add_edges",
            "update_nodes",
            "update_edges",
            "remove_nodes",
            "remove_edges",
            "expand",
            "delete_all",
        ],
    },
    { name: "undo", plainName: "Undo", core: true, profiles: BOTH, actions: ["undo", "redo", "recent"] },
    {
        name: "sets",
        plainName: "Sets",
        core: false,
        profiles: STANDARD,
        actions: [
            "create",
            "create_from",
            "path",
            "combine",
            "rename",
            "redefine",
            "add_members",
            "remove_members",
            "remove",
            "restore",
            "list",
            "get",
            "containing",
            "offers",
        ],
    },
    {
        name: "notes",
        plainName: "Notes",
        core: false,
        profiles: STANDARD,
        actions: ["add", "update", "remove", "list", "get"],
    },
    {
        name: "import_data",
        plainName: "Import data",
        core: false,
        profiles: STANDARD,
        actions: ["import", "rename_source", "last_import"],
    },
    { name: "export_graph", plainName: "Export", core: false, profiles: STANDARD, actions: ["export"] },
    {
        name: "project",
        plainName: "Project",
        core: false,
        profiles: STANDARD,
        actions: ["model_settings", "settings", "generate_background", "rename", "rename_run", "declare", "status"],
    },
    {
        name: "capture",
        plainName: "Capture",
        core: false,
        profiles: STANDARD,
        actions: ["screenshot", "animation", "cancel", "stop"],
    },
    {
        name: "immersive",
        plainName: "VR and AR",
        core: false,
        profiles: STANDARD,
        actions: ["enter", "exit", "support"],
    },
    {
        name: "time",
        plainName: "Time",
        core: false,
        profiles: STANDARD,
        actions: ["status", "set_field", "settings", "window", "step", "seek", "play", "pause"],
    },
    {
        name: "conditions",
        plainName: "Filter conditions",
        core: false,
        profiles: STANDARD,
        actions: ["list", "add", "update", "remove", "clear", "move_step", "set_steps"],
    },
    {
        name: "columns",
        plainName: "Columns",
        core: false,
        profiles: STANDARD,
        actions: [
            "list",
            "values",
            "over_represented",
            "group_table",
            "collapse_group",
            "expand_group",
            "collapsed_groups",
            "preview_type",
            "rename",
            "set_type",
            "set_role",
            "compute",
            "score",
            "hide",
            "label_value",
        ],
    },
    {
        name: "sources",
        plainName: "Data sources",
        core: false,
        profiles: STANDARD,
        actions: ["list", "of", "remove", "generate", "load_dataset", "load_example", "expand", "collapse"],
    },
    {
        name: "issues",
        plainName: "Data issues",
        core: false,
        profiles: STANDARD,
        actions: ["list", "fix", "ignore", "merge_nodes"],
    },
    {
        name: "shaders",
        plainName: "Shaders",
        core: false,
        profiles: STANDARD,
        actions: ["list", "get", "check", "add", "replace", "remove"],
    },
    { name: "call", plainName: "Call a tool", core: true, profiles: ["small"], actions: [] },
    // The loop's own tools, offered by no profile: `delegate` when helpers are configured
    // (`agents`), `ask_reader` when questions are switched on (`questions: true`), `run_code` when
    // in-page code is (`tools: { inPageCode: true }`).
    { name: "delegate", plainName: "Delegate to a helper", core: true, profiles: [], actions: [] },
    { name: "ask_reader", plainName: "Ask the reader", core: true, profiles: [], actions: [] },
    { name: "run_code", plainName: "Run code", core: true, profiles: [], actions: [] },
]);

/**
 * The codes a tool result carries for the model, beside the session's own `E_*` codes and its
 * success codes. An application that shows a transcript words them itself. Each cause has one
 * code: a session failure that means one of these is reported as it (`E_BAD_SELECTOR` as
 * `AI_BAD_SELECTOR`, `E_UNKNOWN_ATTRIBUTE` as `AI_UNKNOWN_COLUMN`, `E_UNSUPPORTED` as
 * `AI_NOT_AVAILABLE`, `E_UNKNOWN_RUN` as `AI_UNKNOWN_RUN`, `E_OPTION_RANGE` as
 * `AI_ARG_OUT_OF_RANGE`). OPEN UNION: codes may be added in a minor release.
 */
export const AI_TOOL_CAUSE_CODES = Object.freeze([
    "AI_OK",
    "AI_UNKNOWN_ACTION",
    "AI_ARG_INVALID",
    "AI_ARG_OUT_OF_RANGE",
    "AI_UNKNOWN_ENTRY",
    "AI_UNKNOWN_NODE",
    "AI_UNKNOWN_EDGE",
    "AI_UNKNOWN_COLUMN",
    "AI_UNKNOWN_RUN",
    "AI_BAD_SELECTOR",
    "AI_EMPTY_MATCH",
    "AI_NOT_AVAILABLE",
    "AI_CONFIRM_REQUIRED",
    "AI_IMPORT_URL_REFUSED",
    "AI_UNDO_NOTHING",
    "AI_UNDO_NOT_ALONE",
    "AI_UNDO_NOT_MINE",
    "AI_UNDO_IN_MESSAGE",
    "AI_CURSOR_STALE",
    "AI_TOOL_NOT_RUN",
    "AI_UNKNOWN_TOOL",
    "AI_PAINTED_NOTHING",
] as const);

/** One code a tool result carries for the model. OPEN UNION. */
export type AiToolCauseCode = (typeof AI_TOOL_CAUSE_CODES)[number] | (string & {}); // the open-union idiom; keeps the known codes in autocomplete while accepting a session code
