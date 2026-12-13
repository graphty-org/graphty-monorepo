/**
 * The ranged upload switch following a time window onto a new Babylon scene: a real session and a
 * real UpdateManager, with stand-ins for `Node` and `Edge`.
 *
 * Why stand-ins here (issue #264): opening the WebGPU engine moves the graph to a new scene, which
 * only a GPU lane can do and no consumer can order after a window.
 * test/browser/batch-partial-upload.test.ts turns the switch on in an element.
 */
import type { Scene as BabylonScene } from "@babylonjs/core";
import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../session";
import type { DataManager } from "../../src/managers/DataManager";
import type { GraphContext } from "../../src/managers/GraphContext";
import type { LayoutManager } from "../../src/managers/LayoutManager";
import type { StatsManager } from "../../src/managers/StatsManager";
import { UpdateManager, type ViewMasks } from "../../src/managers/UpdateManager";
import { batchUploadFrames } from "../../src/meshes/FrameRoster";
import type { NodeRenderState } from "../../src/Node";
import type { ElementSession } from "../../src/session/types";
import { Styles } from "../../src/Styles";

const NODES = 20;
const EDGES = 100;

/** A node as the pass sees it. */
class CountingNode {
    state: NodeRenderState = "visible";
    selected = false;
    stateWrites = 0;
    readonly drawnPosition = { x: 0, y: 0, z: 0 };

    constructor(readonly index: number) {}

    update(): void {
        // Nothing is drawn here.
    }

    setRenderState(next: NodeRenderState): boolean {
        this.stateWrites += 1;
        const changed = this.state !== next;
        this.state = next;
        return changed;
    }

    setSelected(next: boolean): boolean {
        const changed = this.selected !== next;
        this.selected = next;
        return changed;
    }

    /** Drawn from a shared batch with no label or overlay: no mesh of its own to toggle. */
    togglesOwnMeshes(): boolean {
        return false;
    }
}

/** An edge as the pass sees it. */
class CountingEdge {
    visible = true;
    selected = false;
    visibleWrites = 0;
    updates = 0;
    /** What a revealed edge's first update draws from: it was not placed while it was hidden. */
    placed = true;

    constructor(readonly index: number) {}

    setRenderVisible(next: boolean): boolean {
        this.visibleWrites += 1;
        const changed = this.visible !== next;
        this.visible = next;
        this.placed &&= !(changed && next);
        return changed;
    }

    setSelected(next: boolean): boolean {
        const changed = this.selected !== next;
        this.selected = next;
        return changed;
    }

    supportEdge(): object | null {
        return null;
    }

    /** Drawn from shared batches, as the edges a time window moves are: no mesh of its own to toggle. */
    togglesOwnMeshes(): boolean {
        return false;
    }

    update(): void {
        this.updates += 1;
        this.placed = true;
    }

    /** A selection change places the edge again; nothing is cached here to measure again. */
    invalidatePositionCache(): void {
        // Nothing cached.
    }
}

/** The renderer over a session. */
interface Scene {
    readonly session: ElementSession;
    readonly manager: UpdateManager;
    readonly nodes: readonly CountingNode[];
    readonly edges: readonly CountingEdge[];
    /** The Babylon scene the manager is on now. */
    babylon(): BabylonScene;
    /** Move the manager to a new Babylon scene, as opening the WebGPU engine does. */
    replaceBabylon(): void;
}

/**
 * A graph of edges timed 0 to `EDGES - 1`, with a renderer following the masks the element binds.
 * @param overrides - Replaces what the renderer binds.
 * @returns The scene.
 */
async function sceneOf(overrides: Partial<ViewMasks> = {}): Promise<Scene> {
    const session = createGraphSession() as ElementSession;
    const data = {
        directed: true,
        nodes: Array.from({ length: NODES }, (_, at) => ({ id: `n${String(at)}` })),
        edges: Array.from({ length: EDGES }, (_, at) => ({
            source: `n${String(at % NODES)}`,
            target: `n${String((at * 7 + 1 + Math.floor(at / NODES)) % NODES)}`,
            t: at,
        })),
    };
    await session.data.import({ type: "json", config: { data: JSON.stringify(data) } });
    await session.time.setField({ edges: { start: "t" } });

    const graph = session.data.snapshot();
    const nodes = Array.from({ length: graph.nodeCount }, (_, at) => new CountingNode(at));
    const edges = Array.from({ length: graph.edgeCount }, (_, at) => new CountingEdge(at));
    const dataManager = {
        nodes: new Map(nodes.map((node) => [graph.ids.idOf(node.index), node])),
        // Every node is built here, as under renderPath "objects"; the mask walk reads the built ones.
        nodeMap: {
            built: () => nodes.values(),
            builtView: () => new Map(nodes.map((node) => [node.index, node])),
            builtOf: (id: string) => nodes[graph.ids.indexOf(id)],
        },
        nodeIdAtRow: (row: number) => graph.ids.idOf(row),
        lateNodeVersions: 0,
        edges: new Map(edges.map((edge) => [edge.index, edge])),
        // Every edge is built too; the mask walk reads the built ones.
        edgeMap: { builtView: () => new Map(edges.map((edge) => [edge.index, edge])) },
        nodesByIndex: nodes,
        edgesByIndex: edges,
        nodeVersion: 0,
        edgeVersion: 0,
        drawHeld: false,
        // The edge pass holds the store's direction setting while it places edges; this graph has no setting to hold.
        store: { withSettingHeld: <T>(work: () => T): T => work() },
        supportPoints: { update: () => false, hasEdges: false, pointOf: () => null },
    } as unknown as DataManager;
    const observable = { add: () => null, remove: () => true };
    const newBabylon = (): BabylonScene =>
        ({
            onAfterRenderObservable: observable,
            onBeforeRenderObservable: observable,
            onBeforeDrawPhaseObservable: observable,
            onNewMeshAddedObservable: observable,
            onMeshRemovedObservable: observable,
            getEngine: () => ({ onResizeObservable: observable }),
        }) as unknown as BabylonScene;
    let babylon = newBabylon();
    const monitor = { beginMonitoring: () => undefined, endMonitoring: () => undefined };
    const manager = new UpdateManager(
        null as never,
        { edgeUpdate: monitor, nodeUpdate: monitor } as unknown as StatsManager,
        { nodes, edges, placeGroups: () => undefined } as unknown as LayoutManager,
        dataManager,
        null as never,
        { getScene: () => babylon, getStyles: () => Styles.default() } as unknown as GraphContext,
    );
    manager.bindViewMasks({
        selection: { nodes: () => session.selection.nodeMembers(), edges: () => session.selection.edgeMembers() },
        // What the element binds (Graph.ts).
        visibility: session.visibility.drawnMasks,
        showContext: () => session.visibility.showContext,
        ghost: () => false,
        ...overrides,
    });

    return {
        session,
        manager,
        nodes,
        edges,
        babylon: () => babylon,
        replaceBabylon() {
            babylon = newBabylon();
            manager.rebindScene(null as never);
        },
    };
}

describe("the ranged upload switch", () => {
    it("turns on in the new scene when the engine changes with a window in force", async () => {
        const scene = await sceneOf({ timeWindow: () => true });
        scene.manager.syncViewMasks();
        assert.isTrue(batchUploadFrames.rangedUploads(scene.babylon()).on);

        scene.replaceBabylon();
        assert.isFalse(batchUploadFrames.rangedUploads(scene.babylon()).on, "a new scene starts off");
        scene.manager.syncViewMasks();
        assert.isTrue(batchUploadFrames.rangedUploads(scene.babylon()).on);
    });
});
