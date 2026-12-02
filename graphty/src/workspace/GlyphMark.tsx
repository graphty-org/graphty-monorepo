import { Tooltip } from "@mantine/core";
import React from "react";

import type { GLYPHS } from "./glyphs";

/**
 * A quiet mark in place of a text pill (owner, 2026-11-07: "text in pills ... is not minimalistic"):
 * one glyph, named by its tooltip and as one image for a screen reader.
 * @param props - Component props
 * @param props.name - what the mark says, its tooltip and its accessible name
 * @param props.glyph - its icon
 * @param props.className - a class for its box
 * @returns the mark
 */
export function GlyphMark({
    name,
    glyph: Glyph,
    className,
}: Readonly<{ name: string; glyph: (typeof GLYPHS)[keyof typeof GLYPHS]; className?: string }>): React.JSX.Element {
    return (
        <Tooltip label={name}>
            <span // eslint-disable-line jsx-a11y/prefer-tag-over-role -- a span holding an SVG glyph, named as one image; an img needs a source
                className={className}
                role="img"
                aria-label={name}
                style={{ display: "inline-flex", alignItems: "center" }}
            >
                <Glyph size={12} aria-hidden />
            </span>
        </Tooltip>
    );
}
