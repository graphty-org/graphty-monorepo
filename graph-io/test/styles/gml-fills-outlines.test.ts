/**
 * What a GML node's fill, outline and shape import as, against what the program that drew each specimen sheet drew
 * (yEd 3.25 for the yEd sheets, Graphviz for the gv2gml sheet; their SVGs are in test/fidelity/oracles/): a
 * see-through outline, an outline of width 0, a filled Graphviz `shape=none`, and the lines inside yEd's flowchart
 * nodes.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { createRegistry } from "../../src/registry.js";
import { resolveStyles } from "../../src/styles/internal.js";
import type { StyleProperty } from "../../src/styles/types.js";

const registry = createRegistry();
const SPECIMENS = resolve(import.meta.dirname, "../fidelity/specimens/gml");

/**
 * Imports a GML specimen sheet and reads its nodes by their `comment`.
 * @param name - the sheet's file name
 * @returns a reader of one property of the node a comment names
 */
async function sheet(name: string): Promise<(comment: string, property: StyleProperty) => unknown> {
    const { snapshot, styles } = await registry.importGraph(new Uint8Array(readFileSync(resolve(SPECIMENS, name))), {
        format: "gml",
        styles: { toolDefaults: true },
        errorLimit: Infinity,
    });
    if (styles === null || styles === undefined) {
        throw new Error("no styles");
    }
    const comments = snapshot.nodes.get("comment");
    const row = (comment: string): number => {
        for (let i = 0; i < snapshot.nodeCount; i++) {
            if (String(comments?.value(i)).replaceAll("&#45;", "-") === comment) {
                return i;
            }
        }
        throw new Error(`no node ${comment}`);
    };
    return (comment, property) => resolveStyles(styles, "node", property, snapshot)[row(comment)];
}

describe("GML outlines as yEd draws them", () => {
    it("keeps an outline color's alpha as the outline's opacity", async () => {
        // yEd draws #0000FF80 at stroke-opacity 0.502 and #...00 not at all
        const fillsBorders = await sheet("specimen-node-fills-borders-p2.gml");
        expect(fillsBorders("outline-0000ff80", "borderOpacity")).toBeCloseTo(128 / 255, 2);
        const opacity = await sheet("specimen-node-sizes-opacity-p2.gml");
        expect(opacity("outline-alpha-00", "borderOpacity")).toBe(0);
        expect(opacity("outline-alpha-80", "borderOpacity")).toBeCloseTo(128 / 255, 2);
    });

    it("draws an outline of width 0 one pixel wide", async () => {
        // yEd draws outlineWidth 0 as Java's thinnest line, stroke-width 1
        const read = await sheet("specimen-node-fills-borders-p2.gml");
        expect(read("outlinewidth-0", "borderWidth")).toBe(1);
    });

    it("draws the lines inside a flowchart predefined process and internal storage", async () => {
        const read = await sheet("specimen-node-shapes-p3.gml");
        for (const kind of ["flowchart-predefinedprocess", "flowchart-internalstorage"]) {
            expect(String(read(kind, "image"))).toMatch(/^data:image\/svg\+xml/);
        }
        expect(read("flowchart-process", "image") ?? null).toBeNull();
    });
});

describe("GML from Graphviz's gv2gml", () => {
    it("draws a filled shape=none as its filled box, as Graphviz does", async () => {
        const read = await sheet("specimen-node-shapes-p7.gml");
        expect(read("type-none", "shape")).toBe("rectangle");
        expect(read("type-none", "fill")).toBe("#c8c8c8");
        expect(read("type-none", "borderWidth")).toBe(0);
    });
});
