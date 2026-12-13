/**
 * The boxes yEd draws a GML file's open groups in (`isGroup 1` nodes, their members naming them by `gid`): round their
 * members and their labels outside them (`yedGroupBounds`), with yEd's default insets, since GML stores none.
 */

import type { GraphSnapshot } from "@graphty/graph-format";

import { YED_OUTSIDE_DISTANCE, yedLabelHeight, yedLabelWidth } from "../../styles/canon/yed-label.js";
import { plainCell } from "../../styles/plan/resolve.js";
import { YED_GROUP_INSETS, type YedBox, yedGroupBounds, type YedGroupFrame } from "../graphml/yed-group-bounds.js";

/** A GML record as the importer keeps it. */
type Rec = Record<string, unknown>;

/**
 * A json cell of a node, as a record.
 * @param snapshot - the graph
 * @param name - the column
 * @param row - the node
 * @returns the record, or null
 */
function recordOf(snapshot: GraphSnapshot, name: string, row: number): Rec | null {
    const v = snapshot.nodes.has(name) ? plainCell(snapshot.nodes.value(name, row)) : undefined;
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Rec) : null;
}

/**
 * The labels of a node: its `LabelGraphics` records.
 * @param snapshot - the graph
 * @param row - the node
 * @returns the records
 */
function labelsOf(snapshot: GraphSnapshot, row: number): Rec[] {
    const raw = snapshot.nodes.has("LabelGraphics") ? plainCell(snapshot.nodes.value("LabelGraphics", row)) : null;
    return (Array.isArray(raw) ? raw : [raw]).filter(
        (l): l is Rec => typeof l === "object" && l !== null && !Array.isArray(l),
    );
}

/**
 * Where yEd puts a label outside its node, by `anchor`: across (-1 left, 1 right) and along (-1 above, 1 below).
 * A side label stands its model's distance out from that side, centered on it; a corner label that distance out to
 * the side alone, its box against the top or bottom (gml-synthetic-coverage's v61 `ne`, v62 `sw`).
 */
const OUTSIDE: ReadonlyMap<string, readonly [number, number]> = new Map([
    ["n", [0, -1]],
    ["s", [0, 1]],
    ["e", [1, 0]],
    ["w", [-1, 0]],
    ["ne", [1, -1]],
    ["nw", [-1, -1]],
    ["se", [1, 1]],
    ["sw", [-1, 1]],
]);

/**
 * Where a label's box starts along one axis, beside a node spanning lo..hi on it.
 * @param lo - the node's low side
 * @param hi - its high side
 * @param side - -1 before the node, 1 after it, 0 centered on it
 * @param size - the label's size on this axis
 * @param gap - how far out from the node it stands
 * @returns the label's low side
 */
function besideStart(lo: number, hi: number, side: number, size: number, gap: number): number {
    if (side === 0) {
        return (lo + hi - size) / 2;
    }
    return side < 0 ? lo - gap - size : hi + gap;
}

/**
 * A node's visible label outside it, by `anchor`, as yEd places it, or null for a label inside the node or with no
 * text. yEd's `sides` model has only the four sides and draws a corner anchor at the top, as the GML reader does.
 * @param box - the node's box
 * @param l - the label record
 * @returns the label's box, or null
 */
function outsideLabelBox(box: YedBox, l: Rec): YedBox | null {
    const anchor = String(l.anchor).trim().toLowerCase();
    const sides = typeof l.model === "string" && l.model.trim().toLowerCase() === "sides";
    const place = OUTSIDE.get(sides && anchor.length === 2 ? "n" : anchor);
    if (place === undefined || typeof l.text !== "string" || l.text === "" || Number(l.visible) === 0) {
        return null;
    }
    const size = Number(l.fontSize ?? 12) || 12;
    const [w, h] = [yedLabelWidth(l.text, size), yedLabelHeight(l.text, size)];
    const [across, along] = place;
    const left = besideStart(box[0], box[2], across, w, YED_OUTSIDE_DISTANCE);
    const top = besideStart(box[1], box[3], along, h, across === 0 ? YED_OUTSIDE_DISTANCE : 0);
    return [left, top, left + w, top + h];
}

/**
 * A node's box grown round its visible labels outside it, as yEd grows a group round its members' labels too. Labels
 * inside the node are left to the node's box.
 * @param box - the node's box
 * @param labels - its label records
 * @returns the grown box
 */
function withOutsideLabels(box: YedBox, labels: readonly Rec[]): YedBox {
    let [x0, y0, x1, y1] = box;
    for (const l of labels) {
        const b = outsideLabelBox(box, l);
        if (b !== null) {
            [x0, y0, x1, y1] = [Math.min(x0, b[0]), Math.min(y0, b[1]), Math.max(x1, b[2]), Math.max(y1, b[3])];
        }
    }
    return [x0, y0, x1, y1];
}

/**
 * The frame of a yEd GML group: yEd's default insets, and the height of its labels anchored inside its top
 * (`LabelGraphics` `anchor` `t`, `tl` or `tr`) and its bottom (`b`, `bl`, `br`).
 * @param snapshot - the graph
 * @param row - the node
 * @returns the frame, or null for a node that is not a group
 */
function gmlGroupFrame(snapshot: GraphSnapshot, row: number): YedGroupFrame | null {
    const flag = snapshot.nodes.has("isGroup") ? Number(snapshot.nodes.value("isGroup", row)) : 0;
    if (flag !== 1) {
        return null;
    }
    const labels = labelsOf(snapshot, row);
    const label = (anchors: readonly string[]): number =>
        Math.max(
            0,
            ...labels
                .filter((l) => anchors.includes(String(l.anchor)) && typeof l.text === "string" && l.text !== "")
                .map((l) => yedLabelHeight(String(l.text), Number(l.fontSize ?? 12) || 12)),
        );
    const inset = YED_GROUP_INSETS;
    return { insets: [inset, inset, inset, inset], top: label(["t", "tl", "tr"]), bottom: label(["b", "bl", "br"]) };
}

/**
 * The boxes yEd draws a GML file's open groups in, by node index: left, top, right and bottom, y down.
 * @param snapshot - the graph the GML importer read
 * @returns the boxes of the groups with members
 */
export function gmlGroupBounds(snapshot: GraphSnapshot): Map<number, YedBox> {
    if (!snapshot.nodes.has("isGroup")) {
        return new Map();
    }
    const position = snapshot.nodes.byRole("position");
    return yedGroupBounds(
        snapshot,
        (row) => {
            const g = recordOf(snapshot, "graphics", row);
            const v = position?.isSet(row) === true ? (position.value(row) as ArrayLike<number>) : null;
            const [w, h] = [Number(g?.w), Number(g?.h)];
            if (v === null || ![v[0], v[1], w, h].every(Number.isFinite)) {
                return null;
            }
            return withOutsideLabels([v[0] - w / 2, v[1] - h / 2, v[0] + w / 2, v[1] + h / 2], labelsOf(snapshot, row));
        },
        (row) => gmlGroupFrame(snapshot, row),
    );
}
