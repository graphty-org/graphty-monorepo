/**
 * Default style (Settings > General): a style the reader keeps in this browser, added to every new
 * project before its data loads, so a sample, a file, a generated graph or a blank project starts
 * with it. A saved project keeps its own style, unless the reader also asks for the default style on
 * saved projects (`saved`), when it replaces the saved project's style once that project opens. The style is graphty-element's style section file (`project.save` with sections
 * `["style"]`), and it is added the way Open adds a style file (`project.open`).
 */

import type { GraphSession } from "@graphty/graphty-element/session";

/** Where the default style is kept. */
export const DEFAULT_STYLE_KEY = "graphty.defaultStyle.v1";

/**
 * The kept default style: the project it was taken from, the style section file's text, and whether
 * it also replaces the style of a saved project when one opens.
 */
export interface DefaultStyle {
    readonly name: string;
    readonly text: string;
    readonly saved?: boolean;
}

/**
 * Reads the default style.
 * @returns it, or null when none is kept, storage is blocked or it holds something unknown.
 */
export function readDefaultStyle(): DefaultStyle | null {
    try {
        const held = JSON.parse(localStorage.getItem(DEFAULT_STYLE_KEY) ?? "null") as Partial<DefaultStyle> | null;
        return typeof held?.name === "string" && typeof held.text === "string"
            ? { name: held.name, text: held.text, saved: held.saved === true }
            : null;
    } catch {
        return null;
    }
}

/**
 * Keeps a default style, or removes it.
 * @param style - the style, or null to remove it.
 * @returns false when the browser would not keep it (storage blocked or full).
 */
export function writeDefaultStyle(style: DefaultStyle | null): boolean {
    try {
        if (style === null) {
            localStorage.removeItem(DEFAULT_STYLE_KEY);
        } else {
            localStorage.setItem(DEFAULT_STYLE_KEY, JSON.stringify(style));
        }
        return true;
    } catch {
        return false;
    }
}

/**
 * Keeps the open project's style as the default style.
 * @param session - the open project's session.
 * @param name - the project's name.
 * @returns false when the browser would not keep it.
 */
export async function keepProjectStyle(session: GraphSession, name: string): Promise<boolean> {
    const { text } = await session.project.save({ format: 2, sections: ["style"], form: "section", markSaved: false });
    return writeDefaultStyle({ name, text, saved: readDefaultStyle()?.saved === true });
}

/**
 * Adds the default style, when one is kept, to a project's session, as Open adds a style file.
 * @param session - the project's session.
 * @param saved - true for a saved project that just opened: the style goes in only when the reader
 *     asked for it on saved projects too.
 * @returns when it is added.
 */
export async function addDefaultStyle(session: GraphSession, saved = false): Promise<void> {
    const style = readDefaultStyle();
    if (style === null || (saved && style.saved !== true)) {
        return;
    }
    await session.project.open(style.text, {
        sections: ["style"],
        styleMode: "replace",
        fileName: `${style.name}.graphty-style.json`,
    });
}
