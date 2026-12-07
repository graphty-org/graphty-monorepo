/**
 * @file Every element state a `state` selector reads, and which elements can be in it.
 */

import type { ElementState } from "./types";

/** One element state: its name, and whether nodes, edges or both can be in it. */
export interface ElementStateDescriptor {
    /** The state, as a `{ match: "state" }` selector or a `state` rule leaf names it. */
    readonly state: ElementState;
    /** The elements that can be in it: no edge is ever hovered or pinned. */
    readonly sides: readonly ("node" | "edge")[];
}

/**
 * Every element state, in a stable order. Build a state picker from this table instead of a
 * copied list, so a state the element gains appears without a change.
 * @example
 * ```ts
 * import { ELEMENT_STATE_DESCRIPTORS } from "@graphty/graphty-element/catalog";
 * const edgeStates = ELEMENT_STATE_DESCRIPTORS.filter((each) => each.sides.includes("edge"));
 * ```
 * @since 3.40.0
 */
export const ELEMENT_STATE_DESCRIPTORS: readonly ElementStateDescriptor[] = Object.freeze([
    { state: "selected", sides: ["node", "edge"] },
    { state: "hovered", sides: ["node"] },
    { state: "ghosted", sides: ["node", "edge"] },
    { state: "filteredOut", sides: ["node", "edge"] },
    { state: "outsideWindow", sides: ["node", "edge"] },
    { state: "pinned", sides: ["node"] },
    { state: "peeked", sides: ["node", "edge"] },
]);

/** Every element state's name, for a check or a refusal that lists what was allowed. */
export const ELEMENT_STATES: readonly ElementState[] = ELEMENT_STATE_DESCRIPTORS.map((each) => each.state);
