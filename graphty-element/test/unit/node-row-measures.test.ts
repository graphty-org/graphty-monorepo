/**
 * @file A `Node` and a row drawn with no `Node` (`ColumnRow`) measure the same paint the same way: each measure is one
 * pure function (`src/meshes/nodeMeasures.ts`) both call, and a repaint's effect is decided by one function for the
 * objects path, the batched path and the hand-over between them (issue #10873).
 */
import { type Mesh, NullEngine, RawTexture, Scene } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";

import type { NodeStyleConfig } from "../../src/config";
import { SimpleLayoutEngine } from "../../src/layout/LayoutEngine";
import { DataManager } from "../../src/managers/DataManager";
import { EventManager } from "../../src/managers/EventManager";
import { DefaultGraphContext } from "../../src/managers/GraphContext";
import { LayoutManager, layoutManagerInternals } from "../../src/managers/LayoutManager";
import { StatsManager } from "../../src/managers/StatsManager";
import type { NodePaint } from "../../src/managers/StylePainter";
import { MeshCache } from "../../src/meshes/MeshCache";
import { ColumnRow, NodeBatches } from "../../src/meshes/NodeBatch";
import { type RepaintEffect, repaintEffect, type RepaintFacts, roundRadiusOf } from "../../src/meshes/nodeMeasures";
import { NodeMesh } from "../../src/meshes/NodeMesh";
import { collectResizedNodes, Node, nodeResizedFrom } from "../../src/Node";
import { Styles } from "../../src/Styles";

/** A layout that keeps every node where it is, and counts how often a resize woke it. */
class StillLayout extends SimpleLayoutEngine {
    static override type = "still-test";
    wakes = 0;

    /**
     * Count a wake.
     * @returns False: it stays settled.
     */
    override wakeForResize(): boolean {
        this.wakes++;
        return false;
    }

    /** Nothing to lay out. */
    doLayout(): void {
        this.stale = false;
    }
}

let dispose: (() => void) | null = null;

afterEach(() => {
    dispose?.();
    dispose = null;
});

/**
 * Build a `Node` for a style on a NullEngine scene, and a `ColumnRow` for the same paint drawn from the source mesh
 * the node draws from.
 * @param style - The style.
 * @returns The two.
 */
function nodeAndRow(style: NodeStyleConfig): { node: Node; row: ColumnRow; layout: StillLayout } {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const styles = Styles.default();
    const events = new EventManager();
    const data = new DataManager(events, styles);
    const layout = new LayoutManager(events, data, styles);
    const still = new StillLayout();
    layoutManagerInternals.setEngine(layout, still);
    const context = new DefaultGraphContext(
        () => styles,
        data,
        layout,
        new MeshCache(),
        scene,
        new StatsManager(events),
        {},
    );
    dispose = (): void => {
        scene.dispose();
        engine.dispose();
    };
    const paint: NodePaint = { meshKey: `measure:${JSON.stringify(style)}`, style, color: null };
    const node = new Node(context, "n", paint, { id: "n" });
    return { node, row: new ColumnRow(0, paint, node.drawnSourceMesh as Mesh), layout: still };
}

const STYLES: Record<string, NodeStyleConfig> = {
    sphere: { shape: { type: "sphere", size: 1.5 }, texture: { color: "#6366F1" } },
    icosphere: { shape: { type: "icosphere", size: 1 }, texture: { color: "#6366F1" } },
    box: { shape: { type: "box", size: 2 }, texture: { color: "#6366F1" } },
    tetrahedron: { shape: { type: "tetrahedron", size: 1 }, texture: { color: "#6366F1" } },
    cylinder: { shape: { type: "cylinder", size: 1 }, texture: { color: "#6366F1" } },
    translucent: {
        shape: { type: "sphere", size: 1 },
        texture: { color: { colorType: "solid", value: "#6366F1", opacity: 0.5 } },
    },
    wireframe: { shape: { type: "box", size: 1 }, texture: { color: "#6366F1" }, effect: { wireframe: true } },
};

describe("a Node and a ColumnRow of one paint", () => {
    for (const [name, style] of Object.entries(STYLES)) {
        it(`measure a ${name} to the same doubles`, () => {
            const { node, row } = nodeAndRow(style);
            assert.strictEqual(row.roundRadius, node.roundRadius, "round radius");
            assert.strictEqual(
                node.roundRadius !== null,
                name === "sphere" || name === "icosphere" || name === "translucent",
            );
            assert.isAbove(node.drawnBoundingRadius, 0);
            assert.deepEqual({ ...row.drawnHalfExtents }, { ...node.drawnHalfExtents }, "half extents");
            assert.strictEqual(row.drawnBoundingRadius, node.drawnBoundingRadius, "bounding radius");
            assert.strictEqual(row.paintedOpacity, node.paintedOpacity, "painted opacity");
            assert.strictEqual(row.batchLook, node.batchLook, "batch look");
        });
    }
});

describe("a Node and a ColumnRow under a border drawn in from the outline", () => {
    // A batched row ended its edges the border's whole width past its fill, a `Node` less along a slanted side, so a
    // bordered node's edges drew a pixel apart on the two render paths (issue #11706).
    for (const type of ["triangle", "ellipse", "rectangle"] as const) {
        for (const position of ["inside", "center"] as const) {
            it(`stop a line at the same place on a ${type}, border ${position}`, () => {
                const { node, row } = nodeAndRow({
                    shape: { type, size: 2 },
                    texture: { color: "#6366F1" },
                    border: { width: 0.4, color: "#000000", position },
                });
                assert.isAbove(row.borderReach, 0);
                assert.strictEqual(row.borderReach, node.borderReach, "border reach");
                const reaches = [0, 0.4, 1, Math.PI / 2, 2.5].map((angle) =>
                    row.borderReachAlong({ x: Math.cos(angle), y: Math.sin(angle), z: 0 }),
                );
                if (type !== "rectangle") {
                    assert.isTrue(
                        reaches.some((reach) => reach !== row.borderReach),
                        "a slanted side ends a line off the border's whole width",
                    );
                }
                for (const angle of [0, 0.4, 1, Math.PI / 2, 2.5]) {
                    const dir = { x: Math.cos(angle), y: Math.sin(angle), z: 0 };
                    assert.strictEqual(row.borderReachAlong(dir), node.borderReachAlong(dir), `at ${String(angle)}`);
                }
            });
        }
    }
});

describe("roundRadiusOf", () => {
    const one = { x: 1, y: 1, z: 1 };
    const box = (x: number, y: number, z: number, cz = 0): { extendSize: typeof one; center: typeof one } => ({
        extendSize: { x, y, z },
        center: { x: 0, y: 0, z: cz },
    });

    it("measures a round shape's box half-width under its scale", () => {
        assert.strictEqual(roundRadiusOf("sphere", box(0.5, 0.5, 0.5), { x: 2, y: 2, z: 2 }), 1);
    });

    it("is null for a shape that is not round, a stretched box, an off-center box or an uneven scale", () => {
        assert.isNull(roundRadiusOf("box", box(0.5, 0.5, 0.5), one));
        assert.isNull(roundRadiusOf(undefined, box(0.5, 0.5, 0.5), one));
        assert.isNull(roundRadiusOf("sphere", box(0.5, 0.6, 0.5), one));
        assert.isNull(roundRadiusOf("sphere", box(0.5, 0.5, 0.5, 0.1), one));
        assert.isNull(roundRadiusOf("sphere", box(0.5, 0.5, 0.5), { x: 1, y: 2, z: 1 }));
        assert.isNull(roundRadiusOf("sphere", box(0, 0, 0), one));
    });

    it("ignores a depth scale that differs only when flat", () => {
        const deep = { x: 1, y: 1, z: 3 };
        assert.isNull(roundRadiusOf("icosphere", box(0.5, 0.5, 0.5), deep));
        assert.strictEqual(roundRadiusOf("icosphere", box(0.5, 0.5, 0.5), deep, true), 0.5);
    });
});

describe("repaintEffect", () => {
    const star = { type: "star", size: 1 };
    const cases: [string, RepaintFacts, RepaintFacts, RepaintEffect][] = [
        ["nothing changed", { shape: star, opacity: 1 }, { shape: { ...star }, opacity: 1 }, "none"],
        ["a new shape", { shape: star }, { shape: { type: "box", size: 1 } }, "resize"],
        ["a new border", { border: { width: 1 } }, { border: { width: 2 } }, "resize"],
        ["a new size", { size: { width: 1, height: 1 } }, { size: { width: 2, height: 1 } }, "resize"],
        ["a new shape and opacity", { shape: star, opacity: 1 }, { shape: { type: "box" }, opacity: 0.5 }, "resize"],
        ["opaque to translucent", { shape: star, opacity: 1 }, { shape: star, opacity: 0.5 }, "edgeEnds"],
        ["translucent to opaque", { opacity: 0 }, {}, "edgeEnds"],
        ["translucent to translucent", { opacity: 0.2 }, { opacity: 0.7 }, "none"],
    ];
    for (const [name, before, after, expected] of cases) {
        it(name, () => {
            assert.strictEqual(repaintEffect(before, after), expected);
        });
    }

    it("compares with the equality it is handed", () => {
        assert.strictEqual(
            repaintEffect({ shape: star }, { shape: { ...star } }, (a, b) => a === b),
            "resize",
        );
    });
});

const OPAQUE: NodeStyleConfig = { shape: { type: "sphere", size: 1 }, texture: { color: "#6366F1" } };
const TRANSLUCENT: NodeStyleConfig = {
    shape: { type: "sphere", size: 1 },
    texture: { color: { colorType: "solid", value: "#6366F1", opacity: 0.5 } },
};
const RECOLORED: NodeStyleConfig = { shape: { type: "sphere", size: 1 }, texture: { color: "#22C55E" } };

describe("a batched row repainted at the same size", () => {
    /**
     * A `NodeBatches` over a NullEngine scene whose host counts what `paintRow` tells it.
     * @returns The batches and the counts.
     */
    function countingBatches(): { batches: NodeBatches; resized: number[]; edgeEnds: number[] } {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const cache = new MeshCache();
        const resized: number[] = [];
        const edgeEnds: number[] = [];
        const rows = 4;
        const batches = new NodeBatches(
            {
                cache,
                places: {
                    positionTexture: RawTexture.CreateRGBATexture(new Float32Array(4 * rows), rows, 1, scene),
                    rows,
                    rowPosition: new Float32Array(4 * rows),
                    measure: () => undefined,
                },
                root: () => null,
                view: () => ({ flatOutline: false, sizeSpace: "scene" }),
                nodes: () => [],
                sourceOf: ({ meshKey, style }) =>
                    NodeMesh.source(
                        cache,
                        { styleId: meshKey, is2D: false, size: style.shape?.size ?? 0 },
                        {
                            shape: style.shape,
                            texture: style.texture,
                            effect: style.effect,
                            border: style.border,
                            picture: null,
                        },
                        scene,
                    ),
                meshesChanged: () => undefined,
                resized: (row) => resized.push(row),
                edgeEndsChanged: (row) => edgeEnds.push(row),
            },
            scene,
        );
        dispose = (): void => {
            batches.dispose();
            scene.dispose();
            engine.dispose();
        };
        return { batches, resized, edgeEnds };
    }

    const paint = (name: string, style: NodeStyleConfig): NodePaint => ({ meshKey: name, style, color: null });

    it("tells the edges to measure their ends when it turns translucent, and wakes no layout", () => {
        const { batches, resized, edgeEnds } = countingBatches();
        assert.isTrue(batches.paintRow(0, paint("opaque", OPAQUE)));
        resized.length = 0;
        assert.isTrue(batches.paintRow(0, paint("translucent", TRANSLUCENT)));
        assert.deepEqual(edgeEnds, [0]);
        assert.deepEqual(resized, []);
        assert.isTrue(batches.paintRow(0, paint("opaque", OPAQUE)));
        assert.deepEqual(edgeEnds, [0, 0], "turning opaque again");
        assert.deepEqual(resized, []);
    });

    it("tells no one when only its color changed", () => {
        const { batches, resized, edgeEnds } = countingBatches();
        assert.isTrue(batches.paintRow(0, paint("opaque", OPAQUE)));
        resized.length = 0;
        assert.isTrue(batches.paintRow(0, paint("recolored", RECOLORED)));
        assert.deepEqual(edgeEnds, []);
        assert.deepEqual(resized, []);
    });
});

describe("nodeResizedFrom, a batched row handed over to a Node", () => {
    it("re-measures the node's edge ends when the row was translucent and the node is opaque, waking no layout", () => {
        const { node, layout } = nodeAndRow(OPAQUE);
        const touched = collectResizedNodes(() => {
            nodeResizedFrom(node, TRANSLUCENT, OPAQUE);
        });
        assert.isTrue(touched.has(node));
        assert.strictEqual(layout.wakes, 0);
    });

    it("tells no one when the row and the node are both opaque at one shape", () => {
        const { node, layout } = nodeAndRow(OPAQUE);
        const touched = collectResizedNodes(() => {
            nodeResizedFrom(node, RECOLORED, OPAQUE);
        });
        assert.strictEqual(touched.size, 0);
        assert.strictEqual(layout.wakes, 0);
    });

    it("wakes the layout when the shape changed", () => {
        const { node, layout } = nodeAndRow(OPAQUE);
        const touched = collectResizedNodes(() => {
            nodeResizedFrom(node, { ...OPAQUE, shape: { type: "box", size: 1 } }, OPAQUE);
        });
        assert.isTrue(touched.has(node));
        assert.strictEqual(layout.wakes, 1);
    });
});
