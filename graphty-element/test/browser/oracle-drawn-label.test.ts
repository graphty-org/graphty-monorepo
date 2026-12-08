/**
 * What the oracle comparison reads off a label graphty-element drew (`test/fidelity/drawn-scene.ts` `readLabel`): the
 * words' own box inside the plane's margins, their opacity from their color's alpha, the lines they are drawn on and
 * how those are aligned, the outline round the letters and the box drawn behind them with its border.
 */
import { Engine, FreeCamera, Scene, Vector3 } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";

import { RichTextLabel } from "../../src/meshes/RichTextLabel";
import { Projector, readLabel } from "../fidelity/drawn-scene";

let engine: Engine | null = null;

afterEach(() => {
    engine?.dispose();
    engine = null;
});

function sceneOf(): Scene {
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 300;
    engine = new Engine(canvas, true);
    const scene = new Scene(engine);
    const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
    camera.setTarget(Vector3.Zero());
    return scene;
}

describe("a label as graphty drew it, for the oracle comparison", () => {
    it("reads the words' box, opacity, lines, alignment, outline and background", () => {
        const scene = sceneOf();
        const label = new RichTextLabel(scene, {
            text: "a long line\nshort",
            fontSize: 24,
            textColor: "rgba(255, 0, 0, 0.5)",
            textAlign: "left",
            backgroundColor: "#ffff00",
            backgroundPadding: 4,
            borderWidth: 2,
            borderColor: "#00ff00",
            textOutline: true,
            textOutlineColor: "#0000ff",
            textOutlineWidth: 2,
            billboardMode: 0,
        });
        scene.render();
        const d = readLabel(label, new Projector(scene));
        assert.isNotNull(d);
        if (d === null) {
            return;
        }
        assert.closeTo(d.opacity, 0.5, 0.01);
        assert.strictEqual(d.lineCount, 2);
        assert.strictEqual(d.align, "start");
        assert.strictEqual(d.outline?.color, "#0000ff");
        assert.isAbove(d.outline?.width ?? 0, 0);
        assert.strictEqual(d.background?.color, "#ffff00");
        assert.strictEqual(d.background?.border?.color, "#00ff00");
        // the words sit inside the plane, inset by its margins, padding and border
        const { textBox, box } = d;
        assert.isNotNull(textBox);
        if (textBox === null) {
            return;
        }
        assert.isAbove(textBox.x0, box.x0);
        assert.isAbove(textBox.y0, box.y0);
        assert.isBelow(textBox.x1, box.x1);
        assert.isBelow(textBox.y1, box.y1);
        assert.closeTo((textBox.x0 + textBox.x1) / 2, (box.x0 + box.x1) / 2, 1);
    });

    it("reads no outline and no background on a plain label", () => {
        const scene = sceneOf();
        const label = new RichTextLabel(scene, { text: "plain", fontSize: 24, billboardMode: 0 });
        scene.render();
        const d = readLabel(label, new Projector(scene));
        assert.deepEqual([d?.outline, d?.background, d?.opacity, d?.lineCount, d?.align], [null, null, 1, 1, "middle"]);
    });

    // yed-live-graphml-specimen-labels: yEd Live draws a PILL and a HEXAGON label box as wide as its words plus its height
    it("widens a pill's and a hexagon's panel by its height, the words centered between its ends", () => {
        const scene = sceneOf();
        const read = (backgroundShape?: "pill" | "hexagon"): NonNullable<ReturnType<typeof readLabel>> => {
            const label = new RichTextLabel(scene, {
                text: "Label",
                fontSize: 24,
                textAlign: "left",
                backgroundColor: "#ffff00",
                backgroundShape,
                billboardMode: 0,
            });
            scene.render();
            const d = readLabel(label, new Projector(scene));
            assert.isNotNull(d?.background);
            return d as NonNullable<typeof d>;
        };
        const plain = read();
        const width = (b: { x0: number; x1: number }): number => b.x1 - b.x0;
        for (const shape of ["pill", "hexagon"] as const) {
            const d = read(shape);
            const panel = d.background?.box ?? d.box;
            const tall = panel.y1 - panel.y0;
            assert.closeTo(width(panel), width(plain.background?.box ?? plain.box) + tall, 1, shape);
            // even left-aligned, the words keep clear of the ends
            assert.isNotNull(d.textBox);
            assert.isAtLeast((d.textBox?.x0 ?? 0) - panel.x0, tall / 2, shape);
        }
        assert.deepEqual(
            [read("pill").background?.rounded, read("hexagon").background?.pointed, plain.background?.pointed],
            [true, true, false],
        );
    });

    // #5322: the box was the line box, 1.2 times the font's: a DOT label under a small glyph read as inside it
    it("reads the words' box as tall as an SVG text's (the font's ascent and descent), without the line's leading", () => {
        const scene = sceneOf();
        const label = new RichTextLabel(scene, { text: "Hxg", font: "serif", fontSize: 40, billboardMode: 0 });
        scene.render();
        const d = readLabel(label, new Projector(scene));
        assert.isNotNull(d?.textBox);
        if (d?.textBox === null || d === null) {
            return;
        }
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
        text.setAttribute("font-family", "serif");
        text.setAttribute("font-size", String(d.fontPx));
        text.textContent = "Hxg";
        svg.append(text);
        document.body.append(svg);
        const oracle = text.getBBox().height;
        svg.remove();
        const height = d.textBox.y1 - d.textBox.y0;
        assert.closeTo(height, oracle, Math.max(1, 0.05 * oracle));
        // the words stay where they were drawn: the leading is cut evenly above and below
        assert.closeTo((d.textBox.y0 + d.textBox.y1) / 2, (d.box.y0 + d.box.y1) / 2, 1);
    });

    // dot-specimen-edge-labels: an HTML-like table edge label is drawn as its table, its cell outlined inside the
    // table's outline (the label's border), with no margin round it
    it("draws a table label as the table: the plane its size, each cell's outline read off where it is drawn", () => {
        const scene = sceneOf();
        const table = {
            border: 2,
            cellBorder: 2,
            cellSpacing: 4,
            cellPadding: 6,
            rows: [{ cells: [{ lines: [{ text: "t" }] }] }],
        };
        const label = new RichTextLabel(scene, {
            text: "t",
            fontSize: 24,
            borderWidth: 2,
            borderColor: "#00ff00",
            table: JSON.stringify(table),
            billboardMode: 0,
        });
        scene.render();
        const d = readLabel(label, new Projector(scene));
        assert.strictEqual(d?.cells?.length, 1);
        const [cell] = d?.cells ?? [];
        if (d === null || cell === undefined) {
            return;
        }
        // the cell sits the table's border and spacing in from the plane on every side
        const inset = [cell.x0 - d.box.x0, d.box.x1 - cell.x1, cell.y0 - d.box.y0, d.box.y1 - cell.y1];
        for (const v of inset) {
            assert.closeTo(v, inset[0], 0.5);
        }
        assert.isAbove(inset[0], 0);
        const [frame] = label.tableFrames;
        assert.deepEqual([frame.x, frame.y, frame.border], [6, 6, 2]);
    });
});
