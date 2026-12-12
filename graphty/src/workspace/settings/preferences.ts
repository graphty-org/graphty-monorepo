/**
 * The reader's own preferences from Settings, kept in this browser: never in a project file,
 * never sent anywhere. Each read falls back to its default when storage is blocked or holds
 * something unknown.
 */

import { ACCELERATION_POLICIES, ACCELERATION_POLICY_DEFAULT } from "@graphty/graphty-element/session";

/** Number format (Settings > General). */
export const NUMBER_FORMAT = {
    key: "graphty.numberFormat.v1",
    values: ["system", "period", "comma", "space"],
    fallback: "system",
} as const;

/** Single-key shortcuts, WCAG 2.1.4 (Settings > Accessibility and input). */
export const SINGLE_KEY_SHORTCUTS = {
    key: "graphty.singleKeyShortcuts.v1",
    values: ["on", "off"],
    fallback: "on",
} as const;

/**
 * GPU acceleration (Settings > Performance): the policy written on the element's `acceleration`
 * attribute. The element applies it but never remembers it, so the app keeps the reader's word.
 */
export const ACCELERATION = {
    key: "graphty.acceleration.v1",
    values: ACCELERATION_POLICIES,
    fallback: ACCELERATION_POLICY_DEFAULT,
} as const;

/**
 * Import styles from files (Settings > General and the Data page): whether a
 * load draws a file's own colors, sizes and shapes as style layers.
 */
export const IMPORT_FILE_STYLES = {
    key: "graphty.importFileStyles.v1",
    values: ["on", "off"],
    fallback: "on",
} as const;

/**
 * Opening web addresses a project names (the "Don't ask again" of the question before a project
 * opens one): "ask" asks each time, "allow" opens them without asking. Written on the element as
 * `session.network.setPolicy`, which never remembers it, so the app keeps the reader's word.
 */
export const OPEN_PROJECT_URLS = {
    key: "graphty.openProjectUrls.v1",
    values: ["ask", "allow"],
    fallback: "ask",
} as const;

/**
 * Default timeline style (Settings > General): the look the
 * Timeline Hidden row starts with when a project's timeline first turns on, as graphty-element's
 * `timelineHiddenLook`. It never rewrites a row a project already has.
 */
export const TIMELINE_STYLE = {
    key: "graphty.timelineStyle.v1",
    values: ["hidden", "ghost"],
    fallback: "hidden",
} as const;

/**
 * Map layout automatically enables depth-independent size (Settings > General): while the map
 * layout is drawn, every node keeps one size on screen (graphty-element's `node.sizeSpace: "screen"`).
 */
export const MAP_DEPTH_INDEPENDENT_SIZE = {
    key: "graphty.mapDepthIndependentSize.v1",
    values: ["on", "off"],
    fallback: "on",
} as const;

/**
 * Whether one Style panel v2 section is collapsed, by kind and section id: the reader's own, kept in this browser
 * and never in a project, so it holds across layers and reloads.
 * @param kind - nodes or edges.
 * @param id - the section's id.
 * @returns the preference.
 */
export function styleSectionCollapsed(kind: string, id: string): Preference<"open" | "collapsed"> {
    return { key: `graphty.styleSectionCollapsed.v1:${kind}:${id}`, values: ["open", "collapsed"], fallback: "open" };
}

/**
 * Your name (Settings > General): written on each project's author setting, which graphty-element
 * stamps on every note added and never saves in a project file. Free text, so it is not a `Preference`.
 */
export const AUTHOR_KEY = "graphty.author.v1";

/**
 * Reads the reader's name.
 * @returns the name, or "" when none is kept or storage is blocked.
 */
export function readAuthor(): string {
    try {
        return localStorage.getItem(AUTHOR_KEY) ?? "";
    } catch {
        return "";
    }
}

/**
 * Keeps the reader's name; an empty or blank one removes it.
 * @param name - the name.
 */
export function writeAuthor(name: string): void {
    try {
        if (name.trim() === "") {
            localStorage.removeItem(AUTHOR_KEY);
        } else {
            localStorage.setItem(AUTHOR_KEY, name.trim());
        }
    } catch {
        // Storage blocked: the name holds for this page view only.
    }
}

/** One preference: where it is kept, what it may hold, and its default. */
interface Preference<T extends string> {
    readonly key: string;
    readonly values: readonly T[];
    readonly fallback: T;
}

/**
 * Reads a preference.
 * @param preference - the preference.
 * @returns its stored value, or its default.
 */
export function readPreference<T extends string>(preference: Preference<T>): T {
    try {
        const stored = localStorage.getItem(preference.key);
        return preference.values.find((value) => value === stored) ?? preference.fallback;
    } catch {
        return preference.fallback;
    }
}

/**
 * Keeps a preference.
 * @param preference - the preference.
 * @param value - the new value.
 */
export function writePreference<T extends string>(preference: Preference<T>, value: T): void {
    try {
        localStorage.setItem(preference.key, value);
    } catch {
        // Storage blocked: the choice holds for this page view only.
    }
}

/**
 * The load choice the import-styles preference stands for, as graphty-element's `LoadChoices.styles`.
 * @returns "file" when a load draws the file's styles, else "none".
 */
export function fileStylesChoice(): "file" | "none" {
    return readPreference(IMPORT_FILE_STYLES) === "on" ? "file" : "none";
}

/**
 * How the app draws a file's styles: at the spacing the file's own program lays it out at, so a file with no
 * positions shows its nodes as large beside the gaps as that program does (graphty-element's `lengths: "spacing"`),
 * and framed as that program frames it (`framing: "file"`: a sigma.js file fills the canvas as sigma.js fills it).
 * The columns holding each element's own style values are loaded hidden (`valueColumns: "hidden"`): they are how
 * the file draws, not data the reader brought, so the table, the pickers and the key leave them out.
 */
export const FILE_STYLE_OPTIONS = { lengths: "spacing", framing: "file", valueColumns: "hidden" } as const;

/**
 * Keeps the import-styles preference.
 * @param on - whether loads draw a file's styles.
 */
export function writeFileStylesChoice(on: boolean): void {
    writePreference(IMPORT_FILE_STYLES, on ? "on" : "off");
}

/**
 * "Don't ask again for this project": the sites the reader let each project open without asking,
 * by graphty-element's `session.project.id`. Kept in this browser, never in the project file, so
 * a copy of the project on another machine asks again.
 */
export const PROJECT_HOSTS_KEY = "graphty.projectHosts.v1";

/**
 * Reads every project's remembered sites.
 * @returns project id to host names; empty when storage is blocked or holds something unknown.
 */
function readAllProjectHosts(): Record<string, string[]> {
    try {
        const stored: unknown = JSON.parse(localStorage.getItem(PROJECT_HOSTS_KEY) ?? "{}");
        return typeof stored === "object" && stored !== null && !Array.isArray(stored)
            ? (stored as Record<string, string[]>)
            : {};
    } catch {
        return {};
    }
}

/**
 * The sites the reader let one project open without asking.
 * @param projectId - graphty-element's `session.project.id`.
 * @returns host names.
 */
export function readProjectHosts(projectId: string): readonly string[] {
    const hosts = readAllProjectHosts()[projectId];
    return Array.isArray(hosts) ? hosts.filter((host) => typeof host === "string") : [];
}

/**
 * Remembers that the reader let one project open a site without asking.
 * @param projectId - graphty-element's `session.project.id`.
 * @param host - the site's host name.
 */
export function rememberProjectHost(projectId: string, host: string): void {
    const all = readAllProjectHosts();
    all[projectId] = [...new Set([...readProjectHosts(projectId), host])];
    try {
        localStorage.setItem(PROJECT_HOSTS_KEY, JSON.stringify(all));
    } catch {
        // Storage blocked: the choice holds for this page view only.
    }
}

/**
 * How the reader arranged the workspace (the panel widths, whether the side panels are hidden,
 * the table dock's height and whether it is open, the legend switch), kept in this browser so the next visit opens the same way. Each
 * field names the workspace state field it restores and the type it must hold.
 */
export const WORKSPACE_LAYOUT = {
    key: "graphty.workspaceLayout.v1",
    fields: {
        leftWidth: "number",
        assistantWidth: "number",
        rightWidth: "number",
        dockHeight: "number",
        dockOpen: "boolean",
        panelsHidden: "boolean",
        legendShown: "boolean",
        legendAsked: "boolean",
    },
} as const;

/** The workspace arrangement kept in this browser: whichever fields it holds. */
export type WorkspaceLayout = {
    -readonly [K in keyof typeof WORKSPACE_LAYOUT.fields]?: (typeof WORKSPACE_LAYOUT.fields)[K] extends "number"
        ? number
        : boolean;
};

/**
 * Takes the layout fields out of any object, each only when it holds the type the field must.
 * @param from - a stored or a live state.
 * @returns the layout fields it holds.
 */
export function layoutOf(from: object): WorkspaceLayout {
    const { fields }: { readonly fields: Readonly<Record<string, string>> } = WORKSPACE_LAYOUT;
    return Object.fromEntries(
        Object.entries(from).filter(
            ([key, value]) => typeof value === fields[key] && (typeof value !== "number" || Number.isFinite(value)),
        ),
    );
}

/**
 * Reads the workspace arrangement the reader left on an earlier visit.
 * @returns the fields kept; empty when none are, or storage is blocked or holds something unknown.
 */
export function readWorkspaceLayout(): WorkspaceLayout {
    try {
        const stored: unknown = JSON.parse(localStorage.getItem(WORKSPACE_LAYOUT.key) ?? "{}");
        return typeof stored === "object" && stored !== null ? layoutOf(stored) : {};
    } catch {
        return {};
    }
}

/**
 * Keeps the workspace arrangement for the next visit.
 * @param layout - the fields to keep.
 */
export function writeWorkspaceLayout(layout: WorkspaceLayout): void {
    try {
        localStorage.setItem(WORKSPACE_LAYOUT.key, JSON.stringify(layout));
    } catch {
        // Storage blocked: the arrangement holds for this page view only.
    }
}
