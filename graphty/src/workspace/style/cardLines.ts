import { labelTemplateRow } from "@graphty/graphty-element/schema";
import type { GraphSession } from "@graphty/graphty-element/session";

import { sourceName } from "./row";

/**
 * What a card shows first, and how many rows follow: "name +2".
 * @param session - the element's session.
 * @param lines - the card's lines.
 * @returns the words.
 */
export function cardSummary(session: GraphSession, lines: readonly string[]): string {
    const first = lines.map(labelTemplateRow).find((row) => row !== null);
    const name = first === undefined ? (lines[0] ?? "Empty") : (sourceName(session, { by: first.path }) ?? first.path);
    return lines.length > 1 ? `${name} +${String(lines.length - 1)}` : name;
}
