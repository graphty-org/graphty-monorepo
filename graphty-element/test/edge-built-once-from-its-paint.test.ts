/**
 * @file An edge constructed from the placeholder paint builds its line once, from the paint its style pass gives it.
 *
 * WHY THIS MATTERS AT LOAD. Every edge of a load is constructed before the style pass that paints its row, from
 * the placeholder paint (`bootstrapEdgePaint`). Built from both, each edge took a line slot and a head cap from
 * the placeholder and gave them straight back when its real paint arrived: gephi-worldcup's 9,228 edges built
 * 18,456 lines, about 0.7 s of a load on one core (issue #10725).
 */
import { NullEngine, Scene } from "@babylonjs/core";
import { cloneDeep } from "lodash";
import { afterEach, assert, describe, it, vi } from "vitest";

import { Edge } from "../src/Edge";
import { SimpleLayoutEngine } from "../src/layout/LayoutEngine";
import { DataManager, dataManagerInternals } from "../src/managers/DataManager";
import { EventManager } from "../src/managers/EventManager";
import { DefaultGraphContext, type GraphContext } from "../src/managers/GraphContext";
import { LayoutManager, layoutManagerInternals } from "../src/managers/LayoutManager";
import { StatsManager } from "../src/managers/StatsManager";
import { bootstrapEdgePaint, bootstrapNodePaint, type EdgePaint } from "../src/managers/StylePainter";
import { ArrowCapBatch } from "../src/meshes/ArrowCapBatch";
import { EdgeLineBatch } from "../src/meshes/EdgeLineBatch";
import { MeshCache } from "../src/meshes/MeshCache";
import { Node } from "../src/Node";
import { Styles } from "../src/Styles";

class FixedTestLayout extends SimpleLayoutEngine {
    static override type = "fixed-test-edge-built-once";
    override scalingFactor = 1;
    override positions: Record<string | number, number[]> = { src: [0, 0, 0], dst: [5, 0, 0] };

    doLayout(): void {
        this.stale = false;
    }
}

let dispose: (() => void) | null = null;

afterEach(() => {
    vi.restoreAllMocks();
    dispose?.();
    dispose = null;
});

function harness(): { context: GraphContext; edge: () => Edge } {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const styles = Styles.default();
    const eventManager = new EventManager();
    const dataManager = new DataManager(eventManager, styles);
    const layoutManager = new LayoutManager(eventManager, dataManager, styles);
    const layoutEngine = new FixedTestLayout();
    layoutManagerInternals.setEngine(layoutManager, layoutEngine);
    const context = new DefaultGraphContext(
        () => styles,
        dataManager,
        layoutManager,
        new MeshCache(),
        scene,
        new StatsManager(eventManager),
        {},
    );
    dispose = (): void => {
        scene.dispose();
        engine.dispose();
    };
    for (const id of ["src", "dst"]) {
        const node = new Node(context, id, bootstrapNodePaint(), { id });
        dataManagerInternals.adoptNode(dataManager, node);
        dataManager.nodeCache.set(id, node);
        layoutEngine.addNode(node);
        node.update();
    }

    return {
        context,
        edge: (): Edge => {
            const edge = new Edge(context, "src", "dst", 0, bootstrapEdgePaint(), {});
            dataManagerInternals.adoptEdge(dataManager, edge);
            layoutEngine.addEdge(edge);
            return edge;
        },
    };
}

/** A paint unlike the placeholder: a wider red line, as a file's own style gives an edge. */
function filePaint(): EdgePaint {
    const style = cloneDeep(bootstrapEdgePaint().style);
    style.line = { ...style.line, color: "#ff0000", width: 3 };
    return { meshKey: "file|#ff0000|", style };
}

describe("an edge built from the placeholder paint", () => {
    it("builds its line and its head once, from the paint its style pass gives it", () => {
        const { edge: make } = harness();
        const lines = vi.spyOn(EdgeLineBatch.prototype, "acquire");
        const heads = vi.spyOn(ArrowCapBatch.prototype, "acquire");

        const edge = make();
        assert.strictEqual(lines.mock.calls.length + heads.mock.calls.length, 0, "nothing is built before its paint");

        edge.applySessionPaint(filePaint());
        edge.update();

        assert.strictEqual(lines.mock.calls.length, 1, "one line slot for one edge");
        assert.strictEqual(heads.mock.calls.length, 1, "one head cap for one edge");
        const batch = (edge as unknown as { lineBatch: EdgeLineBatch | null }).lineBatch;
        assert.isTrue(batch !== null && edge.mesh === batch.mesh, "drawn by the painted line's batch");
        assert.isNotNull(edge.arrowCap);
    });

    it("builds once from a paint equal to the placeholder", () => {
        const { edge: make } = harness();
        const lines = vi.spyOn(EdgeLineBatch.prototype, "acquire");

        const edge = make();
        edge.applySessionPaint({ meshKey: "s0|#a9a9a9|", style: cloneDeep(bootstrapEdgePaint().style) });

        assert.strictEqual(lines.mock.calls.length, 1);
        assert.isFalse(edge.mesh.isDisposed());
    });

    it("builds the placeholder when its line is read before any paint arrives", () => {
        const { edge: make } = harness();
        const lines = vi.spyOn(EdgeLineBatch.prototype, "acquire");

        const edge = make();
        const placeholder = edge.mesh;

        assert.strictEqual(lines.mock.calls.length, 1, "built on the read");
        assert.isFalse(placeholder.isDisposed());
        assert.isNotNull(edge.arrowCap, "with the placeholder's head");

        edge.applySessionPaint(filePaint());
        assert.strictEqual(lines.mock.calls.length, 2, "and replaced by its paint, as it always was");
    });
    it("disposed before any paint, takes nothing and leaves the shared placeholder batch drawing", () => {
        const { edge: make } = harness();
        const drawn = make();
        const shared = drawn.mesh;
        const unpainted = make();
        const lines = vi.spyOn(EdgeLineBatch.prototype, "acquire");
        const heads = vi.spyOn(ArrowCapBatch.prototype, "acquire");

        unpainted.dispose();

        assert.strictEqual(lines.mock.calls.length + heads.mock.calls.length, 0, "nothing built to dispose it");
        assert.isFalse(shared.isDisposed(), "the batch the other edge draws with is still drawing");
        assert.isFalse(drawn.mesh.isDisposed());
    });
});
