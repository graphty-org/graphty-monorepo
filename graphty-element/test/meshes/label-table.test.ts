/**
 * A label laid out as a table of cells (`shape.labelTable`), against what Graphviz 14 draws for the DOT specimen
 * sheets (graph-io/test/fidelity/oracles/dot-specimen-labels-p2.svg and -p3.svg): DejaVu Sans at 10 points, whose
 * "a", "b", "c" and "x" Graphviz measures 6 points wide and whose line it makes 12.75 points tall.
 */
import { assert, describe, it } from "vitest";

import { type LabelTable, layoutLabelTable, readLabelTable, roundedBoxOutline } from "../../src/meshes/labelTable";

/** Widths Graphviz measured for the words of the sheets, in points. */
const WIDTHS: Record<string, number> = { a: 6, b: 6, c: 6, x: 6, ab: 12, wide: 23.25, "wide line": 43 };

/**
 * Measures a text as Graphviz did: its width, one line at a font size of 10.
 * @param text - the text
 * @returns its size
 */
const measure = (text: string): { width: number; height: number } => ({ width: WIDTHS[text] ?? 0, height: 10 });

/** Graphviz's defaults, as graph-io writes them, and the line height the sheets measure. */
const FRAME = { border: 1, cellBorder: 1, cellSpacing: 2, cellPadding: 2, lineHeight: 1.275 } as const;

/**
 * A cell holding one word.
 * @param text - the word
 * @param more - the cell's other fields
 * @returns the cell
 */
const cell = (text: string, more: object = {}): object => ({ lines: [{ text }], ...more });

/**
 * A table of the default frame.
 * @param rows - its rows, each a list of cells
 * @param more - its other fields
 * @returns the table
 */
const table = (rows: object[][], more: object = {}): LabelTable => ({
    ...FRAME,
    ...more,
    rows: rows.map((cells) => ({ cells })),
});

describe("layoutLabelTable", () => {
    it("sizes a row of cells from their text, padding, borders and spacing (html-table)", () => {
        const out = layoutLabelTable(table([[cell("a"), cell("b")]]), measure);
        assert.deepEqual([out.width, out.height], [32, 24.75]);
        // each cell 6 + 2 * (2 + 1) wide, one spacing from the outline and from each other
        assert.deepEqual(
            out.frames.map((f) => [f.x, f.y, f.width, f.height]),
            [
                [3, 3, 12, 18.75],
                [17, 3, 12, 18.75],
            ],
        );
        assert.deepEqual(out.texts[0], { x: 9, y: 12.375, text: "a" });
    });

    it("keeps a hidden cell's room and draws nothing in it (html-td-style-invis)", () => {
        const shown = layoutLabelTable(table([[cell("a", { fill: "#ff0000" }), cell("b")]]), measure);
        const out = layoutLabelTable(table([[cell("a", { fill: "#ff0000", hidden: true }), cell("b")]]), measure);
        assert.deepEqual([out.width, out.height], [shown.width, shown.height]);
        assert.deepEqual(out.texts, [shown.texts[1]]);
        assert.deepEqual(out.frames, [shown.frames[1]]);
        assert.deepEqual(out.fills, []);
    });

    it("takes the table's BORDER as its cells' border unless CELLBORDER says otherwise (html-table-border-3)", () => {
        const out = layoutLabelTable(table([[cell("a"), cell("b")]], { border: 3, cellBorder: 3 }), measure);
        assert.deepEqual([out.width, out.height], [44, 32.75]);
    });

    it("grows a cell to its WIDTH and its row to the tallest cell (html-td-width-60)", () => {
        const out = layoutLabelTable(
            table([[cell("a", { width: 60 }), cell("b", { width: 30, height: 30 })]]),
            measure,
        );
        assert.deepEqual([out.width, out.height], [98, 36]);
        // the words centered in their cells
        assert.deepEqual(
            out.texts.map((t) => [t.x, t.y]),
            [
                [33, 18],
                [80, 18],
            ],
        );
    });

    it("gives a cell its own BORDER and CELLPADDING (html-td-border-2, html-td-cellpadding-8)", () => {
        const border = layoutLabelTable(table([[cell("a", { border: 2 }), cell("b")]]), measure);
        assert.deepEqual([border.width, border.height], [34, 26.75]);
        assert.deepEqual(
            border.frames.map((f) => f.border),
            [2, 1],
        );
        const padding = layoutLabelTable(table([[cell("a", { padding: 8 }), cell("b")]]), measure);
        assert.deepEqual([padding.width, padding.height], [44, 36.75]);
    });

    it("spans rows and columns, stacking the rows (html-td-rowspan, html-td-colspan)", () => {
        const rowspan = layoutLabelTable(
            {
                ...FRAME,
                rows: [{ cells: [cell("a", { rowspan: 2 }), cell("b")] }, { cells: [cell("c")] }],
            },
            measure,
        );
        assert.deepEqual([rowspan.width, rowspan.height], [32, 45.5]);
        // a spans both rows; c is under b
        assert.deepEqual(
            rowspan.frames.map((f) => [f.x, f.y, f.width, f.height]),
            [
                [3, 3, 12, 39.5],
                [17, 3, 12, 18.75],
                [17, 23.75, 12, 18.75],
            ],
        );
        const colspan = layoutLabelTable(table([[cell("ab", { colspan: 2 })], [cell("a"), cell("b")]]), measure);
        assert.deepEqual([colspan.width, colspan.height], [32, 45.5]);
        assert.deepEqual(colspan.frames[0].width, 26);
    });

    it("grows the columns a spanning cell covers when it is wider than they are", () => {
        const out = layoutLabelTable(table([[cell("a", { colspan: 2, width: 40 })], [cell("a"), cell("b")]]), measure);
        // 40 over two columns and one spacing: 19 each
        assert.deepEqual(out.width, 2 + 3 * 2 + 2 * 19);
    });

    it("draws an HR between rows and a VR between cells (html-hr)", () => {
        const out = layoutLabelTable(
            {
                ...FRAME,
                rows: [
                    { cells: [cell("a")] },
                    { rule: true, cells: [cell("b")] },
                    { cells: [cell("c"), cell("x", { rule: true })] },
                ],
            },
            measure,
        );
        assert.deepEqual(out.rules[0], [1, 22.75, out.width - 1, 22.75]);
        assert.equal(out.rules[1][0], out.rules[1][2]);
    });

    it("lines a cell's text up by ALIGN and VALIGN (html-td-align-left, html-td-valign-top)", () => {
        const left = layoutLabelTable(
            table([[cell("a", { align: "left" }), cell("b", { width: 30, height: 30 })]]),
            measure,
        );
        assert.deepEqual([left.width, left.height], [50, 36]);
        assert.deepEqual(left.texts[0].x, 3 + 3 + 3);
        const top = layoutLabelTable(
            table([[cell("a", { valign: "top" }), cell("b", { width: 30, height: 30 })]]),
            measure,
        );
        assert.deepEqual(top.texts[0].y, 3 + 3 + 12.75 / 2);
    });

    it("lines each line up by its own break, else BALIGN, across the whole cell for ALIGN=TEXT (html-td-align-text)", () => {
        const text = layoutLabelTable(
            table([
                [
                    {
                        width: 90,
                        align: "text",
                        lines: [
                            { text: "wide line", align: "left" },
                            { text: "x", align: "right" },
                        ],
                    },
                ],
            ]),
            measure,
        );
        assert.deepEqual([text.width, text.height], [96, 37.5]);
        // "wide line" starts at the cell's padding, "x" ends at it (Graphviz: 541 and 625 in a table at 535)
        assert.deepEqual(text.texts[0].x - 43 / 2, 6);
        assert.deepEqual(text.texts[1].x + 3, 90);
        const balign = layoutLabelTable(
            table([
                [{ balign: "left", lines: [{ text: "a" }, { text: "wide" }] }, cell("b", { width: 30, height: 30 })],
            ]),
            measure,
        );
        assert.deepEqual([balign.width, balign.height], [67.25, 37.5]);
        assert.deepEqual(
            balign.texts.slice(0, 2).map((t) => t.x - WIDTHS[t.text] / 2),
            [6, 6],
        );
    });

    it("draws a fixed cell at its own size and a fixed table its WIDTH, the cells at their own (html-td-fixedsize-true)", () => {
        const fixed = layoutLabelTable(
            table([[cell("a", { fixedSize: true, width: 40, height: 30 }), cell("b")]]),
            measure,
        );
        assert.deepEqual([fixed.width, fixed.height], [60, 36]);
        assert.deepEqual(fixed.texts[0].x, 3 + 20);
        const wide = layoutLabelTable(
            table([[cell("a"), cell("b")]], { fixedSize: true, width: 70, height: 30 }),
            measure,
        );
        assert.deepEqual([wide.width, wide.height], [70, 30]);
        // Graphviz leaves the room on the right and below
        assert.deepEqual(wide.frames[1].x, 17);
    });

    it("lines a fixed table up in its cell by its ALIGN and VALIGN (html-table-align-left, html-table-valign-top)", () => {
        const inner = (more: object): LabelTable =>
            table([
                [
                    {
                        fixedSize: true,
                        width: 80,
                        height: 50,
                        table: table([[cell("a")]], { fixedSize: true, width: 36, height: 26, ...more }),
                    },
                ],
            ]);
        const left = layoutLabelTable(inner({ align: "left" }), measure);
        assert.deepEqual([left.width, left.height], [86, 56]);
        // the outer cell, the inner table's outline at the cell's padding, centered down; its cell at its top left
        assert.deepEqual(
            left.frames.map((f) => [f.x, f.y, f.width, f.height]),
            [
                [3, 3, 80, 50],
                [6, 15, 36, 26],
                [9, 18, 12, 18.75],
            ],
        );
        const top = layoutLabelTable(inner({ valign: "top" }), measure);
        assert.deepEqual([top.frames[1].x, top.frames[1].y], [25, 6]);
    });
});

describe("layoutLabelTable: backgrounds and pictures", () => {
    it("fills the table's box and each cell inside its border, the table first (n_html1's BGCOLORs)", () => {
        const t = table([[cell("a", { fill: "#4477aa" })], [cell("b")]], { fill: "#ffffe0", border: 0 });
        const drawn = layoutLabelTable(t, measure);
        assert.deepEqual(
            drawn.fills.map((f) => [f.color, f.x, f.y, f.width, f.height]),
            [
                ["#ffffe0", 0, 0, drawn.width, drawn.height],
                ["#4477aa", 3, 3, 10, 16.75],
            ],
        );
    });

    it("rounds a rounded table's outline and fill inside the middle of its border, at most a third of its side (n_html3)", () => {
        const t = table([[cell("a"), cell("b")], [cell("wide", { colspan: 2 })]], {
            border: 2,
            radius: 12,
            width: 60,
            height: 60,
            fill: "#ddffdd",
            fillGradient: "#88cc88",
            fillGradientAngle: 270,
        });
        const drawn = layoutLabelTable(t, measure);
        assert.strictEqual(drawn.radius, 12);
        const [own] = drawn.fills;
        assert.deepEqual(
            [own.x, own.y, own.width, own.height, own.radius, own.gradient],
            [1, 1, drawn.width - 2, drawn.height - 2, 12, { to: "#88cc88", angle: 270 }],
        );
        // a small table's corners are a third of its shorter side in the middle of its border
        const small = layoutLabelTable(table([[cell("a")]], { border: 2, radius: 12 }), measure);
        assert.closeTo(small.radius, (Math.min(small.width, small.height) - 2) / 3, 1e-9);
        // a square table draws none
        assert.strictEqual(layoutLabelTable(table([[cell("a")]]), measure).radius, 0);
    });

    it("lays a rounded box's outline clockwise round its corners, and a square box's as its four corners", () => {
        const box = { x: 0, y: 0, width: 40, height: 20 };
        assert.deepEqual(roundedBoxOutline(box, 0), [
            [0, 0],
            [40, 0],
            [40, 20],
            [0, 20],
        ]);
        const round = roundedBoxOutline(box, 5);
        const near = (p: [number, number], q: [number, number]): boolean =>
            Math.abs(p[0] - q[0]) < 1e-9 && Math.abs(p[1] - q[1]) < 1e-9;
        assert.isTrue(near(round[0], [0, 5]));
        assert.isTrue(round.some((p) => near(p, [5, 0])));
        assert.isTrue(round.every(([x, y]) => x >= -1e-9 && x <= 40 + 1e-9 && y >= -1e-9 && y <= 20 + 1e-9));
        // the corner's middle point is the radius from its center
        const mid = round[4];
        assert.closeTo(Math.hypot(mid[0] - 5, mid[1] - 5), 5, 1e-9);
    });

    it("draws a cell's picture in the box inside its padding, lined up as the cell says (html-img-scale-*)", () => {
        const image = { src: "img-wide.png", scale: "true" } as const;
        const t = table([[{ width: 40, height: 30, fixedSize: true, image, align: "left" }]]);
        const drawn = layoutLabelTable(t, measure);
        // Graphviz: a 46 x 36 node, the cell 40 x 30 at 3, its picture's room inside 1 border and 2 padding
        assert.deepEqual([drawn.width, drawn.height], [46, 36]);
        assert.deepEqual(drawn.images, [
            { x: 6, y: 6, width: 34, height: 24, image, align: "left", valign: undefined },
        ]);
        assert.deepEqual(drawn.texts, []);
    });
});

describe("layoutLabelTable's pictures", () => {
    it("sizes a cell that is not fixed by its picture once the picture's size is known", () => {
        const image = { src: "img-wide.png", pixelSize: 1 } as const;
        const t = table([[{ image }]], { imagePixel: 0.75 });
        // Graphviz: a 32 x 16 pixel picture is 24 x 12 points, inside 1 border and 2 padding, one spacing and a border
        const sized = layoutLabelTable(t, measure, (src) =>
            src === "img-wide.png" ? { width: 32, height: 16 } : null,
        );
        assert.deepEqual([sized.width, sized.height], [36, 24]);
        assert.deepEqual(
            sized.images.map((i) => [i.x, i.y, i.width, i.height]),
            [[6, 6, 24, 12]],
        );
        // not known yet: an empty cell
        assert.deepEqual([layoutLabelTable(t, measure).width, layoutLabelTable(t, measure).height], [12, 12]);
        // no imagePixel: each pixel as it is drawn
        const drawn = layoutLabelTable(table([[{ image }]]), measure, () => ({ width: 32, height: 16 }));
        assert.deepEqual([drawn.width, drawn.height], [44, 28]);
    });
});

describe("layoutLabelTable: lines set from the font's ascent and descent", () => {
    /**
     * DejaVu Sans's font box as a browser measures it (hhea ascender 1901 and descender 483 of 2048 units), Graphviz
     * 14's pixel (0.75 points) and its baseline (0.95 font sizes below a line's top), as graph-io writes them.
     */
    const FONT = { lineHeight: "font", textPixel: 0.75, baseline: 0.95 } as const;

    /**
     * Measures a text in DejaVu Sans at a size.
     * @param size - the font size, in points
     * @returns the measure
     */
    const dejaVu =
        (size: number) =>
        (text: string): { width: number; height: number; ascent: number; descent: number } => ({
            width: WIDTHS[text] ?? 0,
            height: size,
            ascent: (1901 / 2048) * size,
            descent: (483 / 2048) * size,
        });

    /**
     * Where a text line's baseline is: its words are drawn centered on their point, half their ascent less their
     * descent above it.
     * @param y - the point's y
     * @param size - the font size
     * @returns the baseline's y
     */
    const baselineOf = (y: number, size: number): number => y + ((1901 - 483) / 2048) * (size / 2);

    it("makes a 10 point line 12.75 points tall, its baseline 9.5 under its top (html-td-valign-bottom)", () => {
        const out = layoutLabelTable(
            table([[cell("a", { valign: "bottom" }), cell("b", { width: 30, height: 30 })]], FONT),
            dejaVu(10),
        );
        assert.deepEqual([out.width, out.height], [50, 36]);
        // Graphviz 14 draws a's baseline 26.75 and b's 21.13 under the table's top
        assert.closeTo(baselineOf(out.texts[0].y, 10), 26.75, 1e-9);
        assert.closeTo(baselineOf(out.texts[1].y, 10), 21.125, 1e-9);
    });

    it("stacks 10 point lines 12.75 points apart (html-td-balign-left)", () => {
        const out = layoutLabelTable(
            {
                ...FRAME,
                ...FONT,
                rows: [
                    {
                        cells: [
                            { lines: [{ text: "a" }, { text: "wide" }], balign: "left" },
                            { lines: [{ text: "b" }], width: 30, height: 30 },
                        ],
                    },
                ],
            },
            dejaVu(10),
        );
        assert.closeTo(out.height, 37.5, 1e-9);
        assert.closeTo(baselineOf(out.texts[0].y, 10), 15.5, 1e-9);
        assert.closeTo(baselineOf(out.texts[1].y, 10), 28.25, 1e-9);
    });

    it("makes a 16 point line 19.5 points tall, its baseline 5.45 under its middle (html-font-point-size)", () => {
        const out = layoutLabelTable(
            table([[cell("a")]], { border: 0, cellBorder: 0, cellSpacing: 0, cellPadding: 0, ...FONT }),
            dejaVu(16),
        );
        assert.closeTo(out.height, 19.5, 1e-9);
        assert.closeTo(baselineOf(out.texts[0].y, 16) - out.height / 2, 5.45, 1e-9);
    });

    it("centers the words in their line when the table gives no baseline, and the line its font's when no pixel", () => {
        const out = layoutLabelTable(
            table([[cell("a")]], { border: 0, cellBorder: 0, cellSpacing: 0, cellPadding: 0, lineHeight: "font" }),
            dejaVu(10),
        );
        assert.closeTo(out.height, (2384 / 2048) * 10, 1e-9);
        assert.closeTo(out.texts[0].y, out.height / 2, 1e-9);
    });
});

describe("readLabelTable", () => {
    it("reads a table and refuses what is not one", () => {
        assert.deepEqual(readLabelTable('{"rows":[{"cells":[{"lines":[{"text":"a"}]}]}]}')?.rows.length, 1);
        assert.isNull(readLabelTable(undefined));
        assert.isNull(readLabelTable("not json"));
        assert.isNull(readLabelTable('{"rows":[{"cells":[{"lines":[{"runs":[]}]}]}]}'));
        assert.isNull(readLabelTable('{"rows":"x"}'));
    });

    it("keeps a table's own color, font and letter size for its words, and drops them when of the wrong kind", () => {
        const rows = [{ cells: [{ lines: [{ text: "a" }] }] }];
        const own = readLabelTable(JSON.stringify({ color: "#0000ff", font: "serif", letterSize: 0.5, rows }));
        assert.strictEqual(own?.color, "#0000ff");
        assert.strictEqual(own?.font, "serif");
        assert.strictEqual(own?.letterSize, 0.5);
        const wrong = readLabelTable(JSON.stringify({ color: 3, font: "", letterSize: -1, rows }));
        assert(wrong, "the table is still read");
        assert.isFalse("color" in wrong || "font" in wrong || "letterSize" in wrong, "the label's are used");
        const unset = readLabelTable(JSON.stringify({ rows }));
        assert.isFalse(unset !== null && ("color" in unset || "font" in unset || "letterSize" in unset));
    });
});
