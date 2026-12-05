/**
 * Which icon each grouped button's option draws (owner, 2026-11-28: "add a rule that buttons must use icons"), and
 * whether grouped buttons are a tab strip's. Drawn by `segmentTips.tsx`.
 */

import React from "react";

import type { GLYPHS } from "../glyphs";

/**
 * The icon of each grouped button's option, by the word that names it (owner, 2026-11-28: "add a rule that buttons
 * must use icons"). A line's options are icons when every one has an icon (its own `glyph`, else this table's), each
 * named by its word in a tooltip and to a screen reader; a tab strip uses only its options' own glyphs, and shows its
 * words when any has none (design "Input rules": a strip is all icons or all words). A word means the same thing on
 * every line it is on, so it has one icon.
 */
export const WORD_GLYPHS: Readonly<Partial<Record<string, keyof typeof GLYPHS>>> = {
    On: "optOn",
    Off: "optOff",
    None: "optNone",
    Never: "optNone",
    "Leave as is": "optNone",
    "Leave out": "optNone",
    "Drop row": "delete",
    Auto: "optAuto",
    // Units: graph units, screen pixels, letter heights, the words, the box.
    Graph: "graph",
    Screen: "optScreen",
    Letter: "text",
    Text: "optWords",
    Words: "optWords",
    Box: "optBox",
    Circle: "optCircle",
    Font: "optWords",
    Size: "optSize",
    Ink: "optInk",
    Baseline: "optBaseline",
    Hanging: "optHanging",
    Middle: "optMiddle",
    Side: "optSide",
    // An edge's two ends.
    Target: "optToTarget",
    Source: "optFromSource",
    // A plate behind or over its node; a sticker's finish.
    Behind: "optBehind",
    Over: "optOver",
    Shiny: "optShiny",
    Holographic: "optHolographic",
    Band: "optBand",
    Solid: "optLineSolid",
    Double: "optLineDouble",
    Dash: "optLineDash",
    Dot: "optLineDot",
    Down: "pointDown",
    Across: "pointRight",
    Diagonal: "optDiagonal",
    Outside: "borderOutside",
    Inside: "borderInside",
    // Graph settings.
    Studio: "optStudio",
    Headlight: "optHeadlight",
    Matte: "optMatte",
    Flat: "optFlat",
    Smooth: "optSmooth",
    Unlit: "optUnlit",
    Drawn: "optDrawn",
    Centers: "optCenters",
    Canvas: "optCanvas",
    Atlas: "optAtlas",
    Color: "optColor",
    Sky: "optSky",
    // A link dialog's and a data row's lines.
    Other: "optOther",
    Shape: "optShape",
    Pattern: "optPattern",
    Extend: "optExtend",
    "One value": "optOneValue",
    In: "optIn",
    Out: "optOut",
    Both: "optBoth",
    Newest: "history",
    Now: "optNow",
    All: "optAll",
    "Top N": "optTop",
    Layer: "layer",
    Count: "optCount",
    Once: "optOneValue",
    "Equal share": "equalShares",
    Listed: "optListed",
    Largest: "optLargest",
    Value: "number",
    Name: "optName",
    Total: "optTotal",
    "Set max": "optSetMax",
    Percent: "optPercent",
    Each: "optListed",
    "Name part": "optSplit",
    Shared: "optShared",
    "Per node": "node",
    Set: "optSet",
    Table: "optTable",
    Points: "optPoints",
    Plain: "optBox",
    Lines: "optLines",
    Zebra: "optZebra",
    Raw: "number",
    Share: "optPercent",
    Rank: "optRank",
    Compact: "optCompact",
    Scientific: "optScientific",
    Date: "optDate",
    Relative: "history",
    Short: "optShort",
    Medium: "optMedium",
    Long: "optLong",
    Always: "optAlways",
    Gray: "optColor",
    Gap: "optGap",
    Zero: "optZero",
    Ring: "optRim",
    Unknown: "unknown",
    "Full slice": "optFullDisc",
    "Full band": "optBand",
};

/** Inside a pop-over's tab strip (design "Input rules"): its options are icons only where each has its own glyph. */
export const InTabStrip = React.createContext(false);

/** An option of a grouped-buttons line. */
export interface SegmentOption {
    readonly name: string;
    readonly glyph?: keyof typeof GLYPHS;
}

/**
 * The icon each option of a grouped-buttons line draws, or undefined when the line shows words: on a line every option
 * has one (its own, else `WORD_GLYPHS`'), in a tab strip only when each has its own.
 * @param options - the line's options.
 * @param tabs - whether the line is a tab strip.
 * @returns each option's icon, or undefined.
 */
export function segmentGlyphs(
    options: readonly SegmentOption[],
    tabs: boolean,
): readonly (keyof typeof GLYPHS)[] | undefined {
    const glyphs = options.map((option) => option.glyph ?? (tabs ? undefined : WORD_GLYPHS[option.name]));
    return glyphs.length > 0 && glyphs.every((glyph) => glyph !== undefined) ? glyphs : undefined;
}

/**
 * Whether the grouped buttons drawn here are a tab strip's.
 * @returns true inside a tab strip.
 */
export function useInTabStrip(): boolean {
    return React.useContext(InTabStrip);
}

/** Inside one half of a shared line (a pair's column, layout rule 3): its controls have one 72 px column. */
export const InHalfLine = React.createContext(false);

/** An icon segment's width (layout rule 10). */
const SEGMENT = 28;

/** The control area's width, and one column's (layout rule 3). */
const SHARE = { full: 152, half: 72 } as const;

/**
 * Layout rule 4: whether a line's icon segments fit their share, a column in half a line, else the control area; ones
 * that do not are a drop-down.
 * @param count - how many options.
 * @returns true when they fit.
 */
export function useSegmentsFit(count: number): boolean {
    const half = React.useContext(InHalfLine);
    return count * SEGMENT <= (half ? SHARE.half : SHARE.full);
}
