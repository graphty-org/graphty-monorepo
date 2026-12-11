/**
 * What a style layer can say about a label.
 *
 * ITS OWN FILE BECAUSE TWO THINGS GROW HERE AT ONCE. The channel vocabulary in `types.ts` gains
 * channels; this interface gains fields; and the two are edited for different reasons by
 * different people. Splitting them is what lets a label field be added without touching the
 * channel union.
 *
 * NAMED FOR WHAT A READER SEES, NOT FOR WHAT THE CANVAS DOES. The renderer's own schema,
 * `RichTextStyle`, is fifty-nine fields of canvas vocabulary -- `textOutlineJoin`, `billboardMode`,
 * `resolution`, `autoSize` -- grown over years of drawing code. Publishing that shape as the
 * channel's value type would make every one of those names permanent public API. So this is a
 * closed vocabulary of the things a reader can point at on screen, and `StylePainter.richTextOf`
 * translates it into the renderer's spelling in one place.
 *
 * WHAT IS NOT HERE IS DELIBERATE. A field belongs here when `RichTextLabel` really draws it. The
 * renderer's `maxWidth` and `wrap` did not, and were published on this interface anyway until
 * 2.0: a consumer could write them, the painter dropped them on the floor, and the only record
 * was a sentence in a channel caveat. They are gone rather than kept as a promise nothing keeps.
 */

import { DEFAULT_LABEL_GRADIENT_COLORS, defaultRichTextLabelStyle } from "../config/RichTextStyle";
import type { LabelLookId } from "./label-looks";
import type { Channel } from "./types";

/**
 * Where a label sits relative to the node or edge it belongs to: beyond a side or a corner of it, in its middle
 * (`center`), or inside a node against a side or in a corner (`inside-top`, `inside-top-right`, ...), as a group's
 * header label sits along its top. An edge's label has no inside: an `inside-` location draws it in the middle.
 */
export type LabelLocation =
    | "top"
    | "top-right"
    | "top-left"
    | "left"
    | "center"
    | "right"
    | "bottom"
    | "bottom-left"
    | "bottom-right"
    | "inside-top"
    | "inside-bottom"
    | "inside-left"
    | "inside-right"
    | "inside-top-left"
    | "inside-top-right"
    | "inside-bottom-left"
    | "inside-bottom-right"
    | "automatic";

/**
 * Where a {@link LabelLocation} puts a label, as a cell of a 3 x 3 grid around (or inside) what it
 * labels, so a control can draw the locations as a grid instead of a list: the row and column of
 * its cell, and whether it lies beyond the node's outline (`outside`), within it (`inside`), or is
 * the middle that is both (`center`). `"automatic"` has no cell: the element picks a place per label.
 * @since 3.58.0
 */
export interface LabelLocationPlace {
    readonly id: LabelLocation;
    /** Its cell's row, or undefined for `"automatic"`. */
    readonly row?: "top" | "middle" | "bottom";
    /** Its cell's column, or undefined for `"automatic"`. */
    readonly column?: "left" | "center" | "right";
    /** Which grids hold it: beyond the outline, within it, or both (the middle). Empty for `"automatic"`. */
    readonly places: readonly ("outside" | "inside")[];
}

/**
 * Every {@link LabelLocation}, as the cell it puts a label in: see {@link LabelLocationPlace}.
 * @since 3.58.0
 * @example
 * ```ts
 * import { LABEL_LOCATION_PLACES } from "@graphty/graphty-element/catalog";
 * LABEL_LOCATION_PLACES.find((place) => place.row === "top" && place.column === "right" && place.places.includes("inside"))?.id;
 * // "inside-top-right"
 * ```
 */
export const LABEL_LOCATION_PLACES: readonly LabelLocationPlace[] = Object.freeze([
    { id: "top-left", row: "top", column: "left", places: ["outside"] },
    { id: "top", row: "top", column: "center", places: ["outside"] },
    { id: "top-right", row: "top", column: "right", places: ["outside"] },
    { id: "left", row: "middle", column: "left", places: ["outside"] },
    { id: "center", row: "middle", column: "center", places: ["outside", "inside"] },
    { id: "right", row: "middle", column: "right", places: ["outside"] },
    { id: "bottom-left", row: "bottom", column: "left", places: ["outside"] },
    { id: "bottom", row: "bottom", column: "center", places: ["outside"] },
    { id: "bottom-right", row: "bottom", column: "right", places: ["outside"] },
    { id: "inside-top-left", row: "top", column: "left", places: ["inside"] },
    { id: "inside-top", row: "top", column: "center", places: ["inside"] },
    { id: "inside-top-right", row: "top", column: "right", places: ["inside"] },
    { id: "inside-left", row: "middle", column: "left", places: ["inside"] },
    { id: "inside-right", row: "middle", column: "right", places: ["inside"] },
    { id: "inside-bottom-left", row: "bottom", column: "left", places: ["inside"] },
    { id: "inside-bottom", row: "bottom", column: "center", places: ["inside"] },
    { id: "inside-bottom-right", row: "bottom", column: "right", places: ["inside"] },
    { id: "automatic", places: [] },
] satisfies LabelLocationPlace[]);

/**
 * Which labels {@link LabelStyle.declutter} keeps first where two would overlap: the node with more
 * edges (`"degree"`, as `layoutBehavior.labels.declutter` does), or the larger label and then the
 * larger node (`"size"`).
 */
export type LabelDeclutterOrder = "degree" | "size";

/** How the words inside a label are lined up. */
export type LabelTextAlign = "left" | "center" | "right";

/** The shape of the panel behind a label, when it is painted as a gradient rather than a color. */
export type LabelGradientType = "linear" | "radial";

/** Which way a label's background gradient runs. */
export type LabelGradientDirection = "vertical" | "horizontal" | "diagonal";

/** Which side of a label its speech-bubble pointer comes out of. */
export type LabelPointerDirection = "top" | "bottom" | "left" | "right" | "auto";

/** How a label moves, when it moves. */
export type LabelAnimation = "none" | "pulse" | "bounce" | "shake" | "glow" | "fill";

/** The badge drawn on a label, which replaces or decorates the words. */
export type LabelBadge =
    | "notification"
    | "label"
    | "label-success"
    | "label-warning"
    | "label-danger"
    | "count"
    | "icon"
    | "progress"
    | "dot";

/** Which side of a label's words its icon sits on. */
export type LabelIconPosition = "left" | "right";

/**
 * How a smart-overflow label shortens a count above its `maxNumber`: `"cap"` draws the maximum and
 * the suffix (`999+`); `"abbreviate"` draws the count in thousands, millions, billions or trillions,
 * rounded down (`1500` as `1k`, `2500000` as `2M`), and caps a count under 1000 as `"cap"` does.
 */
export type LabelOverflowMode = "cap" | "abbreviate";

/**
 * What a label's `sizePx` is measured in: `"world"` scales the label with the scene, so it grows
 * as the camera comes closer; `"screen"` keeps its letters `sizePx` CSS pixels tall at any zoom.
 */
export type LabelSizeMode = "world" | "screen";

/**
 * The id of the label `node.label` and `edge.label` draw, as an entry of `node.labels` or
 * `edge.labels` addresses it: an entry with this id restyles (or, with `off`, hides) that label.
 * @since 3.63.0
 */
export const MAIN_LABEL_ID = "label";

/**
 * The most further labels (beside `node.label`'s own) one element draws: a label list's entries past this many
 * are left undrawn, the first ones kept. An editor offering to add a label stops offering at this many.
 * @since 3.63.0
 */
export const LABEL_CAP = 8;

/**
 * One label of a node's or an edge's label list (`node.labels`, `edge.labels`), so an element can
 * carry several labels, each placed and styled on its own.
 *
 * Entries merge by `id`, layer over layer: a higher layer's entry sets the fields it names over the
 * entry with the same id beneath, field by field. `node.labelStyle` and the flat label channels
 * (`node.labelColor`, ...) are the base style of every entry; an entry's own `style` wins over
 * them. The entry with id {@link MAIN_LABEL_ID} is the label `node.label` draws. `styles.newLabelId`
 * gives an id no label on a layer's stack uses. At most 8 further labels are drawn per element.
 * @example
 * ```ts
 * session.styles.add({
 *     selector: "*",
 *     set: { "node.labels": [{ id: "top", text: "Top" }, { id: "bottom", text: "Bottom", style: { location: "bottom" } }] },
 * });
 * ```
 * @since 3.63.0
 */
export interface LabelEntry {
    /** The label's id, unique in one list; {@link MAIN_LABEL_ID} is `node.label`'s own. */
    readonly id: string;
    /** The words, as `node.label` takes them. Absent, the label draws the words `node.label` draws. */
    readonly text?: string;
    /**
     * How it is drawn, merged field by field over the base label style. With no `look` it draws in the base
     * style's look; a `look` of its own (`"default"` for plain text) leaves the base style's look out.
     */
    readonly style?: LabelStyle;
    /** True removes the label with this id the layers beneath give. */
    readonly off?: true;
    /**
     * The label's name, as the reader typed it; absent, an application names it from its look. The
     * element never draws it: it is kept, merged by id like `text`, saved and restored.
     * @since 3.68.0
     */
    readonly name?: string;
}

/** How a label is drawn. */
export interface LabelStyle {
    /**
     * A named look this label starts from, such as `"card"`: one of `LABEL_LOOKS`.
     *
     * The look's fields are painted as if this layer wrote them, and every other field here wins
     * over the look's. Write the look plus only the fields that differ from it;
     * `labelLookChanges` lists which those are.
     * @since 3.26.0
     */
    look?: LabelLookId;

    /**
     * Whether the label is drawn at all.
     *
     * Writing the words through `node.label` or `edge.label` switches a label on. Written
     * `false`, this switches one back OFF while leaving its text resolved -- which is how a layer
     * hides labels on part of a graph without taking the words away from the layers under it.
     *
     * Written `true` on `node.labelStyle` with no `node.label` anywhere in the stack, it switches
     * node labels on with the element's own words, which are each node's id. A layer that only
     * wants labels on never has to name an attribute to draw.
     */
    enabled?: boolean;

    /** The typeface, as a CSS font family. */
    font?: string;
    /**
     * How tall the letters are drawn on the label's own canvas; with `sizeMode: "screen"`, how
     * tall they are on screen, in CSS pixels.
     */
    sizePx?: number;
    /** What `sizePx` is measured in. The default, `"world"`, scales the label with the scene. */
    sizeMode?: LabelSizeMode;
    /**
     * How tall one line of the label is drawn in the scene, in the same units as a node's `size`:
     * `size: 1` beside a node of size 1 draws a line as tall as the node. Unset, a line is
     * `sizePx / 48` tall, so the letters' canvas size also sets their size in the scene. Set,
     * `sizePx` only sets how sharply the letters are drawn.
     */
    size?: number;
    /**
     * How tall the letters are drawn in the scene -- one font size, an em -- in the same units as a
     * node's `size`, whatever the font's own line height. Set, it decides the label's size in the
     * scene over `size`, and `sizePx` only sets how sharply the letters are drawn.
     */
    letterSize?: number;
    /** How heavy the letters are. */
    weight?: number | "normal" | "bold";
    /** The color of the letters. */
    color?: string;
    /** Whether the letters are drawn italic. */
    italic?: boolean;
    /**
     * Whether a line is drawn under the words, in their color, as long as each line of them.
     * @since 3.40.0
     */
    underline?: boolean;
    /**
     * Whether a line is drawn through the words, in the letters' color. A label drawn with it is painted
     * on its texture, never as glyphs.
     * @since 3.67.0
     */
    strikethrough?: boolean;
    /**
     * How wide one line may be drawn before its words wrap onto the next, in the units of `size`
     * (the scene's). Unset, a line is as long as its words.
     */
    wrapWidth?: number;
    /**
     * Whether a space after each word counts toward `wrapWidth`, the last word's too: a line keeps a
     * word only while the word and a space after it still fit, as Cytoscape desktop measures a line.
     * Unset or false, only the words count, as a browser wraps text.
     */
    wrapTrailingSpace?: boolean;
    /**
     * With `wrapTrailingSpace`, whether the last word of a line of the text is measured without a space after
     * it, as Cytoscape.js measures a line (the space after every other word still counts). Unset or false, the
     * last word's space counts too, as Cytoscape desktop measures one.
     */
    wrapSkipEndSpace?: boolean;
    /**
     * Whether a line is measured against `wrapWidth` without kerning between its letters, as Java measures
     * text (Cytoscape desktop). Unset or false, kerned, as the canvas draws text.
     */
    wrapUnkerned?: boolean;
    /**
     * Whether a line wider than `wrapWidth` is cut to fit, with an ellipsis after the letters kept, in place of
     * wrapping onto more lines (Cytoscape.js `text-wrap: ellipsis`). Unset or false, it wraps.
     */
    wrapEllipsis?: boolean;
    /**
     * Whether a line may break between any two letters, filling each line to `wrapWidth`, not only at the spaces
     * between words (Cytoscape.js `text-overflow-wrap: anywhere`). Unset or false, only at spaces.
     */
    wrapAnywhere?: boolean;
    /**
     * How many blanks one blank between two words counts as when a line is measured against `wrapWidth`; the
     * blank is still drawn once (vis-network counts three). Unset, one.
     */
    wrapSpaceCount?: number;
    /**
     * The most lines the label draws, a whole number from 1. A label with more lines -- its own, or
     * the ones `wrapWidth` breaks it into -- keeps the first ones and ends the last one kept in an
     * ellipsis. Unset, every line is drawn.
     * @since 3.38.0
     */
    maxLines?: number;
    /**
     * Whether the last line `maxLines` keeps runs on with the rest of its line, cut to `wrapWidth` with an ellipsis
     * after it ("Wrap" / "this t..."). False, the lines past `maxLines` are dropped as they are, with no ellipsis.
     * Unset, true.
     */
    maxLinesEllipsis?: boolean;
    /**
     * Whether a blank line before or between lines of words is drawn one line of the label's font tall, as a text
     * layout sets it (yEd draws "\nCS" two lines tall). Unset or false, a blank line takes no height. A blank line
     * after the last words takes none either way.
     */
    keepBlankLines?: boolean;
    /**
     * Where runs of different sizes in one line of label markup meet: their alphabetic baselines ("baseline"), their
     * hanging baselines, so their tops line up ("hanging", as vis-network draws a label below a node), or their middles
     * ("middle"). Unset, their alphabetic baselines.
     */
    runAlign?: "baseline" | "hanging" | "middle";
    /**
     * How far the label is turned, in degrees clockwise as the reader sees it, about its own center.
     * Unset or 0, it reads level.
     */
    rotation?: number;
    /** The gap between one line of text and the next, as a multiple of the font size. */
    lineHeight?: number;
    /**
     * What one line is as tall as, before `lineHeight` multiplies it: "font", its font's ascent plus descent; "size",
     * its font size, as CSS and Cytoscape.js measure a line (the letters reach past it); "glyphs", its letters' own
     * ink. Unset, "font".
     */
    lineBox?: "font" | "size" | "glyphs";
    /**
     * Where the border round the panel is drawn: "outside", all of it past the panel's edge; "center", centered on
     * that edge, as a canvas strokes a box (a double border's outer line; its inner line lies inside the panel). Unset, "outside".
     */
    borderAlign?: "outside" | "center";
    /**
     * How the border round the panel is drawn: "solid", one line; "double", the line drawn again inside it, one
     * line's width in. Unset, "solid".
     */
    borderStyle?: "solid" | "double";
    /**
     * The shape of the panel and its border: "rectangle" (rounded by `cornerRadius`), or "circle", a disc whose
     * diameter is the panel's shorter side, centered on it; "pill", half circles at its ends; "hexagon", ends that
     * come to a point. A pill's or a hexagon's ends reach past the words by half the panel's height on each side.
     * Unset, "rectangle".
     */
    backgroundShape?: "rectangle" | "circle" | "pill" | "hexagon";
    /**
     * The URL of a picture drawn in the label beside or behind its words, as yEd draws a label's icon. Its middle is
     * the words' middle moved by `imageOffsetX` and `imageOffsetY`; the label's canvas grows to hold it, the panel
     * behind the words does not. Unset, none.
     */
    image?: string;
    /** How wide `image` is drawn, in the label's units (its font size's). Unset, the font size. */
    imageWidth?: number;
    /** How tall `image` is drawn, in the label's units. Unset, the font size. */
    imageHeight?: number;
    /** How far right of the words' middle `image`'s middle is, in the label's units. Unset, 0. */
    imageOffsetX?: number;
    /** How far below the words' middle `image`'s middle is, in the label's units. Unset, 0. */
    imageOffsetY?: number;
    /**
     * The label is not drawn while its letters are drawn smaller than this many pixels on screen,
     * as a program that hides labels too small to read does. Decided again whenever the camera
     * moves. Unset or 0, the label is drawn at any size.
     */
    minScreenSize?: number;
    /**
     * Hides this node label where its words would overlap a label kept before it, the way
     * `layoutBehavior.labels.declutter` hides every node label, but for the labels this style
     * reaches only. The value says which label is kept first: a selected node's always, then
     * the node with more edges (`"degree"`) or the larger label and then the larger node
     * (`"size"`). Unset, only `layoutBehavior.labels.declutter` hides labels. Node labels only.
     */
    declutter?: LabelDeclutterOrder;
    /**
     * This node label is not drawn while its node is drawn smaller than this many pixels across on
     * screen (the smaller of its width and height), as sigma.js hides the label of a node drawn
     * under its `labelRenderedSizeThreshold`. Decided again whenever the camera moves. Unset or 0,
     * the node's size never hides its label. Node labels only.
     */
    minNodeScreenSize?: number;
    /**
     * How the lines are lined up against each other inside the label's box, and where the box's words sit in the band
     * of its target's width when `box` gives one: `"target-width"` lines them up inside a box as wide as the band,
     * `"words-in-target"` moves the box round its words to the band's side. Either way a one-line label moves. Unset,
     * `"center"`.
     */
    textAlign?: LabelTextAlign;

    /**
     * How opaque the words are, from 0 (not drawn) to 1, applied over their color's own alpha.
     * Unset, 1.
     */
    opacity?: number;

    /** The color of the panel behind the words. */
    background?: string;
    /**
     * How opaque that panel is, from 0 (not drawn) to 1, applied over its color's own alpha.
     * Unset, 1.
     */
    backgroundOpacity?: number;
    /** How much room there is between the words and the edge of that panel. */
    padding?: number;
    /**
     * How far the panel (its background and border) reaches past the words' line box on every
     * side, in pixels of the label drawn at its own size; 0 puts the border against the words.
     * Set, it replaces the margins and `padding`. Unset, they decide.
     */
    boxPadding?: number;
    /** How far the panel's corners are rounded. */
    cornerRadius?: number;
    /** How thick a border is drawn around the panel; zero draws none. */
    borderWidth?: number;
    /** The color of that border. */
    borderColor?: string;
    /**
     * How opaque that border is, from 0 (not drawn) to 1, applied over its color's own alpha.
     * Unset, 1.
     */
    borderOpacity?: number;
    /** Whether the panel is filled with a gradient rather than a single color. */
    gradient?: boolean;
    /** Whether that gradient runs in a line or out from the center. */
    gradientType?: LabelGradientType;
    /** The colors the gradient runs through, in order. */
    gradientColors?: readonly string[];
    /** Which way a linear gradient runs. */
    gradientDirection?: LabelGradientDirection;

    /** Where the label sits relative to its node or edge. */
    location?: LabelLocation;
    /** How far from the node or edge it sits, in world units. */
    attachOffset?: number;
    /**
     * How far the label is moved to the right of where `location` puts it, in the units of `size`
     * (the scene's). Unset, 0.
     */
    offsetX?: number;
    /** How far the label is moved down from where `location` puts it, in the units of `size`. Unset, 0. */
    offsetY?: number;
    /**
     * How far the label is moved to the right of where `location` and `offsetX` put it, as a
     * fraction of its own width: -0.5 puts its right edge where its middle was. Measured along the
     * label's own axes, turned by `rotation`, so a turned label turns about the point the shift
     * pins. Unset, 0.
     */
    shiftX?: number;
    /** How far the label is moved down, as a fraction of its own height; see `shiftX`. Unset, 0. */
    shiftY?: number;
    /**
     * What `shiftX` and `shiftY` are fractions of: `"box"`, the label's whole box, the margins round its words
     * included, or `"words"`, its words alone, so a shift of 0.5 puts the words' own left edge where their middle
     * was, as a program that anchors a label's text draws it (Pajek's `text-anchor: start`). Unset, `"box"`. A label style merges field by field, so a layer that sets only `shiftX` over
     * one that set `shiftOf` (a file's style layer does, for Pajek) keeps that layer's `shiftOf`.
     */
    shiftOf?: "box" | "words";
    /**
     * What a label outside its node (`location` `top`, `bottom`, `left`, `right` or a corner) is placed against the
     * node by: `"box"`, the label's whole box, the margins round its words included, or `"words"`, its words' own font
     * box, so the bottom of a top label's words sits on the node's outline, as Cytoscape.js draws it. Unset, `"box"`.
     */
    gapOf?: "box" | "words";
    /**
     * Whether a turned label outside its node (`rotation` with `location` `top`, `bottom`, `left`, `right` or a
     * corner) is turned first and placed against the node by the box it is drawn in, as yEd places one: a label at a
     * node's top right turned 90 degrees stands above the corner. Unset or false, it is placed unturned and then
     * turned about the point its shift pins, as Cytoscape and Pajek turn one.
     */
    turnFirst?: boolean;
    /**
     * What the label's box is sized to, and what becomes of a box larger than its target. `"words"`: the box is round
     * its words, and an `inside-*` label too large for its target is centered on that axis. `"words-at-side"`: the box
     * is round its words, and an `inside-*` label stays against the side it names however large it is, its far end
     * reaching past the target. `"target-width"`: as `"words-at-side"`, and the box is at least as wide as its target,
     * a band across it, with `textAlign` lining the words up inside it. `"words-in-target"`: the box is round its
     * words, as `"words"`, and `textAlign` moves it inside the band: Left puts its left side on the band's, Right its
     * right side on the band's, Center leaves it in the middle; its background and border stay round the words. The
     * band is as wide as the target: a node's width, or for an edge's text (its label, external label, tooltip or end
     * caption) six of the text's own line heights, centered where the text would be, whatever the line's length. A
     * label at a bare point keeps the box round its words. Unset, `"words"`.
     */
    box?: "words" | "words-at-side" | "target-width" | "words-in-target";
    /**
     * Whether the panel is kept inside the canvas. One that would cross an edge first moves to
     * the other side of its node (right to left, top to bottom), then is moved in if it still
     * does not fit. Off by default.
     */
    keepInView?: boolean;
    /** Empty space above the panel. */
    marginTop?: number;
    /** Empty space below the panel. */
    marginBottom?: number;
    /** Empty space to the left of the panel. */
    marginLeft?: number;
    /** Empty space to the right of the panel. */
    marginRight?: number;

    /** Whether a speech-bubble pointer comes out of the panel. */
    pointer?: boolean;
    /** Which side it comes out of. */
    pointerDirection?: LabelPointerDirection;
    /** How wide the pointer is where it meets the panel. */
    pointerWidth?: number;
    /** How far the pointer reaches away from the panel. */
    pointerHeight?: number;
    /** How far along that side the pointer sits, from the middle. */
    pointerOffset?: number;
    /** Whether the pointer's sides are drawn as curves rather than straight lines. */
    pointerCurve?: boolean;

    /** The color of an outline around each letter; writing one is what switches the outline on. */
    outline?: string;
    /** How thick that outline is drawn. */
    outlineWidth?: number;
    /**
     * How opaque that outline is, from 0 (not drawn) to 1, applied over its color's own alpha.
     * Unset, 1.
     */
    outlineOpacity?: number;
    /** Whether the letters cast a shadow. */
    shadow?: boolean;
    /** The color of that shadow. */
    shadowColor?: string;
    /** How far the shadow is blurred. */
    shadowBlur?: number;
    /** How far the shadow is thrown to the right. */
    shadowOffsetX?: number;
    /** How far the shadow is thrown downwards. */
    shadowOffsetY?: number;

    /**
     * Whether the panel casts a drop shadow. The label grows by the shadow's blur and offset, so
     * the shadow is never cut off; the panel stays where it was.
     */
    panelShadow?: boolean;
    /** The color of the panel's shadow. */
    panelShadowColor?: string;
    /** How far the panel's shadow is blurred, on the label's own canvas. */
    panelShadowBlur?: number;
    /** How far the panel's shadow is thrown to the right. */
    panelShadowOffsetX?: number;
    /** How far the panel's shadow is thrown downwards. */
    panelShadowOffsetY?: number;

    /** How the label moves. */
    animation?: LabelAnimation;
    /** How fast it moves, as a multiple of the animation's own speed. */
    animationSpeed?: number;

    /** Whether the label fades out as the camera moves away from it. */
    depthFade?: boolean;
    /** How close the camera has to be for the label to be drawn at full strength. */
    depthFadeNear?: number;
    /** How far away the camera has to be for the label to have faded out entirely. */
    depthFadeFar?: number;
    /**
     * Whether the label is drawn over the whole graph rather than sorted by depth with it.
     *
     * Off by default: a node or an edge nearer the camera passes in front of the label, as it
     * passes in front of any other node. On, nothing in the graph covers the label -- a name
     * behind a nearer sphere, or under a selected edge's band, stays whole.
     */
    onTop?: boolean;
    /**
     * Whether a click on a node's label counts as a click on that node.
     *
     * Off by default: the label takes the click and answers no node, so a click on a name
     * selects nothing and `elementAt` there returns nothing. On, a click, a hover, a drag and
     * `elementAt` on the label all answer the node it labels. An edge's label is not affected.
     * Unset on a node drawn only as text (shape "none" with no image and no glyph), it is on: the
     * words are the node.
     */
    pickable?: boolean;

    /** A badge drawn in place of, or beside, the words. */
    badge?: LabelBadge;
    /** A glyph drawn beside the words (the whole label of an icon badge with no words of its own). */
    icon?: string;
    /** Which side of the words that icon sits on. */
    iconPosition?: LabelIconPosition;
    /** How full a progress badge is drawn, from 0 to 1. */
    progress?: number;

    /**
     * Whether a number too large to show is shortened rather than drawn in full.
     *
     * With this on, a label reading a count above {@link LabelStyle.maxNumber} is shortened as
     * {@link LabelStyle.overflowMode} says: by default a count of 1000 or more is abbreviated (`1k`
     * rather than `1500`), and a smaller one is drawn as that maximum followed by
     * {@link LabelStyle.overflowSuffix} (`99+` rather than `150`).
     */
    smartOverflow?: boolean;
    /** The largest number drawn in full before the suffix takes over. */
    maxNumber?: number;
    /** What is drawn after a shortened number. */
    overflowSuffix?: string;
    /**
     * How a number above {@link LabelStyle.maxNumber} is shortened: `"abbreviate"` (the default)
     * draws `1500` as `1k`, `"cap"` draws `999+`. See {@link LabelOverflowMode}.
     */
    overflowMode?: LabelOverflowMode;

    /**
     * Whether the panel draws an x in its top-right corner, in the label's text color.
     *
     * A click on the x clears the selection, as a click on empty canvas does. A click anywhere
     * else on a label with this on does nothing: it does not reach the node or the background
     * behind the label. Off, a click on the label is a click on no node, as it always was.
     * @since 3.29.0
     */
    closeButton?: boolean;
}

/**
 * Every field {@link LabelStyle} publishes, as a list something can iterate.
 *
 * A SETTINGS PANEL AND A STORY CONTROL BOTH NEED THIS, and the only alternative is each of them
 * restating the field names -- which is how the Storybook controls came to offer seven fields
 * long after the vocabulary had more. The object below is `satisfies Record<keyof LabelStyle, 0>`
 * rather than a hand-written array, so adding a field to the interface without adding it here
 * fails to compile, and naming one that is not on the interface fails too.
 */
export const LABEL_STYLE_FIELDS: readonly (keyof LabelStyle)[] = Object.keys({
    look: 0,
    enabled: 0,
    font: 0,
    sizePx: 0,
    sizeMode: 0,
    size: 0,
    letterSize: 0,
    weight: 0,
    color: 0,
    italic: 0,
    underline: 0,
    strikethrough: 0,
    wrapWidth: 0,
    wrapTrailingSpace: 0,
    wrapSkipEndSpace: 0,
    wrapUnkerned: 0,
    wrapEllipsis: 0,
    wrapAnywhere: 0,
    wrapSpaceCount: 0,
    maxLines: 0,
    maxLinesEllipsis: 0,
    keepBlankLines: 0,
    runAlign: 0,
    rotation: 0,
    lineHeight: 0,
    lineBox: 0,
    borderAlign: 0,
    borderStyle: 0,
    backgroundShape: 0,
    image: 0,
    imageWidth: 0,
    imageHeight: 0,
    imageOffsetX: 0,
    imageOffsetY: 0,
    minScreenSize: 0,
    declutter: 0,
    minNodeScreenSize: 0,
    onTop: 0,
    textAlign: 0,
    opacity: 0,
    background: 0,
    backgroundOpacity: 0,
    padding: 0,
    boxPadding: 0,
    cornerRadius: 0,
    borderWidth: 0,
    borderColor: 0,
    borderOpacity: 0,
    gradient: 0,
    gradientType: 0,
    gradientColors: 0,
    gradientDirection: 0,
    location: 0,
    attachOffset: 0,
    offsetX: 0,
    offsetY: 0,
    shiftX: 0,
    shiftY: 0,
    shiftOf: 0,
    gapOf: 0,
    turnFirst: 0,
    box: 0,
    keepInView: 0,
    marginTop: 0,
    marginBottom: 0,
    marginLeft: 0,
    marginRight: 0,
    pointer: 0,
    pointerDirection: 0,
    pointerWidth: 0,
    pointerHeight: 0,
    pointerOffset: 0,
    pointerCurve: 0,
    outline: 0,
    outlineWidth: 0,
    outlineOpacity: 0,
    shadow: 0,
    shadowColor: 0,
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    panelShadow: 0,
    panelShadowColor: 0,
    panelShadowBlur: 0,
    panelShadowOffsetX: 0,
    panelShadowOffsetY: 0,
    animation: 0,
    animationSpeed: 0,
    depthFade: 0,
    depthFadeNear: 0,
    depthFadeFar: 0,
    pickable: 0,
    badge: 0,
    icon: 0,
    iconPosition: 0,
    progress: 0,
    smartOverflow: 0,
    maxNumber: 0,
    overflowSuffix: 0,
    overflowMode: 0,
    closeButton: 0,
} satisfies Record<keyof LabelStyle, 0>) as (keyof LabelStyle)[];

/**
 * Which rich-text key each label field is written to, where the only difference is the name.
 *
 * A TABLE RATHER THAN A LADDER OF IFS, because the ladder is what rotted. Each `if` had to be
 * written by hand, so the seven that existed when channels were introduced stayed seven while
 * `RichTextLabel` went on drawing margins, pointers, badges, shadows and depth fade that no
 * layer could ask for -- and seventeen stories were deleted rather than migrated because of it.
 * The fields that are NOT a plain rename are handled beneath this, and every one of them is
 * covered by a case in `test/session/styles/label-style.test.ts`.
 * @internal
 */
export const RICH_TEXT_KEYS = {
    enabled: "enabled",
    font: "font",
    sizePx: "fontSize",
    sizeMode: "sizeMode",
    size: "size",
    letterSize: "letterSize",
    underline: "underline",
    wrapWidth: "wrapWidth",
    wrapTrailingSpace: "wrapTrailingSpace",
    wrapSkipEndSpace: "wrapSkipEndSpace",
    wrapUnkerned: "wrapUnkerned",
    wrapEllipsis: "wrapEllipsis",
    wrapAnywhere: "wrapAnywhere",
    wrapSpaceCount: "wrapSpaceCount",
    maxLines: "maxLines",
    maxLinesEllipsis: "maxLinesEllipsis",
    keepBlankLines: "keepBlankLines",
    runAlign: "runAlign",
    rotation: "rotation",
    color: "textColor",
    strikethrough: "textStrikethrough",
    lineHeight: "lineHeight",
    lineBox: "lineBox",
    borderAlign: "borderAlign",
    borderStyle: "borderStyle",
    backgroundShape: "backgroundShape",
    image: "image",
    imageWidth: "imageWidth",
    imageHeight: "imageHeight",
    imageOffsetX: "imageOffsetX",
    imageOffsetY: "imageOffsetY",
    minScreenSize: "minScreenSize",
    minNodeScreenSize: "minNodeScreenSize",
    declutter: "declutter",
    onTop: "onTop",
    textAlign: "textAlign",
    opacity: "textOpacity",
    background: "backgroundColor",
    backgroundOpacity: "backgroundOpacity",
    padding: "backgroundPadding",
    boxPadding: "boxPadding",
    cornerRadius: "cornerRadius",
    borderWidth: "borderWidth",
    borderColor: "borderColor",
    borderOpacity: "borderOpacity",
    gradient: "backgroundGradient",
    gradientType: "backgroundGradientType",
    gradientDirection: "backgroundGradientDirection",
    location: "location",
    attachOffset: "attachOffset",
    offsetX: "offsetX",
    offsetY: "offsetY",
    shiftX: "shiftX",
    shiftY: "shiftY",
    shiftOf: "shiftOf",
    gapOf: "gapOf",
    turnFirst: "turnFirst",
    box: "box",
    keepInView: "keepInView",
    marginTop: "marginTop",
    marginBottom: "marginBottom",
    marginLeft: "marginLeft",
    marginRight: "marginRight",
    pointer: "pointer",
    pointerDirection: "pointerDirection",
    pointerWidth: "pointerWidth",
    pointerHeight: "pointerHeight",
    pointerOffset: "pointerOffset",
    pointerCurve: "pointerCurve",
    outlineWidth: "textOutlineWidth",
    outlineOpacity: "textOutlineOpacity",
    shadow: "textShadow",
    shadowColor: "textShadowColor",
    shadowBlur: "textShadowBlur",
    shadowOffsetX: "textShadowOffsetX",
    shadowOffsetY: "textShadowOffsetY",
    panelShadow: "panelShadow",
    panelShadowColor: "panelShadowColor",
    panelShadowBlur: "panelShadowBlur",
    panelShadowOffsetX: "panelShadowOffsetX",
    panelShadowOffsetY: "panelShadowOffsetY",
    animation: "animation",
    animationSpeed: "animationSpeed",
    depthFade: "depthFadeEnabled",
    depthFadeNear: "depthFadeNear",
    depthFadeFar: "depthFadeFar",
    badge: "badge",
    icon: "icon",
    iconPosition: "iconPosition",
    progress: "progress",
    smartOverflow: "smartOverflow",
    maxNumber: "maxNumber",
    overflowSuffix: "overflowSuffix",
    overflowMode: "overflowMode",
    closeButton: "closeButton",
    pickable: "pickable",
} as const satisfies Partial<Record<keyof LabelStyle, string>>;

/**
 * What a label draws for each field no layer and no look sets: the element's own defaults, in the
 * label vocabulary. `enabled` is left out (a label with words is drawn whatever its default), and
 * so are the fields whose absence draws nothing (`background`, `outline`, `badge`, `icon`,
 * `progress`).
 *
 * An application shows these where a field is not set, so the reader sees the value that is
 * drawn rather than the word "Default".
 * @since 3.26.0
 * @example
 * ```ts
 * import { LABEL_STYLE_DEFAULTS } from "@graphty/graphty-element/catalog";
 * LABEL_STYLE_DEFAULTS.font; // "Verdana, sans-serif"
 * LABEL_STYLE_DEFAULTS.marginTop; // 5
 * ```
 */
export const LABEL_STYLE_DEFAULTS: Readonly<LabelStyle> = Object.freeze({
    ...(Object.fromEntries(
        Object.entries(RICH_TEXT_KEYS).flatMap(([field, key]) => {
            const value: unknown = (defaultRichTextLabelStyle as Record<string, unknown>)[key];
            return field === "enabled" || value === undefined ? [] : [[field, value]];
        }),
    ) as LabelStyle),
    weight: defaultRichTextLabelStyle.fontWeight === "bold" ? "bold" : "normal",
    sizeMode: "world",
    onTop: defaultRichTextLabelStyle.onTop ?? false,
    pickable: defaultRichTextLabelStyle.pickable ?? false,
    // A label cut at maxLines ends its last line in an ellipsis unless this is false.
    maxLinesEllipsis: defaultRichTextLabelStyle.maxLinesEllipsis ?? true,
    gradientColors: DEFAULT_LABEL_GRADIENT_COLORS,
    // What the label draws while these are unset, as each field's own documentation says.
    opacity: 1,
    backgroundOpacity: 1,
    borderOpacity: 1,
    outlineOpacity: 1,
    offsetX: 0,
    offsetY: 0,
    shiftX: 0,
    shiftY: 0,
    shiftOf: "box",
    gapOf: "box",
    box: "words",
    runAlign: "baseline",
    lineBox: "font",
    borderAlign: "outside",
    borderStyle: "solid",
    backgroundShape: "rectangle",
    imageOffsetX: 0,
    imageOffsetY: 0,
    wrapSpaceCount: 1,
});

/** What kind of value a label style field takes: what a control for it has to offer. */
export type LabelFieldValueKind = "color" | "colors" | "number" | "text" | "boolean" | "enum";

/**
 * One field of {@link LabelStyle}, described for a settings panel or a story control that draws a
 * control per field: what it is called, what it takes, and what is drawn while nothing sets it.
 * @since 3.38.0
 */
export interface LabelStyleFieldDescriptor {
    /** The field's name in {@link LabelStyle}. */
    readonly field: keyof LabelStyle;
    /** The field's default name, for a reader. */
    readonly plainName: string;
    /** The kind of value it takes. `"colors"` is a list of colors. */
    readonly accepts: LabelFieldValueKind;
    /** Every value it takes, when `accepts` is `"enum"`. */
    readonly values?: readonly string[];
    /** The smallest number it takes, when it has one. */
    readonly min?: number;
    /** Whether `min` itself is refused, so a value must be above it. */
    readonly exclusiveMin?: boolean;
    /** The largest number it takes, when it has one. */
    readonly max?: number;
    /** Whether it takes whole numbers only. */
    readonly integer?: boolean;
    /**
     * Whether the number is an angle, in degrees (`rotation`). A style editor picks it with an angle control.
     * @since 3.69.0
     */
    readonly angle?: true;
    /**
     * What is drawn while nothing sets it, as {@link LABEL_STYLE_DEFAULTS} says (and `true` for `enabled`: a label
     * with words is drawn); absent when nothing is.
     */
    readonly default?: string | number | boolean | readonly string[];
    /**
     * Everything that must hold, in the same label style, for the field to change the picture:
     * a background's corner only with a background, a margin only while `boxPadding` is unset.
     * Evaluate it with `labelFieldDrawn` from the `./catalog` entry. Absent on a field drawn
     * whenever it is set.
     * @since 3.62.0
     */
    readonly drawnWhen?: readonly LabelFieldCondition[];
    /**
     * The label style channels (`node.labelStyle`, `edge.arrowHeadTextStyle`, ...) whose text the field draws on,
     * where that is not every one: `declutter` thins node labels only, and a tooltip is always drawn on top, so
     * `onTop` does nothing there. Absent on a field drawn on every text kind.
     * @since 3.62.0
     */
    readonly drawnOn?: readonly Channel[];
    /**
     * The field's first value when a style editor adds it, where its default draws too little to
     * see: a label three node sizes tall reads at the default camera on a fitted graph, where the
     * default (one node size) is a few pixels. Absent where the default is a fine first value.
     * @since 3.62.0
     */
    readonly start?: string | number | boolean;
    /**
     * Other fields of the same label style a style editor writes beside this one, each with its value, so what it
     * sets visibly draws: `textAlign` lines words up inside the label's box, and a one-line label's box is its words,
     * so the alignment moves it only in the band of its target's width that `box: "words-in-target"` gives; an editor
     * setting the alignment writes that box too; a Text shadow color writes `shadow: true`, as a look switched off draws
     * none of its settings. Write a partner only where the style does not set it. Absent on a
     * field that draws on its own.
     * @since 3.63.0
     */
    readonly needs?: readonly LabelFieldNeed[];
}

/**
 * Another field of the same label style, and the value to write to it, that a field needs to draw: see
 * {@link LabelStyleFieldDescriptor.needs}.
 * @since 3.63.0
 */
export interface LabelFieldNeed {
    /** The partner field. */
    readonly field: keyof LabelStyle;
    /** The value to write to it. */
    readonly value: string | number | boolean;
}

/**
 * One thing that must hold for a label style field to change the picture (see
 * {@link LabelStyleFieldDescriptor.drawnWhen}): another field of the same style holds one of
 * `values` (a boolean written `"true"` or `"false"`; an unset field counts as its default), is
 * `set`, is `unset`, or the view is `dimension`.
 * @since 3.62.0
 */
export type LabelFieldCondition =
    | { readonly field: keyof LabelStyle; readonly values: readonly string[] }
    | { readonly field: keyof LabelStyle; readonly set: true }
    | { readonly field: keyof LabelStyle; readonly unset: true }
    | { readonly dimension: "2d" | "3d" };

type FieldRow = Omit<LabelStyleFieldDescriptor, "field" | "default" | "drawnWhen" | "drawnOn" | "start" | "needs">;

const NODE_TEXTS: readonly Channel[] = ["node.labelStyle", "node.xlabelStyle", "node.tooltipStyle"];

/** Each field drawn on some text kinds only: see {@link LabelStyleFieldDescriptor.drawnOn}. */
const FIELD_DRAWN_ON: Partial<Record<keyof LabelStyle, readonly Channel[]>> = {
    // thins overlapping node labels
    declutter: ["node.labelStyle"],
    // an edge has no node size to measure
    minNodeScreenSize: NODE_TEXTS,
    // a tooltip is always drawn on top
    onTop: [
        "node.labelStyle",
        "node.xlabelStyle",
        "edge.labelStyle",
        "edge.xlabelStyle",
        "edge.arrowHeadTextStyle",
        "edge.arrowTailTextStyle",
    ],
};

/** Each field's first value where its default draws too little: see {@link LabelStyleFieldDescriptor.start}. */
// None today: a new label starts at the default size, one node size tall (fontSize / 48), so a style
// editor's "+" writes no size over it (owner, 2026-11-20: "the default label text size should be 1").
const FIELD_START: Partial<Record<keyof LabelStyle, number>> = {};

/**
 * Each of `fields` needs its look's switch written true.
 * @param toggle - the switch.
 * @param fields - the settings it gates.
 * @returns the needs, keyed by field.
 */
function needsOn(
    toggle: keyof LabelStyle,
    fields: readonly (keyof LabelStyle)[],
): Partial<Record<keyof LabelStyle, readonly LabelFieldNeed[]>> {
    return Object.fromEntries(fields.map((field) => [field, [{ field: toggle, value: true }]]));
}

/** What each field needs written beside it to draw: see {@link LabelStyleFieldDescriptor.needs}. */
const FIELD_NEEDS: Partial<Record<keyof LabelStyle, readonly LabelFieldNeed[]>> = {
    // A one-line label's box is its words: only a band wider than them gives the alignment room to move it, and
    // "words-in-target" gives one while its background stays round the words.
    textAlign: [{ field: "box", value: "words-in-target" }],
    // A look switched off draws none of its settings: setting one switches it on.
    ...needsOn("gradient", ["gradientType", "gradientColors", "gradientDirection"]),
    ...needsOn("pointer", ["pointerDirection", "pointerWidth", "pointerHeight", "pointerOffset", "pointerCurve"]),
    ...needsOn("shadow", ["shadowColor", "shadowBlur", "shadowOffsetX", "shadowOffsetY"]),
    ...needsOn("panelShadow", ["panelShadowColor", "panelShadowBlur", "panelShadowOffsetX", "panelShadowOffsetY"]),
    ...needsOn("depthFade", ["depthFadeNear", "depthFadeFar"]),
    // Writing an outline's color is what switches it on; black, as a border without a color draws.
    outlineWidth: [{ field: "outline", value: "#000000" }],
    outlineOpacity: [{ field: "outline", value: "#000000" }],
};

const isSet = (field: keyof LabelStyle): LabelFieldCondition => ({ field, set: true });
const isOn = (field: keyof LabelStyle): LabelFieldCondition => ({ field, values: ["true"] });
const MARGINS: readonly LabelFieldCondition[] = [{ field: "boxPadding", unset: true }];
const BACKGROUND: readonly LabelFieldCondition[] = [isSet("background")];

/** What each field needs from its siblings to change the picture: see {@link LabelStyleFieldDescriptor.drawnWhen}. */
const FIELD_DRAWN_WHEN: Partial<Record<keyof LabelStyle, readonly LabelFieldCondition[]>> = {
    // "Set, it replaces the margins and `padding`."
    marginTop: MARGINS,
    marginBottom: MARGINS,
    marginLeft: MARGINS,
    marginRight: MARGINS,
    padding: MARGINS,
    backgroundOpacity: BACKGROUND,
    backgroundShape: BACKGROUND,
    cornerRadius: BACKGROUND,
    // A width draws the border, black unless a color is set.
    borderColor: [isSet("borderWidth")],
    borderAlign: [isSet("borderWidth")],
    borderOpacity: [isSet("borderWidth")],
    // "Writing one is what switches the outline on."
    outlineWidth: [isSet("outline")],
    outlineOpacity: [isSet("outline")],
    gradientType: [isOn("gradient")],
    gradientColors: [isOn("gradient")],
    gradientDirection: [isOn("gradient"), { field: "gradientType", values: ["linear"] }],
    maxLinesEllipsis: [isSet("maxLines")],
    wrapTrailingSpace: [isSet("wrapWidth")],
    wrapSkipEndSpace: [isSet("wrapWidth")],
    wrapEllipsis: [isSet("wrapWidth")],
    wrapAnywhere: [isSet("wrapWidth")],
    wrapSpaceCount: [isSet("wrapWidth")],
    pointerDirection: [isOn("pointer")],
    pointerWidth: [isOn("pointer")],
    pointerHeight: [isOn("pointer")],
    pointerOffset: [isOn("pointer")],
    pointerCurve: [isOn("pointer")],
    shadowColor: [isOn("shadow")],
    shadowBlur: [isOn("shadow")],
    shadowOffsetX: [isOn("shadow")],
    shadowOffsetY: [isOn("shadow")],
    panelShadowColor: [isOn("panelShadow")],
    panelShadowBlur: [isOn("panelShadow")],
    panelShadowOffsetX: [isOn("panelShadow")],
    panelShadowOffsetY: [isOn("panelShadow")],
    depthFadeNear: [isOn("depthFade")],
    depthFadeFar: [isOn("depthFade")],
    animationSpeed: [{ field: "animation", values: ["pulse", "bounce", "shake", "glow", "fill"] }],
    progress: [{ field: "badge", values: ["progress"] }],
    iconPosition: [isSet("icon")],
};

const num = (plainName: string, bounds: Partial<FieldRow> = {}): FieldRow => ({
    plainName,
    accepts: "number",
    ...bounds,
});
const flag = (plainName: string): FieldRow => ({ plainName, accepts: "boolean" });
const color = (plainName: string): FieldRow => ({ plainName, accepts: "color" });
const text = (plainName: string): FieldRow => ({ plainName, accepts: "text" });
const choice = (plainName: string, values: readonly string[]): FieldRow => ({ plainName, accepts: "enum", values });
const fraction = (plainName: string): FieldRow => num(plainName, { min: 0, max: 1 });

const SIDES = ["top", "bottom", "left", "right", "auto"] satisfies readonly LabelPointerDirection[];
const BOX_OR_WORDS = ["box", "words"] as const;

/** Every label style field's row, keyed so a field without one fails to compile. */
const FIELD_ROWS = {
    look: choice("Look", ["default", "card", "dark", "pill", "callout"] satisfies readonly LabelLookId[]),
    enabled: flag("Enabled"),
    font: text("Font"),
    sizePx: num("Font Size", { min: 1 }),
    sizeMode: choice("Size Mode", ["world", "screen"] satisfies readonly LabelSizeMode[]),
    size: num("Size", { min: 0, exclusiveMin: true }),
    letterSize: num("Letter Size", { min: 0 }),
    weight: choice("Weight", ["normal", "bold"]),
    color: color("Color"),
    italic: flag("Italic"),
    underline: flag("Underline"),
    strikethrough: flag("Strikethrough"),
    wrapWidth: num("Wrap Width", { min: 0 }),
    wrapTrailingSpace: flag("Wrap Trailing Space"),
    wrapSkipEndSpace: flag("Wrap Skip End Space"),
    wrapUnkerned: flag("Wrap Unkerned"),
    wrapEllipsis: flag("Wrap Ellipsis"),
    wrapAnywhere: flag("Wrap Anywhere"),
    wrapSpaceCount: num("Wrap Space Count", { min: 0 }),
    maxLines: num("Max Lines", { min: 1, integer: true }),
    maxLinesEllipsis: flag("Max Lines Ellipsis"),
    keepBlankLines: flag("Keep Blank Lines"),
    runAlign: choice("Run Align", ["baseline", "hanging", "middle"]),
    rotation: num("Rotation", { angle: true }),
    lineHeight: num("Line Height"),
    lineBox: choice("Line Box", ["font", "size", "glyphs"]),
    borderAlign: choice("Border Align", ["outside", "center"]),
    borderStyle: choice("Border Style", ["solid", "double"]),
    backgroundShape: choice("Background Shape", ["rectangle", "circle", "pill", "hexagon"]),
    image: text("Image"),
    imageWidth: num("Image Width", { min: 0 }),
    imageHeight: num("Image Height", { min: 0 }),
    imageOffsetX: num("Image Offset X"),
    imageOffsetY: num("Image Offset Y"),
    minScreenSize: num("Min Screen Size", { min: 0 }),
    declutter: choice("Declutter", ["degree", "size"] satisfies readonly LabelDeclutterOrder[]),
    minNodeScreenSize: num("Min Node Screen Size", { min: 0 }),
    textAlign: choice("Text Align", ["left", "center", "right"] satisfies readonly LabelTextAlign[]),
    opacity: fraction("Opacity"),
    background: color("Background"),
    backgroundOpacity: fraction("Background Opacity"),
    padding: num("Padding"),
    boxPadding: num("Box Padding", { min: 0 }),
    cornerRadius: num("Corner Radius"),
    borderWidth: num("Border Width"),
    borderColor: color("Border Color"),
    borderOpacity: fraction("Border Opacity"),
    gradient: flag("Gradient"),
    gradientType: choice("Gradient Type", ["linear", "radial"] satisfies readonly LabelGradientType[]),
    gradientColors: { plainName: "Gradient Colors", accepts: "colors" },
    gradientDirection: choice("Gradient Direction", [
        "vertical",
        "horizontal",
        "diagonal",
    ] satisfies readonly LabelGradientDirection[]),
    location: choice("Location", [
        "top",
        "top-right",
        "top-left",
        "left",
        "center",
        "right",
        "bottom",
        "bottom-left",
        "bottom-right",
        "inside-top",
        "inside-bottom",
        "inside-left",
        "inside-right",
        "inside-top-left",
        "inside-top-right",
        "inside-bottom-left",
        "inside-bottom-right",
        "automatic",
    ] satisfies readonly LabelLocation[]),
    attachOffset: num("Attach Offset"),
    offsetX: num("Offset X"),
    offsetY: num("Offset Y"),
    shiftX: num("Shift X"),
    shiftY: num("Shift Y"),
    shiftOf: choice("Shift Of", BOX_OR_WORDS),
    gapOf: choice("Gap Of", BOX_OR_WORDS),
    turnFirst: flag("Turn First"),
    box: choice("Box", ["words", "words-at-side", "target-width", "words-in-target"]),
    keepInView: flag("Keep In View"),
    marginTop: num("Margin Top"),
    marginBottom: num("Margin Bottom"),
    marginLeft: num("Margin Left"),
    marginRight: num("Margin Right"),
    pointer: flag("Pointer"),
    pointerDirection: choice("Pointer Direction", SIDES),
    pointerWidth: num("Pointer Width"),
    pointerHeight: num("Pointer Height"),
    pointerOffset: num("Pointer Offset"),
    pointerCurve: flag("Pointer Curve"),
    outline: color("Outline"),
    outlineWidth: num("Outline Width"),
    outlineOpacity: fraction("Outline Opacity"),
    shadow: flag("Shadow"),
    shadowColor: color("Shadow Color"),
    shadowBlur: num("Shadow Blur"),
    shadowOffsetX: num("Shadow Offset X"),
    shadowOffsetY: num("Shadow Offset Y"),
    panelShadow: flag("Panel Shadow"),
    panelShadowColor: color("Panel Shadow Color"),
    panelShadowBlur: num("Panel Shadow Blur", { min: 0 }),
    panelShadowOffsetX: num("Panel Shadow Offset X"),
    panelShadowOffsetY: num("Panel Shadow Offset Y"),
    animation: choice("Animation", [
        "none",
        "pulse",
        "bounce",
        "shake",
        "glow",
        "fill",
    ] satisfies readonly LabelAnimation[]),
    animationSpeed: num("Animation Speed"),
    depthFade: flag("Depth Fade"),
    depthFadeNear: num("Depth Fade Near"),
    depthFadeFar: num("Depth Fade Far"),
    onTop: flag("On Top"),
    pickable: flag("Pickable"),
    badge: choice("Badge", [
        "notification",
        "label",
        "label-success",
        "label-warning",
        "label-danger",
        "count",
        "icon",
        "progress",
        "dot",
    ] satisfies readonly LabelBadge[]),
    icon: text("Icon"),
    iconPosition: choice("Icon Position", ["left", "right"] satisfies readonly LabelIconPosition[]),
    progress: fraction("Progress"),
    smartOverflow: flag("Smart Overflow"),
    maxNumber: num("Max Number"),
    overflowSuffix: text("Overflow Suffix"),
    overflowMode: choice("Overflow Mode", ["cap", "abbreviate"] satisfies readonly LabelOverflowMode[]),
    closeButton: flag("Close Button"),
} satisfies Record<keyof LabelStyle, FieldRow>;

/**
 * Every field of {@link LabelStyle}, described, in the order {@link LABEL_STYLE_FIELDS} lists them:
 * what a settings panel needs to draw a control for each without restating any of them.
 * @since 3.38.0
 * @example
 * ```ts
 * import { LABEL_STYLE_DESCRIPTORS } from "@graphty/graphty-element/catalog";
 *
 * const wrap = LABEL_STYLE_DESCRIPTORS.find((d) => d.field === "maxLines");
 * wrap?.accepts; // "number"
 * wrap?.min; // 1
 * ```
 */
export const LABEL_STYLE_DESCRIPTORS: readonly LabelStyleFieldDescriptor[] = Object.freeze(
    LABEL_STYLE_FIELDS.map((field): LabelStyleFieldDescriptor => {
        // A label with words is drawn while nothing sets `enabled`, so a control shows it switched on.
        const value = field === "enabled" ? true : LABEL_STYLE_DEFAULTS[field];
        const drawnWhen = FIELD_DRAWN_WHEN[field];
        const drawnOn = FIELD_DRAWN_ON[field];
        return Object.freeze({
            field,
            ...FIELD_ROWS[field],
            ...(value === undefined ? {} : { default: value }),
            ...(drawnWhen === undefined ? {} : { drawnWhen }),
            ...(drawnOn === undefined ? {} : { drawnOn }),
            ...(FIELD_START[field] === undefined ? {} : { start: FIELD_START[field] }),
            ...(FIELD_NEEDS[field] === undefined ? {} : { needs: FIELD_NEEDS[field] }),
        });
    }),
);
