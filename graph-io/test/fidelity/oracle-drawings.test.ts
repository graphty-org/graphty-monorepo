/**
 * The three reference drawings the owner questioned (2026-10-17) are drawn correctly from their files, checked
 * geometrically against the file itself rather than by eye:
 *
 * - cx2-wp1449-tlr ("there are edges that aren't connected to nodes"): every line Cytoscape desktop drew ends on a
 *   node of the file. The lines that look loose end on WikiPathways anchors: 1-2 unit nodes with no label that sit
 *   on another interaction's line, which the file itself declares.
 * - dot-real-depcruise: every one of the file's edges is drawn, from its tail node's box to its head node's box.
 *   The tall, narrow shape is the file's own `rankdir="LR"` fitted into 1200 x 900.
 * - json-cyjs-perf ("a blob of grey nodes"): the file's style gives nodes no color, so Cytoscape.js draws its
 *   default gray (#999); each of the 500 circles sits at the file's position with the file's
 *   `mapData(weight, 0, 100, 10, 60)` size at the view's zoom, and every edge runs between two of them. The
 *   overlap is the file's: big nodes packed into a small preset layout.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { assert, describe, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const oracles = join(here, "oracles");
const corpus = join(here, "../corpus/styles");

type Point = [number, number];
interface Box {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** Every number in an SVG path or point list, in order. */
function numbers(text: string): number[] {
    return (text.match(/-?\d+(?:\.\d+)?(?:[eE]-?\d+)?/g) ?? []).map(Number);
}

/** How far a point lies outside a box centered at (x, y); 0 inside it. */
function outside(p: Point, b: Box): number {
    const dx = Math.max(Math.abs(p[0] - b.x) - b.w / 2, 0);
    const dy = Math.max(Math.abs(p[1] - b.y) - b.h / 2, 0);
    return Math.hypot(dx, dy);
}

function nearest(p: Point, boxes: Box[]): number {
    return Math.min(...boxes.map((b) => outside(p, b)));
}

/** The bounding box of a list of points. */
function boundsOf(values: number[]): Box {
    const xs = values.filter((_, i) => i % 2 === 0);
    const ys = values.filter((_, i) => i % 2 === 1);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 };
}

interface Cx2Node {
    id: number;
    x: number;
    y: number;
    v: Record<string, unknown>;
}

/** The WP1449 nodes as boxes in network units, sized as Cytoscape sizes them (bypass, then the Width / Height passthrough, then the default). */
function wp1449Boxes(): { boxes: Box[]; anchors: number; edges: number } {
    const aspects: Record<string, unknown> = {};
    for (const part of JSON.parse(readFileSync(join(corpus, "cx2/fidelity/wp1449-tlr.cx2"), "utf8")) as Record<
        string,
        unknown
    >[]) {
        Object.assign(aspects, part);
    }
    const bypass = new Map(
        (aspects.nodeBypasses as { id: number; v: Partial<Record<string, number>> }[]).map((b) => [b.id, b.v]),
    );
    const defaults = (aspects.visualProperties as { default: { node: Record<string, number> } }[])[0].default.node;
    let anchors = 0;
    const boxes = (aspects.nodes as Cx2Node[]).map((n) => {
        const b = bypass.get(n.id) ?? {};
        const w = b.NODE_WIDTH ?? (n.v.Width as number | undefined) ?? defaults.NODE_WIDTH;
        const h = b.NODE_HEIGHT ?? (n.v.Height as number | undefined) ?? defaults.NODE_HEIGHT;
        if (w <= 2 && !n.v.n) {
            anchors++;
        }
        return { x: n.x, y: n.y, w, h };
    });
    return { boxes, anchors, edges: (aspects.edges as unknown[]).length };
}

describe("the reference drawings the owner questioned are drawn correctly from their files", () => {
    it("cx2-wp1449-tlr: every line Cytoscape desktop drew ends on a node of the file", () => {
        const { boxes, anchors, edges } = wp1449Boxes();
        const svg = readFileSync(join(oracles, "cx2-wp1449-tlr.svg"), "utf8");
        // FreeHEP writes each stroke in its own group under the view transform, so its numbers are network units
        const lines: [Point, Point][] = [];
        for (const m of svg.matchAll(/<g transform="matrix\([^)]*\)">\s*<g ([^>]*)>\s*((?:<path[^>]*\/>\s*)+)/g)) {
            if (!m[1].includes('fill="none"')) {
                continue;
            }
            for (const d of m[2].matchAll(/d="([^"]*)"/g)) {
                if (d[1].trim().endsWith("z")) {
                    continue; // a closed outline: a node shape, not a line
                }
                const n = numbers(d[1]);
                const a: Point = [n[0], n[1]];
                const b: Point = [n[n.length - 2], n[n.length - 1]];
                if (Math.hypot(a[0] - b[0], a[1] - b[1]) >= 1) {
                    lines.push([a, b]);
                }
            }
        }
        assert.isAtLeast(lines.length, edges, "every edge of the file is drawn");
        // a line stops short of its node by its arrowhead (EDGE_TARGET_ARROW_SIZE 6 at line width up to 2)
        const arrow = 16;
        const loose = lines.filter(([a, b]) => nearest(a, boxes) > arrow || nearest(b, boxes) > arrow);
        assert.deepEqual(
            loose.map(([a, b]) => `${a.map(Math.round).join(",")} -> ${b.map(Math.round).join(",")}`),
            [],
            "lines whose end is on no node of the file",
        );
        // the ends that look loose are the file's own anchors (WikiPathways points on another line)
        assert.isAtLeast(anchors, 10);
    });

    it("dot-real-depcruise: every edge of the file runs from its tail node's box to its head node's box", () => {
        const svg = readFileSync(join(oracles, "dot-real-depcruise.svg"), "utf8");
        const source = readFileSync(join(corpus, "dot/fidelity/real-depcruise.gv"), "utf8");
        const unescape = (s: string): string => s.replaceAll("&#45;", "-").replaceAll("&gt;", ">");
        const nodes = new Map<string, Box>();
        for (const m of svg.matchAll(/<g id="node\d+" class="node">\s*<title>([^<]*)<\/title>([\s\S]*?)<text/g)) {
            const shape = /\s(?:points|d)="([^"]*)"/.exec(m[2]);
            assert.isNotNull(shape, `node ${m[1]} has a shape`);
            nodes.set(unescape(m[1]), boundsOf(numbers(shape[1])));
        }
        const fileEdges = source.match(/^\s*"[^"]+" -> "[^"]+"/gm) ?? [];
        const drawn = [...svg.matchAll(/<g id="edge\d+" class="edge">\s*<title>([^<]*)<\/title>([\s\S]*?)<\/g>/g)];
        assert.equal(drawn.length, fileEdges.length, "every edge of the file is drawn once");
        assert.include(source, 'rankdir="LR"', "the file asks for a left-to-right drawing");
        const gap = 4; // how far Graphviz stops a line or arrowhead short of a node: about its pen width
        const loose: string[] = [];
        for (const [, title, body] of drawn) {
            const [tail, head] = unescape(title).split("->");
            const path = numbers(/<path [^>]*d="([^"]*)"/.exec(body)?.[1] ?? "");
            const tip = numbers(/<polygon [^>]*points="([^"]*)"/.exec(body)?.[1] ?? "");
            const start: Point = [path[0], path[1]];
            const t = nodes.get(tail);
            const h = nodes.get(head);
            // the head end is the arrowhead: its tip stops short of the head node by the pen width (penwidth 2)
            const headGap = h ? Math.min(...tip.flatMap((v, i) => (i % 2 ? [] : [outside([v, tip[i + 1]], h)]))) : NaN;
            if (!t || !h || outside(start, t) > gap || !(headGap <= gap)) {
                loose.push(unescape(title));
            }
        }
        assert.deepEqual(loose, [], "edges whose ends are not on their own nodes");
    });

    it("json-cyjs-perf: every circle is a node of the file, at its position and its mapData size, in the default gray", () => {
        const file = JSON.parse(
            gunzipSync(readFileSync(join(corpus, "json/fidelity/cyjs-perf.json.gz"))).toString("utf8"),
        ) as {
            elements: { group: string; data: { weight: number }; position: { x: number; y: number } }[];
            style: { selector: string; style: Record<string, string> }[];
        };
        const meta = JSON.parse(readFileSync(join(oracles, "json-cyjs-perf.oracle.json"), "utf8")) as {
            observed: { zoom: number; pan: { x: number; y: number } };
        };
        const { zoom, pan } = meta.observed;
        const nodeStyle = file.style.find((s) => s.selector === "node")?.style ?? {};
        assert.notProperty(nodeStyle, "background-color", "the file gives nodes no color");
        assert.equal(nodeStyle.width, "mapData(weight, 0, 100, 10, 60)");
        const expected = file.elements
            .filter((e) => e.group === "nodes")
            .map((e) => ({
                x: e.position.x * zoom + pan.x,
                y: e.position.y * zoom + pan.y,
                r: ((10 + (Math.min(Math.max(e.data.weight, 0), 100) / 100) * 50) / 2) * zoom,
            }));
        const svg = readFileSync(join(oracles, "json-cyjs-perf.svg"), "utf8");
        const circles = [...svg.matchAll(/<path fill="(rgb\([^)]*\))"[^>]*d=" M ([-\d.e]+) ([-\d.e]+) A ([-\d.e]+) /g)];
        assert.equal(circles.length, expected.length, "one circle per node");
        const unmatched = expected.map(() => true);
        const strays: string[] = [];
        for (const [, fill, mx, my, rr] of circles) {
            assert.equal(fill, "rgb(153,153,153)", "Cytoscape.js's default node color, #999");
            const r = Number(rr);
            // the arc starts at angle 0, so the center is one radius to the left of its start
            const [cx, cy] = [Number(mx) - r, Number(my)];
            const i = expected.findIndex(
                (e, k) => unmatched[k] && Math.hypot(e.x - cx, e.y - cy) < 0.5 && Math.abs(e.r - r) < 0.5,
            );
            if (i < 0) {
                strays.push(`${cx.toFixed(1)},${cy.toFixed(1)} r ${r.toFixed(1)}`);
            } else {
                unmatched[i] = false;
            }
        }
        assert.deepEqual(strays, [], "circles that are no node of the file");
        const disks = expected;
        const lines = [...svg.matchAll(/<path fill="none"[^>]*d=" M ([-\d.e]+) ([-\d.e]+) L ([-\d.e]+) ([-\d.e]+)"/g)];
        assert.equal(lines.length, file.elements.filter((e) => e.group === "edges").length, "one line per edge");
        const inDisk = (x: number, y: number): boolean => disks.some((d) => Math.hypot(d.x - x, d.y - y) <= d.r + 0.5);
        const loose = lines.filter(
            ([, ax, ay, bx, by]) => !inDisk(Number(ax), Number(ay)) || !inDisk(Number(bx), Number(by)),
        );
        assert.equal(loose.length, 0, "edges with an end on no node");
    });
});
