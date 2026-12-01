/**
 * The palettes a reader saves in the project (graphty-element's `styles.savePalette`), as a color
 * binding offers them: listed after the element's own palettes, and picked by writing their colors
 * into the binding's own `colors`.
 */

import type { GraphSession } from "@graphty/graphty-element/session";

import type { LayerBinding } from "./row";

/** The prefix a saved palette's option value carries, so it never meets a catalog palette's id. */
const SAVED = "saved:";

/** What the "+" that saves a palette and its pop-over are called. */
export const NEW_PALETTE = "New palette";

/**
 * The saved palettes as options of a palette list.
 * @param session - the element's session
 * @returns each palette's value, name and colors
 */
export function savedOptions(session: GraphSession): { value: string; label: string; colors: readonly string[] }[] {
    return session.styles.savedPalettes().map((palette) => ({
        value: `${SAVED}${palette.id}`,
        label: palette.name,
        colors: palette.colors,
    }));
}

/**
 * The palette a binding shows as picked: a saved palette whose colors it carries, else the
 * catalog palette it names.
 * @param session - the element's session
 * @param binding - the binding
 * @returns the option value, or undefined when it names none
 */
export function pickedPalette(session: GraphSession, binding: LayerBinding): string | undefined {
    if (binding.colors === undefined) {
        return binding.palette;
    }
    const written = binding.colors.join().toLowerCase();
    const saved = session.styles.savedPalettes().find((palette) => palette.colors.join() === written);
    return saved === undefined ? undefined : `${SAVED}${saved.id}`;
}

/**
 * The change a picked option makes: a saved palette's colors become the binding's own, and a
 * catalog palette replaces any colors of its own.
 * @param session - the element's session
 * @param value - the option picked, or undefined for a reset
 * @returns the change
 */
export function paletteChange(session: GraphSession, value: string | undefined): Partial<LayerBinding> {
    if (value?.startsWith(SAVED) === true) {
        const id = value.slice(SAVED.length);
        const saved = session.styles.savedPalettes().find((palette) => palette.id === id);
        return { palette: undefined, colors: saved === undefined ? undefined : [...saved.colors] };
    }
    return { palette: value, colors: undefined };
}

/**
 * The colors a binding paints with now: its own, else its palette's (or the one in force).
 * @param session - the element's session
 * @param binding - the binding
 * @param inForce - the palette it paints with when it names none
 * @returns the colors, lowest first
 */
export function colorsInForce(
    session: GraphSession,
    binding: LayerBinding,
    inForce: string | undefined,
): readonly string[] {
    if (binding.colors !== undefined) {
        return binding.colors;
    }
    const id = binding.palette ?? inForce;
    return session.catalog.palettes().find((palette) => palette.id === id)?.colors ?? ["#ffffff", "#000000"];
}
