/**
 * What yEd 3.25 draws of a yEd GraphML or GML file where its drawing is not the file's values one for one: a folder whose
 * active realizer is closed (graphml-synthetic-nodes' `grp-closed`, whose three members and the edge between two of
 *  them yEd never draws), a group inside another group (in GraphML and in GML), and a line with no color.
 */

import { describe, expect, it } from "vitest";

import { createRegistry } from "../../src/registry.js";
import { resolveStyles } from "../../src/styles/internal.js";

const registry = createRegistry();

const shape = (id: string, x: number): string =>
    `<node id="${id}"><data key="d6"><y:ShapeNode><y:Geometry x="${x}" y="0" width="20" height="10"/></y:ShapeNode></data></node>`;

/**
 * A folder holding two nodes, one of them a folder holding one more, beside a plain node.
 * @param closed - whether the outer folder's active realizer is the closed one
 * @returns the file
 */
function doc(closed: boolean): string {
    const realizer = (isClosed: boolean): string =>
        `<y:GroupNode><y:Geometry x="0" y="0" width="200" height="100"/><y:State closed="${String(isClosed)}"/></y:GroupNode>`;
    return `<?xml version="1.0" encoding="UTF-8"?>
<graphml xmlns="http://graphml.graphdrawing.org/xmlns" xmlns:y="http://www.yworks.com/xml/graphml">
<key for="node" id="d6" yfiles.type="nodegraphics"/><key for="edge" id="d10" yfiles.type="edgegraphics"/>
<graph edgedefault="directed" id="G">
${shape("out", 500)}
<node id="f" yfiles.foldertype="folder"><data key="d6"><y:ProxyAutoBoundsNode><y:Realizers active="${closed ? 1 : 0}">${realizer(false)}${realizer(true)}</y:Realizers></y:ProxyAutoBoundsNode></data>
<graph edgedefault="directed" id="f:">
${shape("f::a", 10)}
<node id="f::g" yfiles.foldertype="group"><data key="d6"><y:ProxyAutoBoundsNode><y:Realizers active="0">${realizer(false)}</y:Realizers></y:ProxyAutoBoundsNode></data>
<graph edgedefault="directed" id="f::g:">${shape("f::g::b", 60)}</graph></node>
</graph></node>
<edge source="f::a" target="f::g::b"><data key="d10"><y:PolyLineEdge/></data></edge>
<edge source="out" target="f"><data key="d10"><y:PolyLineEdge/></data></edge>
<edge source="out" target="f::a"><data key="d10"><y:PolyLineEdge/></data></edge>
</graph></graphml>`;
}

/**
 * Each element's `visible` value, by node id or edge index.
 * @param text - the file
 * @returns the nodes' and the edges' values
 */
async function visible(text: string): Promise<{ nodes: Record<string, unknown>; edges: unknown[] }> {
    const r = await registry.importGraph(text, { format: "graphml", styles: true, errorLimit: Infinity });
    if (!r.styles) {
        throw new Error("no styles");
    }
    const values = [...resolveStyles(r.styles, "node", "visible", r.snapshot)];
    const nodes = Object.fromEntries(values.map((v, i) => [String(r.snapshot.ids.idOf(i)), v]));
    return { nodes, edges: [...resolveStyles(r.styles, "edge", "visible", r.snapshot)] };
}

describe("yEd GraphML closed folders", () => {
    it("hides every node inside a closed folder, at any depth, and the edges between them", async () => {
        const { nodes, edges } = await visible(doc(true));
        expect(nodes).toEqual({ out: null, f: null, "f::a": false, "f::g": false, "f::g::b": false });
        // an edge with one end outside the folder yEd draws to the folder, so it stays drawn
        expect(edges).toEqual([false, null, null]);
    });

    it("paints an open group inside another group 20 darker in each channel than its file's color", async () => {
        // yEd 3.25: yed-graphml-specimen-groups' inner group #CAECFF is drawn #B6D8EB; graphml-galaxy-lcms-workflow's
        // and graphml-magiclantern-architecture's #F5F5F5 groups inside a group are drawn #E1E1E1; a top-level
        // group keeps its color
        const r = await registry.importGraph(
            doc(false).replaceAll("<y:GroupNode>", '<y:GroupNode><y:Fill color="#CAECFF"/>'),
            {
                format: "graphml",
                styles: true,
            },
        );
        if (!r.styles) {
            throw new Error("no styles");
        }
        const fill = [...resolveStyles(r.styles, "node", "fill", r.snapshot)];
        const byId = Object.fromEntries(fill.map((v, i) => [String(r.snapshot.ids.idOf(i)), v]));
        expect(byId.f).toBe("#caecff");
        expect(byId["f::g"]).toBe("#b6d8eb");
    });

    it("hides nothing inside an open folder", async () => {
        const { nodes, edges } = await visible(doc(false));
        expect(Object.values(nodes).every((v) => v === null)).toBe(true);
        expect(edges).toEqual([null, null, null]);
    });
});

describe("yEd GML groups", () => {
    it("paints an open group inside another group 20 darker in each channel than its file's color", async () => {
        // yEd 3.25: gml-specimen-groups' inner group #E0E0FF is drawn #CCCCEB, gml-synthetic-coverage's nested #F5F5F5
        // group #E1E1E1; a top-level group keeps its color
        const group = (id: number, x: number, fill: string, gid?: number): string =>
            `node [ id ${id} isGroup 1 graphics [ x ${x} y 0 w 100 h 60 type "roundrectangle" fill "${fill}" ]${gid === undefined ? "" : ` gid ${gid}`} ]`;
        const text = `Creator "yFiles" graph [ directed 1
${group(0, 0, "#F5F5F5")}
${group(1, 10, "#E0E0FF", 0)}
node [ id 2 graphics [ x 10 y 0 w 20 h 20 type "ellipse" fill "#C8C8C8" ] gid 1 ]
]`;
        const r = await registry.importGraph(text, { format: "gml", styles: true });
        if (!r.styles) {
            throw new Error("no styles");
        }
        const fill = [...resolveStyles(r.styles, "node", "fill", r.snapshot)];
        const byId = Object.fromEntries(fill.map((v, i) => [String(r.snapshot.ids.idOf(i)), v]));
        expect(byId).toMatchObject({ "0": "#f5f5f5", "1": "#cccceb", "2": "#c8c8c8" });
    });
});

describe("yEd GraphML lines with no color", () => {
    it("paints neither the line nor its arrowheads of a LineStyle with hasColor false", async () => {
        // yed-graphml-specimen-edges-lines line-has-color-false: yEd draws nothing between its two nodes
        const text = `<?xml version="1.0" encoding="UTF-8"?>
<graphml xmlns="http://graphml.graphdrawing.org/xmlns" xmlns:y="http://www.yworks.com/xml/graphml">
<key for="node" id="d6" yfiles.type="nodegraphics"/><key for="edge" id="d10" yfiles.type="edgegraphics"/>
<graph edgedefault="directed" id="G">${shape("a", 0)}${shape("b", 100)}
<edge source="a" target="b"><data key="d10"><y:PolyLineEdge><y:LineStyle hasColor="false" type="line" width="1.5"/><y:Arrows source="none" target="standard"/></y:PolyLineEdge></data></edge>
<edge source="a" target="b"><data key="d10"><y:PolyLineEdge><y:LineStyle color="#FF0000" type="line" width="1.5"/><y:Arrows source="none" target="standard"/></y:PolyLineEdge></data></edge>
</graph></graphml>`;
        const r = await registry.importGraph(text, { format: "graphml", styles: true });
        if (!r.styles) {
            throw new Error("no styles");
        }
        const { styles } = r;
        const edge = (property: "opacity" | "targetArrow"): unknown[] => [
            ...resolveStyles(styles, "edge", property, r.snapshot),
        ];
        expect(edge("opacity")).toEqual([0, null]);
        expect(edge("targetArrow")).toEqual(["none", "vee"]);
    });
});

describe("yEd GraphML ports inside a box", () => {
    it("starts a polyline where it leaves a box node's outline, from a port inside the node", async () => {
        // graphml-libcitygml-mapping e45: ports 18.5,-11.4 and -31.9,4.2 off the centers of two UML class boxes;
        // yEd draws the line only between the two boxes' sides, where the line between the ports crosses them
        const text = `<?xml version="1.0" encoding="UTF-8"?>
<graphml xmlns="http://graphml.graphdrawing.org/xmlns" xmlns:y="http://www.yworks.com/xml/graphml">
<key for="node" id="d6" yfiles.type="nodegraphics"/><key for="edge" id="d10" yfiles.type="edgegraphics"/>
<graph edgedefault="directed" id="G">
<node id="a"><data key="d6"><y:UMLClassNode><y:Geometry x="-50" y="-10" width="100" height="20"/></y:UMLClassNode></data></node>
<node id="b"><data key="d6"><y:ShapeNode><y:Geometry x="150" y="-10" width="100" height="20"/><y:Shape type="ellipse"/></y:ShapeNode></data></node>
<edge source="a" target="b"><data key="d10"><y:PolyLineEdge><y:Path sx="20" sy="-5" tx="0" ty="0"/></y:PolyLineEdge></data></edge>
<edge source="a" target="b"><data key="d10"><y:PolyLineEdge><y:Path sx="50" sy="0" tx="-30" ty="5"/></y:PolyLineEdge></data></edge>
</graph></graphml>`;
        const r = await registry.importGraph(text, { format: "graphml", styles: true });
        if (!r.styles) {
            throw new Error("no styles");
        }
        const source = resolveStyles(r.styles, "edge", "sourcePort", r.snapshot);
        const target = resolveStyles(r.styles, "edge", "targetPort", r.snapshot);
        // from 20,-5 toward the target's center 200,0 the line leaves the box at x 50, y -4.1667: its right side,
        // 0.4167 of the half height up
        expect(source[0]).toBe("1,0.4167");
        // a port on the outline stays; the ellipse's port inside it stays where the file puts it
        expect(source[1]).toBe("1,0");
        expect(target[1]).toBe("-0.6,-0.5");
    });
});

describe("yEd GraphML border alpha", () => {
    it("draws a border color's #RRGGBBAA alpha as the border's opacity", async () => {
        // yed-graphml-specimen-node-sizes-opacity border-alpha-40: #00000040 drawn black at 0.251
        const text = `<?xml version="1.0" encoding="UTF-8"?>
<graphml xmlns="http://graphml.graphdrawing.org/xmlns" xmlns:y="http://www.yworks.com/xml/graphml">
<key for="node" id="d6" yfiles.type="nodegraphics"/>
<graph edgedefault="directed" id="G">
<node id="a"><data key="d6"><y:ShapeNode><y:Geometry x="0" y="0" width="20" height="10"/><y:BorderStyle color="#00000040" type="line" width="3.0"/></y:ShapeNode></data></node>
</graph></graphml>`;
        const r = await registry.importGraph(text, { format: "graphml", styles: true });
        if (!r.styles) {
            throw new Error("no styles");
        }
        expect(resolveStyles(r.styles, "node", "borderColor", r.snapshot)[0]).toBe("#000000");
        expect(resolveStyles(r.styles, "node", "borderOpacity", r.snapshot)[0]).toBeCloseTo(0x40 / 255, 3);
    });
});

describe("yEd GraphML heads on a bend that sits on its port", () => {
    it("drops a polyline head whose bend sits on a port on or outside its node, and keeps one inside", async () => {
        // yEd 3.25.1's SVG export of these edges (issue #10881): with the bend beside a head on a port on the node's
        // outline or outside it, the leg to the port has no direction and yEd draws the head across the drawing, not at
        // its end, as in GML (gml-synthetic-coverage 7 -> 8); from a port inside the node yEd clips the route to the
        // outline first and draws the head there. Each edge: target, ports (sx sy tx ty), points, realizer.
        const edges: [string, string, string, string?][] = [
            // the target port on the box's side, its last bend on it; then the source's
            ["t", "-20 0 0 20", "0,60 110,60 110,20"],
            ["t", "0 20 40 0", "0,20 0,60 170,60"],
            // both ports outside the boxes; a diamond's bottom vertex
            ["t", "0 30 0 30", "0,30 0,60 110,60 110,30"],
            ["d", "-20 0 0 20", "0,60 110,60 110,20"],
            // kept: bends 10 off the ports; centered ports; ports inside the boxes; an arc, whose points are no bends;
            // a generic edge, which the rule does not cover
            ["t", "0 20 0 20", "0,30 0,60 110,60 110,30"],
            ["t", "0 0 0 0", "0,0 0,60 110,60 110,0"],
            ["t", "0 10 0 10", "0,10 0,60 110,60 110,10"],
            ["t", "0 30 0 30", "0,30 0,60 110,60 110,30", "ArcEdge"],
            ["t", "0 30 0 30", "0,30 0,60 110,60 110,30", "GenericEdge"],
        ];
        const node = (id: string, x: number, w: number, shape: string): string =>
            `<node id="${id}"><data key="d6"><y:ShapeNode><y:Geometry x="${x - w / 2}" y="-20" width="${w}" height="40"/><y:Shape type="${shape}"/></y:ShapeNode></data></node>`;
        const edge = ([t, ports, points, type = "PolyLineEdge"]: (typeof edges)[number]): string => {
            const [sx, sy, tx, ty] = ports.split(" ");
            const xy = points.split(" ").map((p) => `<y:Point x="${p.split(",")[0]}" y="${p.split(",")[1]}"/>`);
            return `<edge source="s" target="${t}"><data key="d10"><y:${type}><y:Path sx="${sx}" sy="${sy}" tx="${tx}" ty="${ty}">${xy.join("")}</y:Path><y:Arrows source="standard" target="white_diamond"/></y:${type}></data></edge>`;
        };
        const text = `<?xml version="1.0" encoding="UTF-8"?>
<graphml xmlns="http://graphml.graphdrawing.org/xmlns" xmlns:y="http://www.yworks.com/xml/graphml">
<key for="node" id="d6" yfiles.type="nodegraphics"/><key for="edge" id="d10" yfiles.type="edgegraphics"/>
<graph edgedefault="directed" id="G">
${node("s", 0, 40, "rectangle")}${node("t", 110, 80, "rectangle")}${node("d", 110, 80, "diamond")}
${edges.map(edge).join("\n")}
</graph></graphml>`;
        const r = await registry.importGraph(text, { format: "graphml", styles: true });
        const { styles } = r;
        if (!styles) {
            throw new Error("no styles");
        }
        const drawn = (property: "sourceArrow" | "targetArrow"): boolean[] =>
            [...resolveStyles(styles, "edge", property, r.snapshot)].map((v) => v !== "none");
        expect(drawn("sourceArrow")).toEqual([true, false, false, true, true, true, true, true, true]);
        expect(drawn("targetArrow")).toEqual([false, true, false, false, true, true, true, true, true]);
    });
});
