/**
 * @file The default look a new project is written with: one ordinary row, "Everything".
 *
 * There is no special layer (owner, 2026-11-05: "any layer may be deleted or modified in any way.
 * there are NO SPECIAL LAYER."). The look every node and edge has before anybody asks for anything
 * is data written once into the project, as a row of the style tree like any other: it can be
 * renamed, edited, moved, hidden, locked or deleted, it is saved with the project, and undo
 * treats it as it treats every row.
 */

import type { LayerId, LayerSpec, StaticStyle } from "../../catalog/types";
import { defaultEdgeStyle } from "../../config/EdgeStyle";
import { defaultNodeStyle } from "../../config/NodeStyle";
import type { TransactionScope } from "../types";
import { atStylePath, channelsFor } from "./channels";
import type { Layer } from "./Layer";
import type { RowSpec } from "./rows";

/**
 * Turn one of the element's default styles into the channels a layer writes.
 *
 * DERIVED RATHER THAN RESTATED: every channel declares where its value lands in a parsed style,
 * so the default row is read straight out of `defaultNodeStyle` and `defaultEdgeStyle` through
 * that table. A hand-written list would be a second copy of the defaults that nothing keeps in
 * step.
 *
 * A path that holds an object -- a label's whole rich-text block, a gradient -- is skipped rather
 * than written. Those channels carry a composite value that a default does not settle.
 * @param style - The element's default node or edge style.
 * @param target - Which half of the channel table to read.
 * @returns The literal values.
 */
function lookOf(style: unknown, target: "node" | "edge"): StaticStyle {
    const written: StaticStyle = {};

    for (const descriptor of channelsFor(target)) {
        // A channel the element draws nothing for has no default to state.
        if (descriptor.accepts === "nothing") {
            continue;
        }

        const value = atStylePath(style, descriptor.stylePath);

        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
            written[descriptor.channel] = value;
        }
    }

    return written;
}

/**
 * The row a new project's look starts from. Built per call rather than held as a constant:
 * `defaultNodeStyle` and `defaultEdgeStyle` are mutable exported objects.
 * @returns The row, as `styles.addRow` takes it.
 */
export function defaultLookRow(): RowSpec {
    return {
        name: "Everything",
        target: "both",
        selector: { match: "everything" },
        set: { ...lookOf(defaultNodeStyle, "node"), ...lookOf(defaultEdgeStyle, "edge") },
    };
}

/**
 * The layers that hold the base look: the bottom row of the stack, when every layer of it selects
 * everything. Which row that is follows from where it sits and what it selects, never from who
 * made it or what it is called, so every row is read the same way: a new project's default look
 * is the floor because it is the bottom everything row, and a reader's row in its place would be
 * too.
 * @param layers - The stack, bottom first.
 * @returns The floor's layer ids.
 */
export function floorLayerIds(layers: readonly Layer[]): ReadonlySet<LayerId> {
    const floor = new Set<LayerId>();
    const own = layers.filter((layer) => !layer.locked);
    const first = own[0];
    if (first === undefined) {
        return floor;
    }

    const row = first.row ?? first.id;
    for (const layer of own) {
        if ((layer.row ?? layer.id) !== row) {
            break;
        }

        if (layer.selector.match !== "everything") {
            return new Set();
        }

        floor.add(layer.id);
    }

    return floor;
}

/**
 * Give a project opened from a file written before the default look was a saved row (one whose
 * look carries no `defaultLookInLayers` mark) the default look it was drawn with then, at the
 * bottom of the stack. A look that already has a floor (a bottom row selecting everything, as the
 * graphty app's Everything row is) already holds its base look, and gets none.
 * @param tx - The open's transaction.
 * @param marked - Whether the file's look carried the mark.
 * @returns Settles once the row is added, or at once when none is.
 */
export async function restoreDefaultLook(tx: Pick<TransactionScope, "styles">, marked: boolean): Promise<void> {
    const layers = tx.styles.list();
    if (marked || floorLayerIds(layers).size > 0) {
        return;
    }

    const [first] = layers;
    await tx.styles.addRow(defaultLookRow(), first === undefined ? undefined : { below: first.id });
}

/**
 * Whether a document's layers start with a floor: a bottom row whose every part selects
 * everything. Read from the layers as written, before they have ids in a stack.
 * @param layers - The layers, bottom first.
 * @returns True when they do.
 */
export function specsHoldFloor(layers: readonly LayerSpec[]): boolean {
    const [bottom] = layers;
    if (bottom === undefined) {
        return false;
    }

    const row = layers.filter((spec, at) => at === 0 || (bottom.row !== undefined && spec.row === bottom.row));
    return row.every((spec) => spec.selector.match === "everything");
}
