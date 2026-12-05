/**
 * Layout rule 8, two controls per line: draws a rubric's lines with each `beside` line (rubric.ts) sharing one line
 * with the line before it, in a `LinePair` (RubricLine.tsx, style.css `.ws-line-pair`).
 */

import React from "react";

import type { LineSpec } from "./rubric";
import { LinePair } from "./RubricLine";

/**
 * A line's React key among its siblings: its channel and name (a Unit line shares its number's channel).
 * @param line - the line.
 * @returns the key.
 */
export function lineKey(line: LineSpec): string {
    return `${line.channel}-${line.name ?? ""}`;
}

/**
 * Draws a rubric's lines, each line marked `beside` sharing one line with the line before it (rule 8). Pairs are
 * read from the rubric's order before `shown` drops a line, so a hidden partner leaves the other line whole and
 * never pairs it with a stranger.
 * @param lines - the lines, in order.
 * @param render - draws one line; `half` is true for a side of a shared line.
 * @param shown - whether a line is drawn at all.
 * @param keyOf - a line's React key (defaults to `lineKey`, for rubric lines).
 * @returns the lines and shared lines.
 */
export function pairedLines<L extends { readonly beside?: true }>(
    lines: readonly L[],
    render: (line: L, half: boolean) => React.ReactNode,
    shown: (line: L) => boolean = () => true,
    keyOf: (line: L) => string = (line) => lineKey(line as unknown as LineSpec),
): React.ReactNode[] {
    const drawn: React.ReactNode[] = [];
    for (let at = 0; at < lines.length; at++) {
        const line = lines[at];
        const next = lines.at(at + 1);
        if (next?.beside === true) {
            at++;
            const both = [line, next].filter((each) => shown(each));
            drawn.push(
                both.length === 2 ? (
                    <LinePair key={`pair-${keyOf(line)}`}>
                        {render(line, true)}
                        {render(next, true)}
                    </LinePair>
                ) : (
                    both.map((each) => render(each, false))
                ),
            );
        } else if (shown(line)) {
            drawn.push(render(line, false));
        }
    }
    return drawn;
}
