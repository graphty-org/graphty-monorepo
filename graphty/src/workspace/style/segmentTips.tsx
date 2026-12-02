import { Tooltip, VisuallyHidden } from "@mantine/core";
import React from "react";

import { GLYPHS } from "../glyphs";
import { segmentGlyphs, type SegmentOption } from "./segmentGlyphs";

/**
 * A word segment's label: its word, with a hover tooltip of its long words, else of the word itself (figma-spec 5.2,
 * "Tooltip per option").
 * @param name - its word.
 * @param tip - its long words.
 * @returns the label.
 */
export function tippedWord(name: string, tip?: string): React.ReactNode {
    return (
        <Tooltip label={tip ?? name}>
            <span>{name}</span>
        </Tooltip>
    );
}

/**
 * A segmented control's options with each word label tipped.
 * @param data - each option's value and word.
 * @returns the options, labels tipped.
 */
export function tippedSegments<T extends string>(
    data: readonly { value: T; label: string }[],
): { value: T; label: React.ReactNode }[] {
    return data.map((option) => ({ value: option.value, label: tippedWord(option.label) }));
}

/**
 * An icon segment's label: its icon, its word as its tooltip (or why it is dimmed) and to a screen reader.
 * @param name - its word.
 * @param glyph - its icon.
 * @param tip - its tooltip, when not its word.
 * @returns the label.
 */
export function iconSegment(name: string, glyph: keyof typeof GLYPHS, tip?: string): React.ReactNode {
    const Glyph = GLYPHS[glyph];
    return (
        <Tooltip label={tip ?? name}>
            <span style={{ display: "inline-flex" }}>
                <Glyph size={14} aria-hidden />
                <VisuallyHidden>{name}</VisuallyHidden>
            </span>
        </Tooltip>
    );
}

/**
 * Grouped buttons' labels: icons when every option has one ({@link segmentGlyphs}), else words, each tipped.
 * @param options - each option's word, its own icon, and its tooltip.
 * @param tabs - whether they are a tab strip's.
 * @returns each label.
 */
export function segmentLabels(
    options: readonly (SegmentOption & { readonly tip?: string })[],
    tabs: boolean,
): React.ReactNode[] {
    const glyphs = segmentGlyphs(options, tabs);
    return options.map((option, at) => {
        const glyph = glyphs?.[at];
        return glyph === undefined ? tippedWord(option.name, option.tip) : iconSegment(option.name, glyph, option.tip);
    });
}
