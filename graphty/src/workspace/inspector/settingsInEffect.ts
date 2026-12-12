import type { GraphSession, GraphSettingKey } from "@graphty/graphty-element/session";

/** The graph settings this panel draws a row for, by the element's key, with each row's name. */
export const SHOWN_SETTINGS: Readonly<Partial<Record<GraphSettingKey, string>>> = {
    lighting: "Lighting",
    "node.sizeSpace": "Same size at any depth",
};

/** Graph settings v2 also draws Keep pictures upright, which graphty-element applies only in 3D. */
export const SHOWN_SETTINGS_V2: Readonly<Partial<Record<GraphSettingKey, string>>> = {
    ...SHOWN_SETTINGS,
    "node.upright": "Keep pictures upright",
};

/**
 * The settings this panel draws that change nothing in the current view, by the element's
 * `config.inEffect`: the app never decides on its own which view ignores a setting.
 * @param session - the element's session.
 * @param shown - the settings the panel draws, by key.
 * @returns the keys.
 */
export function settingsNotInEffect(
    session: GraphSession,
    shown: Readonly<Partial<Record<GraphSettingKey, string>>> = SHOWN_SETTINGS,
): GraphSettingKey[] {
    return (Object.keys(shown) as GraphSettingKey[]).filter((key) => !session.config.inEffect(key).inEffect);
}
