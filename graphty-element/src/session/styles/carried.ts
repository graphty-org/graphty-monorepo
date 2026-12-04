/**
 * @file The palettes and label looks a session holds because a saved file carried them.
 *
 * A save file must open the same way on any later build, so it carries every palette and label
 * look its layers name, built-ins included, and a reader resolves a name against what the file
 * carried before its own catalog (design/architecture/self-contained-save-files.md). A palette the
 * reading build no longer ships, or ships with other colors, paints the colors the file was saved
 * with.
 *
 * The session holds them beside its scales, in the one registry the stack checks a layer against
 * and the repaint paints from, so a layer is never accepted against a palette the repaint cannot
 * find. Nothing here reaches Babylon.js, Lit or the DOM.
 */

import { sha256HexSync } from "@graphty/graph-io";

import { labelLook, type LabelLookDescriptor } from "../../catalog/label-looks";
import type { LabelStyle } from "../../catalog/label-style";
import { paletteDescriptor } from "../../catalog/palettes";
import type { LayerSpec, PaletteDescriptor, SavedPalette, StyleDocumentFont } from "../../catalog/types";
import { GraphtyError } from "../../errors";

/** What a session holds because a file carried it, by id. */
export interface CarriedLooks {
    readonly palettes: Map<string, PaletteDescriptor>;
    readonly labelLooks: Map<string, LabelLookDescriptor>;
    /**
     * A palette the project saved (`styles.savePalette`), by id, read from the stack as it stands
     * now so undo and redo reach it; set by the styles API.
     */
    saved?: (id: string) => PaletteDescriptor | undefined;
}

/**
 * The refusal a malformed carried entry gets.
 * @param message - What is wrong.
 * @param details - The entry's id.
 * @returns The error.
 */
function badCommand(message: string, details: Readonly<Record<string, unknown>>): GraphtyError {
    return new GraphtyError({ code: "E_BAD_COMMAND", message, source: "style", details });
}

/** The carried parts of a style document. */
export interface CarriedDocument {
    readonly palettes?: readonly PaletteDescriptor[];
    readonly labelLooks?: readonly LabelLookDescriptor[];
    readonly fonts?: readonly StyleDocumentFont[];
}

const FONT_FORMATS: ReadonlySet<unknown> = new Set(["ttf", "otf", "woff", "woff2"]);

/**
 * Refuse a font entry that is not shaped like one: a family, a 64-digit digest, a format, a byte
 * count and base64 of that many bytes.
 * @param font - The entry, as data off a disk or a journal.
 * @param family - The family the entry must carry, when it is held under one.
 * @throws `E_BAD_COMMAND` naming the family.
 */
export function checkFontEntry(font: unknown, family?: unknown): void {
    const entry = (font ?? {}) as Partial<Record<keyof StyleDocumentFont, unknown>>;
    const ok =
        typeof entry.family === "string" &&
        entry.family.trim() !== "" &&
        (family === undefined || family === entry.family) &&
        typeof entry.sha256 === "string" &&
        /^[0-9a-f]{64}$/.test(entry.sha256) &&
        FONT_FORMATS.has(entry.format) &&
        Number.isSafeInteger(entry.byteLength) &&
        (entry.byteLength as number) > 0 &&
        typeof entry.data === "string" &&
        entry.data.length === 4 * Math.ceil((entry.byteLength as number) / 3);
    if (!ok) {
        throw badCommand("A font is a family, a sha256, a format, a byteLength and its bytes as base64.", {
            family: typeof entry.family === "string" ? entry.family : null,
        });
    }
}

/**
 * The bytes a font entry carries, when they hash to its digest.
 * @param font - A well-formed entry ({@link checkFontEntry}).
 * @returns The bytes, or null when the data is not base64 of bytes with that digest.
 */
export function fontEntryBytes(font: StyleDocumentFont): Uint8Array | null {
    let binary: string;
    try {
        binary = atob(font.data);
    } catch {
        return null;
    }

    const bytes = Uint8Array.from(binary, (char) => char.codePointAt(0) ?? 0);
    return bytes.length === font.byteLength && sha256HexSync(bytes) === font.sha256 ? bytes : null;
}

/**
 * An empty holding.
 * @returns Nothing carried yet.
 */
export function createCarriedLooks(): CarriedLooks {
    return { palettes: new Map(), labelLooks: new Map() };
}

/**
 * A palette by name: the carried one, else the catalog's (built-in or registered).
 * @param carried - What the session holds.
 * @param id - The palette name.
 * @returns The descriptor, or undefined.
 */
export function resolvePalette(carried: CarriedLooks, id: string): PaletteDescriptor | undefined {
    return carried.saved?.(id) ?? carried.palettes.get(id) ?? paletteDescriptor(id);
}

/** Each saved palette's descriptor, so it is one object for as long as the palette is. */
const described = new WeakMap<SavedPalette, PaletteDescriptor>();

/**
 * A saved palette as the catalog lists it and a binding resolves it.
 * @param palette - The saved palette.
 * @returns Its descriptor.
 */
export function savedPaletteDescriptor(palette: SavedPalette): PaletteDescriptor {
    const kept = described.get(palette);
    if (kept !== undefined) {
        return kept;
    }

    const descriptor: PaletteDescriptor = Object.freeze({
        id: palette.id,
        plainName: palette.name,
        kind: palette.kind,
        colors: palette.colors,
        capacity: palette.kind === "categorical" ? palette.colors.length : null,
        colorblindSafe: Object.freeze([]),
    });
    described.set(palette, descriptor);
    return descriptor;
}

/**
 * A layer with the palettes it names renamed: a document's saved palette that took another id here.
 * @param spec - The layer.
 * @param renamed - Each palette's id in the document, to its id here.
 * @returns The layer, itself when it names none of them.
 */
export function withPalettesRenamed<T extends LayerSpec>(spec: T, renamed: ReadonlyMap<string, string>): T {
    const encode = spec.encode as Record<string, unknown> | undefined;
    if (renamed.size === 0 || encode === undefined) {
        return spec;
    }

    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [channel, binding] of Object.entries(encode)) {
        const named = (binding as { palette?: unknown } | undefined)?.palette;
        const to = typeof named === "string" ? renamed.get(named) : undefined;
        next[channel] = to === undefined ? binding : { ...(binding as object), palette: to };
        changed ||= to !== undefined;
    }

    return changed ? { ...spec, encode: next } : spec;
}

/**
 * A label look by name: the carried one, else the catalog's.
 * @param carried - What the session holds.
 * @param id - The look name.
 * @returns The descriptor, or undefined.
 */
export function resolveLabelLook(carried: CarriedLooks, id: string): LabelLookDescriptor | undefined {
    return carried.labelLooks.get(id) ?? labelLook(id);
}

const expanded = new WeakMap<LabelStyle, { readonly look: LabelLookDescriptor; readonly full: LabelStyle }>();

/**
 * A label style with its look's fields filled in beneath its own: what the repaint stacks. A style
 * with no look, or a look nothing holds, comes back as it is.
 * @param style - A label style a layer writes.
 * @param carried - What the session holds.
 * @returns The style the layer paints.
 */
export function withLabelLook(style: LabelStyle, carried: CarriedLooks): LabelStyle {
    const look = style.look === undefined ? undefined : resolveLabelLook(carried, style.look);
    if (look === undefined) {
        return style;
    }

    const cached = expanded.get(style);
    if (cached?.look === look) {
        return cached.full;
    }

    const full: Record<string, unknown> = { ...look.style };
    for (const [field, value] of Object.entries(style)) {
        if (value !== undefined) {
            full[field] = value;
        }
    }

    expanded.set(style, { look, full: full });
    return full;
}

/**
 * Add the name one `set` value gives under a key, when its channel ends as given.
 * @param channel - The channel.
 * @param value - Its value.
 * @param ending - How the channel's name ends.
 * @param key - The key that names a look or a palette.
 * @param into - Where the name is added.
 */
function namedIn(channel: string, value: unknown, ending: string, key: string, into: Set<string>): void {
    const name = channel.endsWith(ending) ? (value as Record<string, unknown> | null)?.[key] : undefined;
    if (typeof name === "string") {
        into.add(name);
    }
}

/**
 * The palette and label look names these layers use.
 * @param specs - The layers.
 * @returns The names, each in the order first named.
 */
function namedLooks(specs: readonly LayerSpec[]): { palettes: Set<string>; labelLooks: Set<string> } {
    const palettes = new Set<string>();
    const labelLooks = new Set<string>();
    for (const spec of specs) {
        for (const binding of Object.values(spec.encode ?? {})) {
            if (binding !== undefined && "by" in binding && binding.palette !== undefined) {
                palettes.add(String(binding.palette));
            }
        }

        for (const [channel, value] of Object.entries(spec.set ?? {})) {
            // A label style names its look; a pie's, chart's or record's data spec names its palette as a binding does.
            namedIn(channel, value, "Style", "look", labelLooks);
            namedIn(channel, value, "Data", "palette", palettes);
        }
    }

    return { palettes, labelLooks };
}

/**
 * What a document of these layers carries: every palette and label look they name, built-ins
 * included, as this session resolves them.
 * @param specs - The layers being written out.
 * @param carried - What the session holds.
 * @returns The descriptors, each list empty when nothing is named.
 */
export function carriedFor(
    specs: readonly LayerSpec[],
    carried: CarriedLooks,
): { palettes: PaletteDescriptor[]; labelLooks: LabelLookDescriptor[] } {
    const named = namedLooks(specs);
    return {
        palettes: [...named.palettes].flatMap((id) => resolvePalette(carried, id) ?? []),
        labelLooks: [...named.labelLooks].flatMap((id) => resolveLabelLook(carried, id) ?? []),
    };
}

/**
 * Refuse a carried palette or label look that is not well formed: it is data off a disk.
 * @param document - The carried parts.
 * @throws `E_BAD_COMMAND` naming the first bad entry.
 */
export function checkCarried(document: CarriedDocument): void {
    const kinds: ReadonlySet<unknown> = new Set(["sequential", "diverging", "categorical"]);
    for (const palette of document.palettes ?? []) {
        const { id, colors, kind } = palette as { id?: unknown; colors?: unknown; kind?: unknown };
        const colorList =
            Array.isArray(colors) && colors.length > 0 && colors.every((each) => typeof each === "string");
        if (typeof id !== "string" || !colorList || !kinds.has(kind)) {
            throw badCommand("A style document carries a palette that is not an id, a kind and a list of colors.", {
                palette: typeof id === "string" ? id : null,
            });
        }
    }

    for (const look of document.labelLooks ?? []) {
        const { id, style } = look as { id?: unknown; style?: unknown };
        if (typeof id !== "string" || typeof style !== "object" || style === null || Array.isArray(style)) {
            throw badCommand("A style document carries a label look that is not an id and a style.", {
                look: typeof id === "string" ? id : null,
            });
        }
    }

    checkCarriedFonts(document);
}

/**
 * Refuse a carried font that is not well formed, or whose bytes do not hash to its digest.
 * @param document - The carried parts.
 * @throws `E_BAD_COMMAND` for a malformed entry, `E_BAD_DOCUMENT` for a digest that does not match.
 */
function checkCarriedFonts(document: CarriedDocument): void {
    const { fonts } = document;
    if (fonts !== undefined && !Array.isArray(fonts)) {
        throw badCommand("A style document's fonts are a list.", { family: null });
    }

    for (const font of document.fonts ?? []) {
        checkFontEntry(font);
        if (fontEntryBytes(font) === null) {
            throw new GraphtyError({
                code: "E_BAD_DOCUMENT",
                message: "A style document carries a font whose bytes do not hash to its sha256.",
                source: "style",
                details: { family: font.family },
            });
        }
    }
}

/**
 * Hold what a document carries, so its layers resolve against it.
 *
 * A held entry nothing in the stack names any more is let go first, so a file opened after another
 * reads its own palettes, or the catalog's, never the earlier file's. An id the session already
 * holds keeps what it holds, so applying a style file never repaints a layer already in the stack.
 * @param carried - What the session holds.
 * @param document - The carried parts.
 * @param stack - The layers in the stack now.
 * @returns A function that puts the holding back as it was, for a refused apply.
 */
export function holdCarried(carried: CarriedLooks, document: CarriedDocument, stack: readonly LayerSpec[]): () => void {
    const before = { palettes: new Map(carried.palettes), labelLooks: new Map(carried.labelLooks) };
    const named = namedLooks(stack);
    for (const id of carried.palettes.keys()) {
        if (!named.palettes.has(id)) {
            carried.palettes.delete(id);
        }
    }

    for (const id of carried.labelLooks.keys()) {
        if (!named.labelLooks.has(id)) {
            carried.labelLooks.delete(id);
        }
    }

    // ponytail: an id the stack already resolves through the catalog takes the document's entry, so
    // a style file applied onto a project with other colors under that id repaints its layers; rename
    // on collision, as shaders do, if that ever matters.
    for (const palette of document.palettes ?? []) {
        if (!carried.palettes.has(palette.id)) {
            carried.palettes.set(palette.id, Object.freeze({ ...palette }));
        }
    }

    for (const look of document.labelLooks ?? []) {
        if (!carried.labelLooks.has(look.id)) {
            carried.labelLooks.set(look.id, Object.freeze({ ...look }));
        }
    }

    return () => {
        for (const key of ["palettes", "labelLooks"] as const) {
            const map = carried[key] as Map<string, unknown>;
            map.clear();
            for (const [id, entry] of before[key]) {
                map.set(id, entry);
            }
        }
    };
}
