/**
 * @file Rows: one entry of the style list that may paint nodes AND edges.
 *
 * A layer paints one kind, and `Layer.target` keeps saying which. A row that paints both kinds is
 * two layers, a node part and an edge part, sharing one selector and one id: the node part's id,
 * which both parts carry as `row`. The two parts sit next to each other in the stack, and
 * remove, move and the insertion places of the styles API treat the pair as one block, so the two
 * never drift apart and one undo step brings both back.
 *
 * A write to a row names a channel (`edge.width`) or a bare property (`color`), and goes to every
 * part whose kind has that channel: `color` paints both, `width` only the edges.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import type {
    Binding,
    ChannelValue,
    LayerId,
    LayerSpec,
    Path,
    RuleTree,
    Selector,
    StaticStyle,
} from "../../catalog/types";
import { GraphtyError } from "../../errors";
import { channelDescriptor } from "./channels";
import type { CompiledLayer, PathDirectory } from "./Layer";
import { ruleValuePath, type SelectorTarget } from "./predicate";
import { selectorRule } from "./selector";

/** What a row paints: nodes, edges, or both. */
export type RowTarget = SelectorTarget | "both";

/**
 * A row's literal values, keyed by a channel (`"edge.width"`) or by a bare property (`"color"`)
 * that reaches every part whose kind has `<kind>.<property>`.
 */
export type RowStyle = Readonly<Record<string, ChannelValue | undefined>>;

/** A row's bindings, keyed as {@link RowStyle} is. */
export type RowEncoding = Readonly<Record<string, Binding | undefined>>;

/** A row as `styles.addRow` takes it: a layer specification whose target may be `"both"`. */
export interface RowSpec extends Omit<LayerSpec, "target" | "set" | "encode" | "row"> {
    /** What it paints. `"both"` adds a node part and an edge part sharing the selector. */
    readonly target: RowTarget;
    /** Its literal values, routed to the parts whose kind has each channel. */
    readonly set?: RowStyle;
    /** Its bindings, routed the same way. */
    readonly encode?: RowEncoding;
}

/**
 * One write to every part of a row. `set` and `encode` merge one key deep into each part's own;
 * `undefined` clears a key. `name` and `enabled` (the row's eye) reach every part.
 */
export interface RowWrite {
    /**
     * What the row paints from now on: a missing part is added (sharing the row's name, rule and
     * eye, writing nothing until its first value) and a part no longer wanted is dropped, in the
     * same step as the rest of the write. The row keeps its id and its place.
     * @since 3.26.0
     */
    readonly target?: RowTarget;
    /** A new name for every part. */
    readonly name?: string;
    /** Whether every part paints. */
    readonly enabled?: boolean;
    /** Literal values, each to the parts whose kind has the channel. */
    readonly set?: RowStyle;
    /** Bindings, each to the parts whose kind has the channel. */
    readonly encode?: RowEncoding;
}

/** A row as the styles API reads it back. */
export interface RowParts {
    /** The row's id: its node part's id, or the one layer's id for a row of one kind. */
    readonly id: LayerId;
    /** The row's name, which every part carries. */
    readonly name: string;
    /** Whether it paints, which is every part's `enabled`. */
    readonly enabled: boolean;
    /** What it paints, from the parts it has. */
    readonly target: RowTarget;
    /** The layer painting its nodes, when it paints nodes. */
    readonly node?: LayerId;
    /** The layer painting its edges, when it paints edges. */
    readonly edge?: LayerId;
}

/**
 * The key a layer's row is known by.
 * @param entry - A layer in the stack.
 * @returns Its row id.
 */
function rowKey(entry: CompiledLayer): LayerId {
    return entry.layer.row ?? entry.layer.id;
}

/**
 * The parts of the row holding a layer, bottom first, as the stack holds them.
 * @param stack - The stack, bottom first.
 * @param id - Any part's id.
 * @returns The parts; empty when the stack holds no such layer.
 */
export function rowParts(stack: readonly CompiledLayer[], id: LayerId): CompiledLayer[] {
    const found = stack.find((entry) => entry.layer.id === id);
    if (found === undefined) {
        return [];
    }

    const key = rowKey(found);

    return stack.filter((entry) => rowKey(entry) === key);
}

/**
 * Read a row back.
 * @param parts - Its parts, from {@link rowParts}.
 * @returns The row, or undefined for no parts.
 */
export function rowOf(parts: readonly CompiledLayer[]): RowParts | undefined {
    const [first] = parts;
    if (first === undefined) {
        return undefined;
    }

    const node = parts.find((entry) => entry.layer.target === "node")?.layer.id;
    const edge = parts.find((entry) => entry.layer.target === "edge")?.layer.id;

    return Object.freeze({
        id: rowKey(first),
        name: first.layer.name,
        enabled: parts.every((entry) => entry.layer.enabled),
        target: node !== undefined && edge !== undefined ? "both" : first.layer.target,
        ...(node === undefined ? {} : { node }),
        ...(edge === undefined ? {} : { edge }),
    });
}

/**
 * Bare keys that name a line's property, never a node's, even where a node channel shares the
 * name: a row's `width` is how wide its lines are drawn. A node's extent is written in full,
 * `node.width`.
 */
const LINE_ONLY_KEYS: ReadonlySet<string> = new Set(["width"]);

/**
 * The keys of a row write that reach one kind, as that kind's channels.
 * @param keyed - The row's values or bindings.
 * @param kind - The part's kind.
 * @returns The channel-keyed entries for that part.
 */
function routed<T>(keyed: Readonly<Record<string, T>>, kind: SelectorTarget): Record<string, T> {
    const out: Record<string, T> = {};
    for (const [key, value] of Object.entries(keyed)) {
        if (kind === "node" && LINE_ONLY_KEYS.has(key)) {
            continue;
        }
        const channel = key.includes(".") ? key : `${kind}.${key}`;
        if (channel.startsWith(`${kind}.`) && channelDescriptor(channel) !== undefined) {
            out[channel] = value;
        }
    }

    return out;
}

/**
 * Refuse a write key that reaches no part of the row.
 * @param keyed - The row's values or bindings.
 * @param kinds - The row's kinds.
 * @param field - `set` or `encode`, for the refusal.
 * @throws A `GraphtyError` with `E_BAD_COMMAND`, reason `row-channel-unknown`.
 */
export function assertRouted(
    keyed: Readonly<Record<string, unknown>> | undefined,
    kinds: readonly SelectorTarget[],
    field: "set" | "encode",
): void {
    for (const key of Object.keys(keyed ?? {})) {
        if (!kinds.some((kind) => Object.keys(routed({ [key]: true }, kind)).length > 0)) {
            throw new GraphtyError({
                code: "E_BAD_COMMAND",
                message: `"${key}" is not a channel of the ${kinds.join(" or ")} this row paints.`,
                source: "style",
                details: { reason: "row-channel-unknown", field, key, kinds },
            });
        }
    }
}

/**
 * Merge one key deep, `undefined` clearing a key.
 * @param before - The part's own entries.
 * @param write - The routed write.
 * @returns The merged entries, or undefined when none remain.
 */
function merged<T>(
    before: Readonly<Record<string, T>> | undefined,
    write: Readonly<Record<string, T | undefined>>,
): Record<string, T> | undefined {
    const entries = Object.entries({ ...before, ...write }).filter(
        (entry): entry is [string, T] => entry[1] !== undefined,
    );

    return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

/**
 * The patch one part of a row takes from a row write.
 * @param part - The part's layer.
 * @param part.target - Its kind.
 * @param part.set - Its literal values.
 * @param part.encode - Its bindings.
 * @param write - The row write.
 * @returns The patch, or null when the write reaches nothing of this part.
 */
export function partPatch(
    part: { readonly target: SelectorTarget; readonly set?: StaticStyle; readonly encode?: LayerSpec["encode"] },
    write: RowWrite,
): Partial<LayerSpec> | null {
    const patch: { -readonly [K in keyof LayerSpec]?: LayerSpec[K] } = {};
    if (write.name !== undefined) {
        patch.name = write.name;
    }

    if (write.enabled !== undefined) {
        patch.enabled = write.enabled;
    }

    const set = routed(write.set ?? {}, part.target);
    if (Object.keys(set).length > 0) {
        patch.set = merged(part.set, set);
    }

    const encode = routed(write.encode ?? {}, part.target);
    if (Object.keys(encode).length > 0) {
        patch.encode = merged(part.encode, encode);
    }

    return Object.keys(patch).length === 0 ? null : patch;
}

/** The template id a default row's layers carry: data saved with the row, read by nothing that re-adds it. */
type StartingRowId =
    | "graphty:starting-everything"
    | typeof FILTERED_OUT_ROW_ID
    | "graphty:starting-selected"
    | "graphty:starting-hovered"
    | typeof PINNED_ROW_ID
    | typeof TIMELINE_HIDDEN_ROW_ID;

/** The template id the Filtered Out row carries. */
const FILTERED_OUT_ROW_ID = "graphty:filtered-out";

/** The template id the Pinned row carries. */
const PINNED_ROW_ID = "graphty:starting-pinned";

/**
 * The template id the Draft row carried while new projects under the source-steps experiment got
 * one. A project saved then still names it; nothing reads it differently from any other layer's
 * source, and the join preview is drawn by `styles.showDraft` now.
 */
export const LEGACY_DRAFT_ROW_ID = "graphty:source-draft";

/**
 * One default row: its template id (none for a row added since the ids stopped being written),
 * where it is pinned, and what it is written with.
 */
export interface StartingRow {
    readonly templateId?: StartingRowId;
    readonly pin: "top" | "bottom";
    readonly spec: RowSpec;
}

/** The template id the timeline's default row, Timeline Hidden, carries. */
const TIMELINE_HIDDEN_ROW_ID = "graphty:timeline-hidden";

/**
 * The template id the same row carried while it was called Ghost. A project saved then still
 * names it; nothing reads it differently from any other layer's source.
 */
export const LEGACY_GHOST_ROW_ID = "graphty:timeline-ghost";

/** How the Timeline Hidden row starts: not drawn at all, or drawn faint. */
export type TimelineHiddenLook = "hidden" | "ghost";

/**
 * The ghost look: gray at low opacity, so the elements outside the time window stay on screen as
 * context without reading as part of it.
 */
export const STARTING_GHOST_LOOK = {
    "node.color": "#9E9E9E",
    "node.opacity": 0.2,
    "edge.color": "#9E9E9E",
    "edge.opacity": 0.15,
} as const;

/**
 * The ring width for a halo scale: (scale - 1) / 2. A halo's ring is the node's drawn radius times
 * (scale - 1) wide, and a ring width (`node.outerBorderWidth`) is drawn at the node extent per unit
 * of size, so the ring reaches as far out as the halo only on a shape that extent across (the
 * default shape, 1.5 across); on a sphere or box 1 across the ring is half again as wide as the
 * halo's.
 * @param scale - The halo's size, as a multiple of the node's drawn radius.
 * @returns The ring width, never below 0, to a thousandth.
 */
function ringWidthOfScale(scale: number): number {
    return Math.max(0, Math.round((scale - 1) * 500) / 1000);
}

/**
 * The outline scale (`edge.outlineScale`, the line's widths across) for a selection band's scale: the band was
 * `scale` times twice the line's width across, whatever that width.
 * @param scale - The band's width, as a multiple of twice the line's width.
 * @returns The outline scale, never below 0.
 */
export function outlineScaleOfBand(scale: number): number {
    return Math.max(0, 2 * scale);
}

/**
 * What the Peeked row starts drawing on what `session.selection.peek` shows: a slate ring outside the node's
 * border and a slate outline along the edge, in no hue the data draws with, dark enough to read on the element's
 * light canvas.
 */
const STARTING_PEEK_LOOK = {
    "node.outerBorderColor": "#334155",
    "node.outerBorderWidth": ringWidthOfScale(1.6),
    "node.outerBorderOpacity": 1,
    "edge.outlineColor": "#334155",
    "edge.outlineScale": outlineScaleOfBand(2.5),
    "edge.outlineOpacity": 1,
} as const;

/**
 * The default rows a project starts with, as plain data written once: each is an ordinary row
 * selecting on a calculated value (`everything`, or the state `filteredOut`, `selected`,
 * `hovered`, `peeked`, `pinned`, `outsideWindow`), and nothing keeps it in step with a setting
 * afterwards.
 * @param look - What the rows are written with.
 * @param look.selection - The selection settings' node halo and edge band. Selected draws the
 *   halo as a ring outside the node's border (`node.outerBorder*`) of the same color, (scale - 1) / 2
 *   wide (see {@link ringWidthOfScale}), so a border a lower row gives the node stays in view and edges still stop
 *   where they did (the halo itself is drawn only by the selection settings).
 * @param look.selection.color - The halo's color.
 * @param look.selection.scale - The halo's size, as a multiple of the node's drawn radius.
 * @param look.selection.edgeColor - The selected edge's outline color.
 * @param look.selection.edgeScale - The selected edge's casing width, as a multiple of twice the line's width
 *   (see {@link outlineScaleOfBand}).
 * @param look.everything - The values Everything holds (the base look while `editableBase` is on).
 * @param look.pinned - The pinned settings' halo, which Pinned draws as a ring outside the node's
 *   border the same way; no Pinned row when absent.
 * @param look.pinned.color - The halo's color.
 * @param look.pinned.scale - The halo's size.
 * @param look.pinned.opacity - How solid the halo is.
 * @param look.hovered - The hovered settings' halo, which Hovered draws as a ring outside the node's border
 *   (`node.outerBorder*`), as Pinned does; Hovered writes nothing when absent.
 * @param look.hovered.color - The halo's color.
 * @param look.hovered.scale - The halo's size.
 * @param look.hovered.opacity - How solid the halo is.
 * @returns The rows, in the order they are added: Everything (pinned to the bottom), then Filtered
 *   Out (hides what the filters leave out; give it a faint look to ghost it instead), Pinned,
 *   Selected, Hovered and Peeked, each pinned to the top above the one before. Given `timelineHidden`
 *   instead, the timeline's one row, Timeline Hidden, pinned to the top: `"hidden"` sets
 *   `visible: false`; `"ghost"` draws what lies outside the time window gray and faint.
 */
export function startingRows(
    look:
        | {
              readonly selection: {
                  readonly color: string;
                  readonly scale: number;
                  readonly edgeColor: string;
                  readonly edgeScale: number;
              };
              readonly everything?: StaticStyle;
              readonly pinned?: { readonly color: string; readonly scale: number; readonly opacity: number };
              readonly hovered?: { readonly color: string; readonly scale: number; readonly opacity: number };
          }
        | { readonly timelineHidden: TimelineHiddenLook },
): readonly StartingRow[] {
    // The timeline's row alone, written once when a project with the starting rows first has a
    // time field.
    if ("timelineHidden" in look) {
        return [
            {
                templateId: TIMELINE_HIDDEN_ROW_ID,
                pin: "top",
                spec: {
                    name: "Timeline Hidden",
                    target: "both",
                    selector: { match: "state", state: "outsideWindow" },
                    // Ghost says it draws (visible: true), so what reads the look from the layers
                    // (`time.settings.outside`, a branches view) agrees with the row.
                    set:
                        look.timelineHidden === "ghost"
                            ? { ...STARTING_GHOST_LOOK, "node.visible": true, "edge.visible": true }
                            : { "node.visible": false, "edge.visible": false },
                    source: source(TIMELINE_HIDDEN_ROW_ID),
                },
            },
        ];
    }

    const { selection, pinned, hovered } = look;

    return [
        {
            templateId: "graphty:starting-everything",
            pin: "bottom",
            spec: {
                name: "Everything",
                target: "both",
                selector: { match: "everything" },
                ...(look.everything === undefined ? {} : { set: look.everything }),
                source: source("graphty:starting-everything"),
            },
        },
        {
            templateId: FILTERED_OUT_ROW_ID,
            pin: "top",
            spec: {
                name: "Filtered Out",
                target: "both",
                selector: { match: "state", state: "filteredOut" },
                set: { "node.visible": false, "edge.visible": false },
                source: source(FILTERED_OUT_ROW_ID),
            },
        },
        ...(pinned === undefined
            ? []
            : [
                  {
                      templateId: PINNED_ROW_ID,
                      pin: "top",
                      spec: {
                          name: "Pinned",
                          target: "node",
                          selector: { match: "state", state: "pinned" },
                          set: {
                              "node.outerBorderColor": pinned.color,
                              "node.outerBorderWidth": ringWidthOfScale(pinned.scale),
                              "node.outerBorderOpacity": pinned.opacity,
                          },
                          source: source(PINNED_ROW_ID),
                      },
                  } as const,
              ]),
        {
            templateId: "graphty:starting-selected",
            pin: "top",
            spec: {
                name: "Selected",
                target: "both",
                selector: { match: "state", state: "selected" },
                set: {
                    "node.outerBorderColor": selection.color,
                    "node.outerBorderWidth": ringWidthOfScale(selection.scale),
                    "node.outerBorderOpacity": 1,
                    "edge.outlineColor": selection.edgeColor,
                    "edge.outlineScale": outlineScaleOfBand(selection.edgeScale),
                    "edge.outlineOpacity": 1,
                },
                source: source("graphty:starting-selected"),
            },
        },
        {
            templateId: "graphty:starting-hovered",
            pin: "top",
            spec: {
                name: "Hovered",
                target: "node",
                selector: { match: "state", state: "hovered" },
                ...(hovered === undefined
                    ? {}
                    : {
                          set: {
                              "node.outerBorderColor": hovered.color,
                              "node.outerBorderWidth": ringWidthOfScale(hovered.scale),
                              "node.outerBorderOpacity": hovered.opacity,
                          },
                      }),
                source: source("graphty:starting-hovered"),
            },
        },
        {
            pin: "top",
            spec: {
                name: "Peeked",
                target: "both",
                selector: { match: "state", state: "peeked" },
                set: STARTING_PEEK_LOOK,
            },
        },
    ];
}

/**
 * A default row's source: its template id.
 * @param templateId - The id.
 * @returns The source.
 */
function source(templateId: StartingRowId): RowSpec["source"] {
    return { by: "template", templateId };
}

/** Rule leaves that always read nodes: their degree, component, neighborhood or isolation. */
const NODE_LEAVES: ReadonlySet<string> = new Set(["degree", "component", "neighborhood", "isolated"]);

/**
 * A rule with every leaf passed through a change.
 * @param rule - The rule.
 * @param change - The change to one leaf.
 * @returns The rule.
 */
function mapLeaves(rule: RuleTree, change: (leaf: RuleTree) => RuleTree): RuleTree {
    switch (rule.kind) {
        case "all":
        case "any":
            return { kind: rule.kind, of: rule.of.map((child) => mapLeaves(child, change)) };
        case "not":
            return { kind: "not", of: mapLeaves(rule.of, change) };
        default:
            return change(rule);
    }
}

/**
 * A row's rule, written for one kind, as it reads for the kinds the row paints from now on. A rule
 * that reads node values reaches edges as the edges touching those nodes; a rule that reads edge
 * values reaches nodes as the nodes at the ends of those edges. A rule that reads nothing
 * kind-specific (everything, a state, the id), or that the session cannot place, is kept.
 * @param selector - The rule as the row has it.
 * @param from - The kind it was written for.
 * @param wanted - The kinds the row paints from now on.
 * @param paths - Which kinds carry a value; absent, nothing is changed.
 * @returns The rule, the same object when it needs no change.
 */
export function retargetSelector(
    selector: Selector,
    from: SelectorTarget,
    wanted: readonly SelectorTarget[],
    paths: PathDirectory | undefined,
): Selector {
    const rule = selectorRule(selector);
    const to = wanted.find((kind) => kind !== from);
    if (rule === undefined || to === undefined || paths === undefined) {
        return selector;
    }

    const onlyOn = (path: Path | undefined, kind: SelectorTarget): boolean =>
        path !== undefined && paths.answers(path, kind) && !paths.answers(path, kind === "node" ? "edge" : "node");
    let changed = false;

    if (to === "edge") {
        mapLeaves(rule.where, (leaf) => {
            changed ||= NODE_LEAVES.has(leaf.kind) || onlyOn(ruleValuePath(leaf), "node");
            return leaf;
        });
        return changed ? { ...rule, edges: "incident" } : selector;
    }

    // ponytail: a threshold leaf on edge values has no "ends" reading and stays as it is.
    const where = mapLeaves(rule.where, (leaf) => {
        const ends =
            (leaf.kind === "range" || leaf.kind === "categories" || leaf.kind === "text") &&
            onlyOn(ruleValuePath(leaf), "edge");
        changed ||= ends;
        return ends ? { ...leaf, nodes: "ends" } : leaf;
    });
    return changed ? { ...rule, where } : selector;
}
