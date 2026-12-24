/**
 * What yEd draws from a node's or an edge's label model, as measured in its own drawings
 * (test/fidelity/oracles/graphml-galaxy-lcms-workflow.svg, yed-graphml-specimen-labels.svg,
 * yed-graphml-specimen-edge-labels.svg, graphml-yed-voctomix.svg, gml-dunnart-autobahn.svg): an entity's name background
 * is a header across the node, and an edge's label sits where its model says, or where the file stores it.
 */

import { describe, expect, it } from "vitest";

import { createRegistry } from "../../src/registry.js";
import { resolveStyles } from "../../src/styles/internal.js";
import type { StyleProperty, StyleTarget } from "../../src/styles/types.js";

const registry = createRegistry();

/**
 * Imports a file and reads its styles.
 * @param format - the format
 * @param text - the file
 * @returns a reader of a property, in element order
 */
async function stylesOf(format: "gml" | "graphml", text: string) {
    const { snapshot, styles } = await registry.importGraph(new TextEncoder().encode(text), {
        format,
        styles: { toolDefaults: true },
    });
    if (styles === null || styles === undefined) {
        throw new Error("no styles");
    }
    return (target: StyleTarget, property: StyleProperty): readonly unknown[] =>
        resolveStyles(styles, target, property, snapshot);
}

const HEAD = `<graphml xmlns="http://graphml.graphdrawing.org/xmlns" xmlns:y="http://www.yworks.com/xml/graphml">
<key for="node" id="d0" yfiles.type="nodegraphics"/><key for="edge" id="d1" yfiles.type="edgegraphics"/>
<graph edgedefault="directed" id="G">`;

/**
 * A yEd entity node.
 * @param label - its name label's attributes and words
 * @param height - its height
 * @returns the file
 */
function entity(label: string, height = 55): string {
    return `${HEAD}<node id="n"><data key="d0"><y:GenericNode configuration="com.yworks.entityRelationship.big_entity">
<y:Geometry height="${String(height)}" width="95" x="0" y="0"/><y:Fill color="#FFFFFF" transparent="false"/>
<y:NodeLabel configuration="com.yworks.entityRelationship.label.name" ${label}</y:NodeLabel>
</y:GenericNode></data></node></graph></graphml>`;
}

/**
 * Two 40 px nodes 100 apart, their sides 60 apart, and an edge between them.
 * @param path - the edge's `y:Path` attributes and points
 * @param label - its label's attributes
 * @param inner - what its label holds besides its words
 * @returns the file
 */
function edge(path: string, label: string, inner = ""): string {
    const node = (id: string, x: number): string =>
        `<node id="${id}"><data key="d0"><y:ShapeNode><y:Geometry height="40" width="40" x="${String(x)}" y="0"/></y:ShapeNode></data></node>`;
    return `${HEAD}${node("a", 0)}${node("b", 100)}<edge id="e" source="a" target="b"><data key="d1"><y:PolyLineEdge>
<y:Path ${path}<y:EdgeLabel fontSize="10" width="20" height="17" ${label}>Abc${inner}</y:EdgeLabel>
</y:PolyLineEdge></data></edge></graph></graphml>`;
}

const STRAIGHT = 'sx="0" sy="0" tx="0" ty="0"/>';

/**
 * An edge label's place.
 * @param format - the format
 * @param text - the file
 * @returns its position and offsets
 */
async function placeOf(format: "gml" | "graphml", text: string): Promise<unknown[]> {
    const read = await stylesOf(format, text);
    return (["labelPosition", "labelOffsetX", "labelOffsetY"] as const).map((p) => read("edge", p)[0]);
}

describe("a yEd entity's header", () => {
    it("paints the name's background across the node, not behind the words", async () => {
        const read = await stylesOf("graphml", entity('fontSize="12" backgroundColor="#A8AFC6">name'));
        expect(read("node", "stripeColors")[0]).toBe("#a8afc6");
        expect(Number(read("node", "stripeSizes")[0])).toBeCloseTo((12 + 1.164 * 12) / 55, 5);
        expect(read("node", "labelBackground")[0]).toBeNull();
    });

    it("is deeper by a line of words for each line of the name, and never past the node", async () => {
        const two = await stylesOf("graphml", entity('fontSize="12" backgroundColor="#A8AFC6">a&#10;b'));
        expect(Number(two("node", "stripeSizes")[0])).toBeCloseTo((12 + 2 * 1.164 * 12) / 55, 5);
        const low = await stylesOf("graphml", entity('fontSize="12" backgroundColor="#A8AFC6">name', 10));
        expect(low("node", "stripeSizes")[0]).toBe("1");
    });

    it("is not drawn for a name with no background", async () => {
        const read = await stylesOf("graphml", entity('hasBackgroundColor="false" backgroundColor="#A8AFC6">name'));
        expect(read("node", "stripeColors")[0]).toBeNull();
    });
});

describe("a yEd GraphML edge label", () => {
    it("sits on the line's middle for a center position, moved nowhere", async () => {
        expect(await placeOf("graphml", edge(STRAIGHT, 'modelName="centered" modelPosition="center"'))).toEqual([
            "center",
            null,
            null,
        ]);
    });

    it("sits its distance clear of the line for a position to one side", async () => {
        const clear = 2 + (1.164 * 10 + 4) / 2;
        const head = await placeOf("graphml", edge(STRAIGHT, 'modelName="two_pos" modelPosition="head"'));
        const tail = await placeOf("graphml", edge(STRAIGHT, 'modelName="two_pos" modelPosition="tail"'));
        expect(head[2]).toBeCloseTo(-clear, 2);
        expect(tail[2]).toBeCloseTo(clear, 2);
    });

    it("starts its box 10 from the line's end for a position at an end", async () => {
        const at = await placeOf("graphml", edge(STRAIGHT, 'modelName="six_pos" modelPosition="shead"'));
        // the line runs 40 to 100, its middle at 70: the box's middle is 10 + 20 / 2 from the start
        expect(at[1]).toBe(-10);
        const end = await placeOf("graphml", edge(STRAIGHT, 'modelName="three_center" modelPosition="tcentr"'));
        expect(end[1]).toBe(10);
    });

    it("is at the box the file stores for a free label, from where the line leaves its port", async () => {
        const at = await placeOf(
            "graphml",
            edge('sx="0" sy="5" tx="0" ty="5"/>', 'modelName="free" modelPosition="anywhere" x="10" y="-24"'),
        );
        expect(at).toEqual(["center", -10, -15.5]);
    });

    it("puts a smart label centered on its line at its ratio, whatever box the file stores", async () => {
        // yed-graphml-specimen-edge-labels model-smart-ratio-0-2: the ratio slides the box's middle from its half width
        // plus 5 past the line's start to as far short of its end; the line here is 60 long, the label 20 wide
        const smart = (ratio: string): string =>
            `<y:ModelParameter><y:SmartEdgeLabelModelParameter position="center" ratio="${ratio}"/></y:ModelParameter>`;
        const label = 'modelName="custom" x="-10" y="0"';
        expect(await placeOf("graphml", edge(STRAIGHT, label, smart("0.0")))).toEqual(["center", -15, null]);
        expect(await placeOf("graphml", edge(STRAIGHT, label, smart("0.5")))).toEqual(["center", null, null]);
        expect(await placeOf("graphml", edge(STRAIGHT, label, smart("0.2")))).toEqual(["center", -9, null]);
    });

    it("keeps the stored box for a smart label off its line", async () => {
        const off =
            '<y:ModelParameter><y:SmartEdgeLabelModelParameter position="right" ratio="0.0"/></y:ModelParameter>';
        expect(await placeOf("graphml", edge(STRAIGHT, 'modelName="custom" x="-10" y="0"', off))).toEqual([
            "center",
            -30,
            8.5,
        ]);
    });

    it("sits below the line's middle for a smart label with no parameter, flipped on a leftward edge", async () => {
        // graphml-synthetic-edges: yEd draws every such label its distance below the middle of the line
        const clear = 2 + (1.164 * 10 + 4) / 2;
        const label = 'modelName="custom" configuration="AutoFlippingLabel" distance="2.0"';
        expect(await placeOf("graphml", edge(STRAIGHT, label))).toEqual(["center", null, expect.closeTo(clear, 2)]);
        const left = edge(STRAIGHT, label).replace('source="a" target="b"', 'source="b" target="a"');
        expect(await placeOf("graphml", left)).toEqual(["center", null, expect.closeTo(clear, 2)]);
    });

    it("walks the line past its bend, and hangs from the route's middle", async () => {
        // the line runs (40,20) to (70,20) to (110,100), 119.44 long, its middle (83.29,46.58); the route hangs at the bend
        const bent = 'sx="0" sy="0" tx="0" ty="0"><y:Point x="70" y="20"/></y:Path>';
        const file = edge(bent, 'modelName="centered" modelPosition="center"').replace(
            'x="100" y="0"',
            'x="100" y="100"',
        );
        const at = await placeOf("graphml", file);
        expect(at[1]).toBeCloseTo(13.29, 2);
        expect(at[2]).toBeCloseTo(26.58, 1);
    });

    it("keeps graphty's place for a model it does not know, a hidden label and a curved line", async () => {
        expect((await placeOf("graphml", edge(STRAIGHT, 'modelName="other"')))[0]).toBeNull();
        expect((await placeOf("graphml", edge(STRAIGHT, 'hasText="false"')))[0]).toBeNull();
        const curved = edge('sx="0" sy="0" tx="0" ty="0"><y:Point x="70" y="20"/></y:Path>', 'modelName="centered"');
        expect((await placeOf("graphml", curved.replaceAll("PolyLineEdge", "QuadCurveEdge")))[0]).toBeNull();
    });

    it("sits at the box a quad curve's label stores, from where its control polygon leaves the source", async () => {
        // graphml-magiclantern-architecture n0::e2: yEd draws a side_slider label on a quad curve at its stored box.
        // The polygon (20,20) -> (70,-80) leaves the source's top at (30,0), so the box's middle is (80,18.5); the
        // curve is symmetric about x = 70, so graphty hangs the label at x = 70, above the box's middle
        const path = 'sx="0" sy="0" tx="0" ty="0"><y:Point x="70" y="-80"/></y:Path>';
        const file = edge(path, 'modelName="side_slider" x="40" y="10"').replaceAll("PolyLineEdge", "QuadCurveEdge");
        const [position, x, y] = await placeOf("graphml", file);
        expect(position).toBe("center");
        expect(x).toBeCloseTo(10, 6);
        expect(y).toBeGreaterThan(18.5);
    });
});

describe("a yEd GML edge label", () => {
    /**
     * Two yEd GML nodes 100 apart and an edge between them.
     * @param label - the edge's `LabelGraphics` lines
     * @returns the file
     */
    function gml(label: string): string {
        const node = (id: number, x: number): string =>
            `node [ id ${String(id)} graphics [ x ${String(x)} y 0 w 40 h 40 ] ]`;
        return `Creator "yFiles"\ngraph [\n${node(0, 0)}\n${node(1, 100)}\nedge [ source 0 target 1 label "Abc" LabelGraphics [ text "Abc" fontSize 10 ${label} ] ]\n]\n`;
    }

    it("reads the same models as GraphML", async () => {
        const tail = await placeOf("gml", gml('model "six_pos" position "tail"'));
        expect(tail[0]).toBe("center");
        expect(tail[2]).toBeCloseTo(2 + (1.164 * 10 + 4) / 2, 2);
    });

    it("is at the box a slider stores, its corner on the page", async () => {
        const at = await placeOf("gml", gml('model "side_slider" x 60 y -30'));
        expect(at[0]).toBe("center");
        // its box is three letters wide and one line tall, and the edge's middle is (50,0)
        expect(at[1]).toBeCloseTo(60 + (3 * 0.55 * 10 + 4) / 2 - 50, 2);
        expect(at[2]).toBeCloseTo(-30 + (1.164 * 10 + 4) / 2, 2);
    });

    it("is at the line's start, above it, for a side slider with no box", async () => {
        // gml-synthetic-coverage: yEd draws it 10 px plus half its width past where the line leaves the source
        const at = await placeOf("gml", gml('model "side_slider" position "center"'));
        expect(at[0]).toBe("center");
        expect(at[1]).toBeCloseTo(20 + 10 + (3 * 0.55 * 10 + 4) / 2 - 50, 2);
        expect(at[2]).toBeCloseTo(-(2 + (1.164 * 10 + 4) / 2), 2);
        // a line running leftward has it above too, on its right
        const left = await placeOf(
            "gml",
            gml('model "side_slider" position "center"').replace("source 0 target 1", "source 1 target 0"),
        );
        expect(left[2]).toBeCloseTo(-(2 + (1.164 * 10 + 4) / 2), 2);
    });

    it("is at the line's start, on it, for a center slider with no box", async () => {
        // gml-specimen-edge-labels-p2 model-center-slider-center: the same distance along as a side slider's
        const at = await placeOf("gml", gml('model "center_slider" position "center"'));
        expect(at[0]).toBe("center");
        expect(at[1]).toBeCloseTo(20 + 10 + (3 * 0.55 * 10 + 4) / 2 - 50, 2);
        expect(at[2]).toBeCloseTo(0, 2);
    });

    it("places a label on a line with smoothed bends as on its polyline", async () => {
        // gml-synthetic-coverage e65: yEd places it from the polyline, and graphty-element hangs a bent line's label at
        // its route's middle whether it rounds the bends or not
        const bent = (smooth: number): string =>
            gml('model "side_slider" position "center"').replace(
                "edge [ source 0 target 1",
                `edge [ source 0 target 1 graphics [ smoothBends ${String(smooth)} Line [ point [ x 0 y 0 ] point [ x 50 y -60 ] point [ x 100 y 0 ] ] ]`,
            );
        const smoothed = await placeOf("gml", bent(1));
        expect(smoothed[0]).toBe("center");
        expect(smoothed[1]).not.toBeNull();
        expect(smoothed).toEqual(await placeOf("gml", bent(0)));
    });

    it("starts the line at a node's corner where its route runs along the node's side", async () => {
        // gml-synthetic-coverage e65: the route bends on its source's top side, and yEd's line leaves at its corner
        const file = gml('model "center_slider" position "center"').replace(
            "edge [ source 0 target 1",
            "edge [ source 0 target 1 graphics [ Line [ point [ x 0 y 0 ] point [ x 0 y -20 ] point [ x 100 y -20 ] point [ x 100 y 0 ] ] ]",
        );
        const at = await placeOf("gml", file);
        // the line runs (20,-20) to (80,-20), and graphty-element hangs the label at (50,-20)
        expect(at[1]).toBeCloseTo(20 + 10 + (3 * 0.55 * 10 + 4) / 2 - 50, 2);
        expect(at[2]).toBeNull();
    });

    it("centers a free label where its line leaves the source, whatever box the file stores", async () => {
        // gml-specimen-edge-labels-p2 free-offset: yEd does not read a free label's box from GML
        const at = await placeOf("gml", gml('model "free" position "anywhere" x 10 y -20'));
        expect(at[0]).toBe("center");
        // the line leaves the source at (20,0), and graphty-element hangs the label at (50,0)
        expect(at[1]).toBeCloseTo(20 - 50, 2);
        expect(at[2]).toBeNull();
    });
});
