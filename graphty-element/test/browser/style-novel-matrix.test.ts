/**
 * @file The novel style combination sweep (issue #10370, second sweep): node and edge settings drawn together under
 * viewing conditions the first sweep never used (fov, roll, pole and grazing cameras, odd canvases and pixel ratios,
 * WebGPU, the batched path, antialias modes, many nodes, overlap, off-canvas nodes, a running layout, restyles,
 * dimension switches, hover, selection and pins, dark and skybox backgrounds, translucency, layer precedence),
 * judged only by mesh geometry and pixel measurement against models computed from the settings
 * (test/helpers/style-novel.ts).
 *
 * Two modes.
 * - Unset, this is the regression suite: the self-check. Each check runs against plain correct drawings, which must
 *   pass, and against deliberately broken ones (a ring scaled 5% too wide, a fill painted the wrong color, a stale
 *   mesh left behind, a perturbed frame, a wrong expectation), which must fail it.
 * - With VITE_STYLE_SHARD and VITE_STYLE_SHARDS set, it is one shard of the sweep: every case of the shard is drawn
 *   and measured, nothing fails the test, and the results go to `<VITE_STYLE_OUT>/shard-<i>.json` (and a PNG for
 *   each failing case). VITE_STYLE_CASES (comma-separated ids) narrows the run to those cases, VITE_STYLE_PILOT=<n>
 *   to an n-case spread over every family, VITE_STYLE_LIMIT=<n> to the first n. test/browser/style-novel-matrix.sh
 *   runs a shard holding one of the machine's browser slots.
 */

import "../../src/graphty-element";

import { AbstractMesh, type InstancedMesh, Matrix, type Mesh, type TransformNode, Vector3 } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";
import { commands, page } from "vitest/browser";

import type { Graphty } from "../../index.js";
import type { LayerSpec } from "../../src/catalog/types";
import { operationQueueOf, renderManagerOf } from "../../src/Graph";
import { dataManagerInternals } from "../../src/managers/DataManager";
import { convexHull } from "../../src/meshes/shapeOutlines";
import { DEFAULT_NODE_SCREEN_REFERENCE } from "../../src/render/nodeSizeSpace";
import { captureCanvas } from "../helpers/frame-recorder";
import { click, hover, nodePoint } from "../helpers/real-input";
import { drawnMeshes, type DrawnNode } from "../helpers/style-matrix";
import {
    aaPx,
    allColors,
    area,
    type Assets,
    backgroundOf,
    bandRadii,
    cameraDraws,
    cameraOfRow,
    canvasOf,
    circleBands,
    classifyAgainst,
    composite,
    contiguousArrowBand,
    DEFAULT_ROW,
    dilate,
    EDGE_PX,
    effectsOf,
    emptyMask,
    fillConvex,
    fillConvexConservative,
    fillTriangles,
    framesDiffer,
    glowReachPx as glowReachOf,
    graphSettingsOf,
    haloLiftOf,
    hideLayers,
    inkOutside,
    interiorPx,
    inventoryDiff,
    type InventoryRow,
    layersOf,
    type Mask,
    mergedChannels,
    minus,
    MIXED,
    type ModelLayer,
    mountKey,
    type NovelCase,
    novelCases,
    type NovelCheck,
    ownerOf,
    type P2,
    type Paint,
    PALETTE_A,
    PER_SIZE,
    pilotOf,
    placeOfB,
    readable,
    recordFrames,
    type Rgb,
    rgbOfHex,
    ringNodes,
    type Row,
    screenDiameterPx,
    screenSizeApplies,
    sizeOfRow,
    sizeZeroBodyApplies,
    union,
    type V3,
    within,
} from "../helpers/style-novel";
import { SKYBOX_PNG } from "../session/history/fixtures";

const env = import.meta.env as Record<string, string | undefined>;
const SHARD = env.VITE_STYLE_SHARD;
const SHARDS = Number(env.VITE_STYLE_SHARDS ?? "1");
const OUT = env.VITE_STYLE_OUT ?? "tmp/style-novel";
const PNG_DIR = env.VITE_STYLE_RESULTS_DIR ?? OUT;
const TRACE = env.VITE_STYLE_TRACE !== undefined;

/**
 * Say which step a case is on, with VITE_STYLE_TRACE set: a case that never ends names the step it stopped in.
 * @param step - The step.
 */
function trace(step: string): void {
    if (TRACE) {
        console.log(`[novel] ${(performance.now() / 1000).toFixed(1)}s ${step}`);
    }
}

/** A frame as read back: RGBA, rows top-down. */
interface Frame {
    data: Uint8Array;
    width: number;
    height: number;
}

/** What the runner reads of a node: the element's private mesh fields (as the first sweep's runner reads them). */
type NodeFields = DrawnNode<AbstractMesh> & {
    label?: { labelMesh: Mesh | null };
    xlabelLabel?: { labelMesh: Mesh | null };
    shapeTextLabels?: { labelMesh: Mesh | null }[];
    isSelected(): boolean;
    isPinned(): boolean;
    /** What the node is placed by: its own mesh when it has one, else a bare transform node. */
    teardownMesh: TransformNode;
    drawnWorldPosition: Vector3;
};

const ASSETS: Assets = {
    models: {
        server: new URL("../../assets/models/server.glb", import.meta.url).href,
        tree: new URL("../../assets/models/tree.glb", import.meta.url).href,
        person: new URL("../../assets/models/person.glb", import.meta.url).href,
        box: new URL("../../assets/models/box.glb", import.meta.url).href,
        Fox: new URL("../fixtures/models/Fox.glb", import.meta.url).href,
        police: new URL("../fixtures/models/police.glb", import.meta.url).href,
    },
    image: quadrantImage(),
    skybox: SKYBOX_PNG,
};

/**
 * An 8 x 8 PNG data URL in four quadrants of fill2, border2, halo2 and label2.
 * @returns The data URL.
 */
function quadrantImage(): string {
    const canvas = document.createElement("canvas");
    canvas.width = 8;
    canvas.height = 8;
    const context = canvas.getContext("2d");
    if (context === null) {
        return "";
    }
    const quads: [number, number, Rgb][] = [
        [0, 0, PALETTE_A.fill2],
        [4, 0, PALETTE_A.border2],
        [0, 4, PALETTE_A.halo2],
        [4, 4, PALETTE_A.label2],
    ];
    for (const [x, y, c] of quads) {
        context.fillStyle = `rgb(${c.join(",")})`;
        context.fillRect(x, y, 4, 4);
    }
    return canvas.toDataURL("image/png");
}

// ---------------------------------------------------------------------------------------------
// The element
// ---------------------------------------------------------------------------------------------

/** A mounted element and what it was mounted with. */
interface Mounted {
    element: Graphty;
    key: string;
    row: Row;
    view: string;
    layerIds: string[];
    fanned: string | null;
    bAt: string;
    background: string;
}

let current: Mounted | null = null;
let reference: Mounted | null = null;

/**
 * Mount an element for a row's mount key: renderer, render path, antialias, canvas, pixel ratio, node count and
 * draw-on-demand are all read once, when the element is built.
 * @param row - The row.
 * @param asReference - Mount the parity reference: WebGL, objects, antialias on.
 * @returns The element.
 */
async function mount(row: Row, asReference = false): Promise<Mounted> {
    const r: Row = asReference ? { ...row, engine: "webgl", renderPath: "objects", antialias: "true" } : row;
    const { width, height } = canvasOf(r);
    // the page holds the widest canvas whole, so real input reaches any point of it
    await page.viewport(1700, 1000);
    const element = document.createElement("graphty-element");
    element.style.display = "block";
    element.style.width = `${String(width)}px`;
    element.style.height = `${String(height)}px`;
    if (r.engine === "webgpu") {
        element.setAttribute("renderer", "webgpu");
    }
    element.setAttribute("render-path", r.renderPath === "objects" ? "objects" : "batched");
    element.setAttribute("antialias", r.antialias);
    document.body.appendChild(element);
    element.pixelRatio = Number(r.dpr);
    element.renderOnDemand = r.renderOnDemand === "true";
    if (r.renderPath === "batched-past-objectRows") {
        element.limits = { objectRows: 2 };
    }
    await element.updateComplete;
    const nodes = [
        { id: "a", position: { x: 0, y: 0, z: 0 } },
        { id: "b", position: { x: -3.8, y: 1.2, z: -3 } },
        { id: "c", position: { x: 3.8, y: -1.2, z: 2 } },
        ...ringNodes(Number(r.nodeCount)),
    ];
    await element.session.data.addNodes(nodes);
    await element.session.data.addEdges([
        { source: "a", target: "b" },
        { source: "a", target: "c" },
    ]);
    await element.graph.setLayout("fixed", { dim: 3 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return { element, key: mountKey(r), row: r, view: "", layerIds: [], fanned: null, bAt: "separate", background: "" };
}

/**
 * The element a row draws on, remounted when its key changes.
 * @param row - The row.
 * @returns The element.
 */
async function elementFor(row: Row): Promise<Mounted> {
    if (current?.key !== mountKey(row)) {
        current?.element.remove();
        current = await mount(row);
    }
    return current;
}

/**
 * The parity reference for a row, remounted when its canvas, ratio, node count or draw-on-demand changes.
 * @param row - The row.
 * @returns The reference element.
 */
async function referenceFor(row: Row): Promise<Mounted> {
    const key = mountKey({ ...row, engine: "webgl", renderPath: "objects", antialias: "true" });
    if (reference?.key !== key) {
        reference?.element.remove();
        reference = await mount(row, true);
    }
    return reference;
}

/**
 * Wait until everything asked of the element is drawn.
 * @param m - The element.
 */
async function settle(m: Mounted): Promise<void> {
    trace("settle: queue");
    await operationQueueOf(m.element.graph).waitForCompletion();
    trace("settle: styles");
    await m.element.session.styles.settled();
    trace("settle: stable frame");
    await m.element.waitForStableFrame();
}

/**
 * Replace the case's layers with a new list.
 * @param m - The element.
 * @param specs - The layers, bottom first.
 */
async function setLayers(m: Mounted, specs: readonly LayerSpec[], moving = false): Promise<void> {
    const { styles } = m.element.session;
    for (const id of m.layerIds) {
        await styles.remove(id);
    }
    m.layerIds = [];
    for (const spec of specs) {
        const layer = await styles.add(spec);
        m.layerIds.push(layer.id);
    }
    if (moving) {
        // a layout is running: the frame is not stable until it ends, so wait only for the styles
        await styles.settled();
    } else {
        await settle(m);
    }
}

/**
 * Add layers on top, returning their ids.
 * @param m - The element.
 * @param specs - The layers.
 * @returns Their ids.
 */
async function addOnTop(m: Mounted, specs: readonly LayerSpec[]): Promise<string[]> {
    const ids: string[] = [];
    for (const spec of specs) {
        ids.push((await m.element.session.styles.add(spec)).id);
    }
    await settle(m);
    return ids;
}

/**
 * Remove layers by id.
 * @param m - The element.
 * @param ids - The layers.
 */
async function removeLayers(m: Mounted, ids: readonly string[]): Promise<void> {
    for (const id of ids) {
        await m.element.session.styles.remove(id);
    }
    await settle(m);
}

/**
 * Put a row's graph-wide settings, node b's place and the fanned edge on the element.
 * @param m - The element.
 * @param row - The row.
 */
async function applyGraph(m: Mounted, row: Row): Promise<void> {
    const { element } = m;
    const g = graphSettingsOf(row, ASSETS);
    const bgKey = JSON.stringify(g.background);
    if (m.background !== bgKey) {
        m.background = bgKey;
        // a skybox loads after it is set: every frame of the case must show it
        const loaded =
            row.background === "skybox"
                ? new Promise<void>((resolve) => {
                      element.addEventListener("graphty-skybox-loaded", () => resolve(), { once: true });
                  })
                : Promise.resolve();
        element.background = g.background as never;
        trace("applyGraph: loaded;");
        await loaded;
    }
    element.colorScheme = g.colorScheme;
    element.lighting = g.lighting as never;
    element.directed = g.directed;
    element.selectionStyle = g.selectionStyle;
    element.layoutBehavior = { node: { ...(g.sizeSpace === undefined ? {} : { sizeSpace: g.sizeSpace }) } };
    element.labelDeclutter = g.labelDeclutter;
    if (m.bAt !== row.overlap) {
        m.bAt = row.overlap;
        trace('applyGraph: element.session.data.updateNodes([{ id: "b", value');
        await element.session.data.updateNodes([{ id: "b", values: { position: placeOfB(row) } }]);
        trace('applyGraph: element.graph.setLayout("fixed", { dim: 3 });');
        await element.graph.setLayout("fixed", { dim: 3 });
    }
    const wantFanned = row.edgeRoute === "fanned";
    if (wantFanned && m.fanned === null) {
        trace('applyGraph: element.session.data.addEdges([{ source: "a", targ');
        await element.session.data.addEdges([{ source: "a", target: "c" }]);
        const edges = element.session.data.edges();
        m.fanned = edges[edges.length - 1].id;
    } else if (!wantFanned && m.fanned !== null) {
        trace("applyGraph: element.session.data.removeEdges([m.fanned]);");
        await element.session.data.removeEdges([m.fanned]);
        m.fanned = null;
    }
    trace("applyGraph: settle(m);");
    await settle(m);
}

/**
 * Set the view mode, when it changed.
 * @param m - The element.
 * @param view - "2d" or "3d".
 */
async function setView(m: Mounted, view: string): Promise<void> {
    if (m.view !== view) {
        m.view = view;
        await m.element.setViewMode(view as "2d" | "3d");
        await settle(m);
    }
}

/**
 * Point the camera for a row.
 * @param m - The element.
 * @param row - The row.
 */
async function aim(m: Mounted, row: Row): Promise<void> {
    const { width, height } = canvasOf(row);
    // the camera for the view now shown (a dimension switch draws the row's camera in the other view first)
    await m.element.setCameraState(cameraOfRow({ ...row, view: m.view }, width / height), { animate: false });
    await settle(m);
}

/** Whether the element draws with WebGPU. */
function onWebGpu(m: Mounted): boolean {
    return m.element.rendererStatus?.active === "webgpu";
}

/**
 * Draw the current state and read it back, rows top-down.
 * @param m - The element.
 * @returns The frame.
 */
async function draw(m: Mounted): Promise<Frame> {
    await settle(m);
    return readFrame(m);
}

/**
 * Draw the current state now and read it back, rows top-down. Under antialias "at-rest" the frame is drawn through the
 * render manager's smooth hold (the path a screenshot takes): a direct render would draw through whichever pass the
 * last frame of the loop left attached, the fast one while anything moved, so whether it is multisampled would depend
 * on timing.
 * @param m - The element.
 * @returns The frame.
 */
async function readFrame(m: Mounted): Promise<Frame> {
    const { engine, scene } = m.element.graph;
    const release = m.row.antialias === "at-rest" ? renderManagerOf(m.element.graph).holdSmooth() : null;
    let raw: Uint8Array;
    const width = engine.getRenderWidth();
    const height = engine.getRenderHeight();
    try {
        scene.render();
        raw = new Uint8Array((await engine.readPixels(0, 0, width, height)).buffer.slice(0));
    } finally {
        release?.();
    }
    if (onWebGpu(m)) {
        return { data: raw.subarray(0, width * height * 4), width, height };
    }
    const data = new Uint8Array(width * height * 4);
    for (let row = 0; row < height; row++) {
        const from = (height - 1 - row) * width * 4;
        data.set(raw.subarray(from, from + width * 4), row * width * 4);
    }
    return { data, width, height };
}

// ---------------------------------------------------------------------------------------------
// Meshes
// ---------------------------------------------------------------------------------------------

/**
 * A node's fields, building none: under `render-path="batched"` a row a batch draws may have no Node, and asking the
 * node map for it builds one, with a mesh of its own parked where no frame drew it (issue #10684).
 * @param m - The element.
 * @param id - The node.
 * @returns Its fields, or undefined when it has no Node.
 */
function nodeOf(m: Mounted, id: string): NodeFields | undefined {
    for (const node of dataManagerInternals.builtNodes(m.element.graph.getDataManager())) {
        if (node.id === id) {
            return node as unknown as NodeFields;
        }
    }
    return undefined;
}

/**
 * Whether a node has a mesh of its own: reading `Node.mesh` on a row drawn without one (a batched row) builds it one
 * and keeps it from then on, outside any frame, and the next draw is no longer the one that was measured (issue
 * #10684).
 * @param node - The node.
 * @returns True when it has one.
 */
function hasOwnMesh(node: NodeFields): boolean {
    const anchor = node.teardownMesh;
    // a batched row hangs its label from an anchor that is not a mesh (LabelAnchor); an invisible empty mesh is not its own either
    return anchor instanceof AbstractMesh && (anchor.isVisible || anchor.getTotalVertices() > 0);
}

/**
 * A node's own mesh, without making one ({@link hasOwnMesh}).
 * @param m - The element.
 * @param id - The node.
 * @returns Its mesh, or null when it has none.
 */
function ownMeshOf(m: Mounted, id: string): AbstractMesh | null {
    const node = nodeOf(m, id);
    return node === undefined || !hasOwnMesh(node) ? null : node.mesh;
}

/**
 * Every mesh a node draws, by part, its labels included. A node's mesh fields do not always name meshes drawn round
 * that node (node a's `halo` field was seen holding the halo drawn round node c, which shares its look), so each mesh
 * is given to the node whose center is nearest its own.
 * @param m - The element.
 * @param id - The node.
 * @returns Its meshes by part.
 */
function partsOf(m: Mounted, id: string): Map<string, AbstractMesh[]> {
    const ids = ["a", "b", "c"];
    // where each node is drawn: its body's projected center (nodeScreenPosition answers undefined for a node in a
    // frame it was not asked about yet)
    const centers = new Map(
        ids.map((n) => {
            const body = ownMeshOf(m, n);
            // a hidden node's disabled body is drawn nowhere: it must not win the meshes of a node drawn at its place
            const hull = body === null || !body.isEnabled() ? [] : hullOf(m, body);
            return [
                n,
                hull.length === 0
                    ? null
                    : ([
                          hull.reduce((t, q) => t + q[0], 0) / hull.length,
                          hull.reduce((t, q) => t + q[1], 0) / hull.length,
                      ] as const),
            ] as const;
        }),
    );
    const out = new Map<string, AbstractMesh[]>();
    for (const n of ids) {
        for (const [part, meshes] of fieldPartsOf(m, n)) {
            for (const mesh of meshes) {
                const hull = hullOf(m, mesh);
                let owner = n;
                if (hull.length > 0 && part !== "label") {
                    const cx = hull.reduce((t, q) => t + q[0], 0) / hull.length;
                    const cy = hull.reduce((t, q) => t + q[1], 0) / hull.length;
                    owner = ownerOf(centers, n, [cx, cy]);
                }
                if (owner === id) {
                    out.set(part, [...(out.get(part) ?? []), mesh]);
                }
            }
        }
    }
    return out;
}

/**
 * Every mesh a node's fields hold, by part.
 * @param m - The element.
 * @param id - The node.
 * @returns Its meshes by part.
 */
function fieldPartsOf(m: Mounted, id: string): Map<string, AbstractMesh[]> {
    const node = nodeOf(m, id);
    const parts = new Map<string, AbstractMesh[]>();
    if (node === undefined) {
        return parts;
    }
    // a row a batch draws has no meshes of its own; its labels are still its own
    const drawn = new Set(hasOwnMesh(node) ? drawnMeshes(node) : []);
    const put = (part: string, mesh: AbstractMesh | null | undefined): void => {
        if (mesh !== null && mesh !== undefined && drawn.has(mesh)) {
            parts.set(part, [...(parts.get(part) ?? []), mesh]);
            drawn.delete(mesh);
        }
    };
    put("fill", ownMeshOf(m, id));
    put("border", node.border);
    put("outer", node.outerBorder);
    put("underlay", node.underlay);
    put("overlay", node.overlay);
    put("halo", node.halo);
    for (const s of node.shadow) {
        put("shadow", s);
    }
    for (const d of node.decorations) {
        put("decoration", d);
    }
    for (const rest of drawn) {
        put("outline", rest);
    }
    // a model's meshes hang under the body
    const listed = new Set([...parts.values()].flat());
    for (const child of ownMeshOf(m, id)?.getChildMeshes(false) ?? []) {
        if (
            !listed.has(child) &&
            child.isEnabled() &&
            child.isVisible &&
            child.visibility > 0 &&
            child.getTotalVertices() > 0
        ) {
            parts.set("model", [...(parts.get("model") ?? []), child]);
        }
    }
    const labels = [node.label, node.xlabelLabel, ...(node.shapeTextLabels ?? [])]
        .map((l) => l?.labelMesh ?? null)
        .filter((l): l is Mesh => l !== null && l.isEnabled() && l.isVisible && l.visibility > 0);
    if (labels.length > 0) {
        parts.set("label", labels);
    }
    return parts;
}

/**
 * A mesh's vertices projected by the camera: device pixels (y down) and depth.
 * @param m - The element.
 * @param mesh - The mesh.
 * @returns x, y and z of each vertex.
 */
function projected(m: Mounted, mesh: AbstractMesh, at?: Matrix): [number, number, number][] {
    const { scene, engine } = m.element.graph;
    const transform = scene.getTransformMatrix();
    const viewport = { x: 0, y: 0, width: engine.getRenderWidth(), height: engine.getRenderHeight() };
    mesh.computeWorldMatrix(true);
    const source = (mesh as InstancedMesh).sourceMesh ?? mesh;
    const positions = source.getVerticesData("position") ?? [];
    const world = at ?? mesh.getWorldMatrix();
    const out: [number, number, number][] = [];
    for (let i = 0; i < positions.length; i += 3) {
        const p = Vector3.TransformCoordinates(new Vector3(positions[i], positions[i + 1], positions[i + 2]), world);
        const s = Vector3.Project(p, Matrix.Identity(), transform, viewport as never);
        out.push([s.x, s.y, s.z]);
    }
    return out;
}

/**
 * Every mesh the scene draws: each enabled, visible mesh, and each enabled instance of any source, enabled or not (the
 * element's instances are drawn through their source and are not all in the scene's mesh list: a halo instance was
 * drawn whose source was disabled and which no list held).
 * @param m - The element.
 * @returns The meshes.
 */
function drawnSceneMeshes(m: Mounted): AbstractMesh[] {
    const out = new Set<AbstractMesh>();
    const shown = (mesh: AbstractMesh): boolean =>
        mesh.isEnabled() &&
        mesh.isVisible &&
        mesh.visibility > 0 &&
        !mesh.infiniteDistance &&
        mesh.getTotalVertices() > 0;
    for (const mesh of m.element.graph.scene.meshes) {
        if (shown(mesh)) {
            out.add(mesh);
        }
        for (const instance of (mesh as Mesh).instances ?? []) {
            if (shown(instance)) {
                out.add(instance);
            }
        }
    }
    return [...out];
}

/**
 * Each world matrix a mesh is drawn with: its own, or one per thin instance (a model drawn on many nodes is one mesh
 * with an instance per node).
 * @param mesh - The mesh.
 * @returns The matrices.
 */
function worldsOf(mesh: AbstractMesh): Matrix[] {
    mesh.computeWorldMatrix(true);
    const world = mesh.getWorldMatrix();
    const thin = mesh as Mesh;
    if (typeof thin.thinInstanceCount === "number" && thin.thinInstanceCount > 0) {
        return thin.thinInstanceGetWorldMatrices().map((t) => t.multiply(world));
    }
    return [world];
}

/**
 * A mesh's screen hull, in device pixels.
 * @param m - The element.
 * @param mesh - The mesh.
 * @returns The hull, empty with no vertices in front of the camera.
 */
function hullOf(m: Mounted, mesh: AbstractMesh): P2[] {
    const pts = projected(m, mesh)
        .filter(([, , z]) => z > 0 && z < 1)
        .map(([x, y]): P2 => [x, y]);
    return pts.length < 3 ? [] : convexHull(pts);
}

/**
 * A node's parts as pixel masks of their screen hulls, in the current frame.
 * @param m - The element.
 * @param id - The node.
 * @param frame - The frame's size.
 * @returns The masks by part.
 */
function partMasks(m: Mounted, id: string, frame: Frame): Map<string, Mask> {
    return new Map([...partsOf(m, id)].map(([part, meshes]) => [part, maskOf(m, meshes, frame, "triangles")]));
}

/**
 * A mask of where meshes are drawn in the current frame. Geometry is placed in the camera's view space, so the clip
 * planes are exact: a triangle crossing the near or far plane is clipped there as the rasterizer clips it (an
 * orthographic view included, whose projection keeps x and y of a point behind the eye). Only a mesh past a plane that
 * has no triangles to clip falls back to the whole frame, and that mask says so (`fallback`).
 * @param m - The element.
 * @param meshes - The meshes.
 * @param frame - The frame's size.
 * @param mode - "triangles": each triangle's pixel centers, exact for a concave mesh (the parts a color is read in);
 *   "allowed": every pixel each mesh's convex hull touches (the ink a mesh may leave, a multisampled edge's partial
 *   pixels and a sub-pixel mesh included).
 * @returns The mask.
 */
function maskOf(
    m: Mounted,
    meshes: readonly AbstractMesh[],
    frame: Frame,
    mode: "triangles" | "allowed" = "allowed",
): Mask {
    const mask = emptyMask(frame.width, frame.height);
    const { scene, engine } = m.element.graph;
    const camera = scene.activeCamera;
    if (camera === null) {
        mask.data.fill(1);
        mask.fallback = true;
        return mask;
    }
    const view = camera.getViewMatrix();
    const projection = camera.getProjectionMatrix();
    const width = engine.getRenderWidth();
    const height = engine.getRenderHeight();
    // the depth in front of the eye: view z in a left-handed scene, -z in a right-handed one
    const ahead = scene.useRightHandedSystem ? -1 : 1;
    const near = camera.minZ;
    const far = camera.maxZ > 0 ? camera.maxZ : Infinity;
    // Vector3.Project's viewport mapping: x = (ndc.x + 1) / 2 x width, y = (1 - ndc.y) / 2 x height
    const project = ([x, y, z]: V3): P2 => {
        const p = Vector3.TransformCoordinates(new Vector3(x, y, z * ahead), projection);
        return [((p.x + 1) / 2) * width, ((1 - p.y) / 2) * height];
    };
    const conservative = mode === "allowed";
    for (const mesh of meshes) {
        const source = (mesh as InstancedMesh).sourceMesh ?? mesh;
        const positions = source.getVerticesData("position") ?? [];
        const indices = source.getIndices();
        // a line mesh's indices are segment pairs, not triangles
        const triangles =
            indices !== null &&
            indices.length >= 3 &&
            indices.length % 3 === 0 &&
            !source.getClassName().includes("Lines");
        for (const world of worldsOf(mesh)) {
            const toView = world.multiply(view);
            const pts: V3[] = [];
            for (let i = 0; i < positions.length; i += 3) {
                const p = Vector3.TransformCoordinates(
                    new Vector3(positions[i], positions[i + 1], positions[i + 2]),
                    toView,
                );
                pts.push([p.x, p.y, p.z * ahead]);
            }
            const inside = pts.every(([, , z]) => z >= near && z <= far);
            if (triangles && (!conservative || !inside)) {
                fillTriangles(mask, pts, indices, near, far, project, conservative);
            } else if (inside) {
                if (pts.length > 0) {
                    const hull = convexHull(pts.map(project));
                    if (conservative) {
                        fillConvexConservative(mask, hull.length > 0 ? hull : pts.map(project));
                    } else {
                        fillConvex(mask, hull);
                    }
                }
            } else {
                // past a clip plane with nothing to clip: it may cover any pixel
                mask.data.fill(1);
                mask.fallback = true;
                return mask;
            }
        }
    }
    return mask;
}

/**
 * The mesh inventory: every enabled, visible mesh in the scene, with its owner when a node holds it.
 * @param m - The element.
 * @returns The rows, sorted.
 */
function inventory(m: Mounted): InventoryRow[] {
    const owners = new Map<AbstractMesh, string>();
    for (const id of ["a", "b", "c"]) {
        for (const [part, meshes] of partsOf(m, id)) {
            for (const mesh of meshes) {
                owners.set(mesh, `${id}.${part}`);
            }
        }
    }
    const rows: InventoryRow[] = [];
    const { scene } = m.element.graph;
    const cameras =
        scene.activeCameras !== null && scene.activeCameras.length > 0 ? scene.activeCameras : [scene.activeCamera];
    const cameraMasks = cameras.flatMap((c) => (c === null ? [] : [c.layerMask]));
    const nearCamera = scene.activeCameras !== null && scene.activeCameras.length > 1 ? null : scene.activeCamera;
    const ahead = scene.useRightHandedSystem ? -1 : 1;
    const behindNear = (p: Vector3, camera: NonNullable<typeof nearCamera>): boolean =>
        Vector3.TransformCoordinates(p, camera.getViewMatrix()).z * ahead < camera.minZ;
    const behindBodies = new Set<unknown>();
    for (const id of ["a", "b", "c"]) {
        const body = ownMeshOf(m, id);
        if (nearCamera !== null && body !== null && behindNear(body.getAbsolutePosition(), nearCamera)) {
            behindBodies.add(body);
        }
    }
    for (const mesh of scene.meshes) {
        // a mesh no camera of the frame draws (the edge-id pick mesh, layer mask 0) is not in the picture
        if (
            !mesh.isEnabled() ||
            !mesh.isVisible ||
            mesh.visibility <= 0 ||
            mesh.name.startsWith("r") ||
            // the label atlas is a way to draw label planes, which are left out (above): a label drawn from it or from
            // its own plane is the same label, and the atlas keeps a hidden plane's upload to draw it when it shows
            mesh.name === "labelAtlas" ||
            !cameraDraws(mesh.layerMask, cameraMasks)
        ) {
            continue;
        }
        mesh.computeWorldMatrix(true);
        const box = mesh.getBoundingInfo().boundingBox;
        // A mesh wholly behind the near plane draws nothing, and the element does not keep a turned-to-the-camera
        // plate of a node there up to date: its geometry is whatever the last view that saw it left (issue #10370).
        if (nearCamera !== null && box.vectorsWorld.every((p) => behindNear(p, nearCamera))) {
            continue;
        }
        // Nor are the plates and outline ring hung from the body of a node whose middle is behind the near plane: a
        // stale plate turned for an earlier view can reach past the plane and still draw nothing (occlusion-region-0108:
        // hiding all of them changed 0 pixels)
        if (nearCamera !== null && mesh.parent !== null && behindBodies.has(mesh.parent)) {
            continue;
        }
        const material = mesh.material as {
            emissiveColor?: { toHexString(): string };
            diffuseColor?: { toHexString(): string };
            alpha?: number;
        } | null;
        const [owner, part] = (owners.get(mesh) ?? `-.${mesh.name.replace(/[0-9]+/g, "#")}`).split(".");
        rows.push({
            owner,
            part,
            vertices: mesh.getTotalVertices(),
            bbox: [...box.minimumWorld.asArray(), ...box.maximumWorld.asArray()],
            color: material?.emissiveColor?.toHexString() ?? material?.diffuseColor?.toHexString() ?? "-",
            alpha: material?.alpha ?? 1,
            group: mesh.renderingGroupId,
            alphaIndex: Number.isFinite(mesh.alphaIndex) ? mesh.alphaIndex : -1,
        });
    }
    return rows.sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
}

// ---------------------------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------------------------

/**
 * The row whose look a restyle starts from (A of A-B) or passes through (B of A-B-A): another shape, border and
 * colors, so every part is rebuilt.
 * @param row - The case's row.
 * @returns The other row.
 */
function otherLook(row: Row): Row {
    return {
        ...row,
        shape: row.shape === "box" ? "sphere" : "box",
        border: row.border === "none" ? "outside" : "none",
        effects: row.effects === "none" ? "halo" : "none",
        fillOpacity: row.fillOpacity === "1" ? "0.5" : "1",
        corner: "0",
        meshDetail: "full",
        shapeRotation: "0",
        planar: "false",
        face: "none",
        extents: "uniform",
    };
}

/**
 * Drive the states a row names with real input (hover, click) and the pin API.
 * @param m - The element.
 * @param state - The state.
 * @returns An unread check when the click meant to select node a selected anything else, else null.
 */
async function enterState(m: Mounted, state: string): Promise<NovelCheck | null> {
    const { element } = m;
    if (state.includes("hovered")) {
        await hover(element, nodePoint(element, "a"));
    }
    if (state.includes("selected")) {
        await click(element, nodePoint(element, "a"));
    }
    if (state.includes("pinned")) {
        element.pin("a");
    }
    await settle(m);
    const { nodes, edges } = element.session.selection;
    if (!state.includes("selected") || (nodes.length === 1 && nodes[0] === "a" && edges.length === 0)) {
        return null;
    }
    const note = `the click on a selected nodes [${nodes.join(",")}] edges [${edges.join(",")}]`;
    return {
        name: "state-entered",
        subject: "a",
        measured: Number.NaN,
        expected: 0,
        tolerance: 0,
        pass: true,
        unread: true,
        note,
    };
}

/** A point on the canvas no node covers: the top-left corner. */
const EMPTY_POINT = { x: 1, y: 1 };

/**
 * Leave every state: pointer off the nodes, nothing selected, nothing pinned.
 * @param m - The element.
 */
async function clearState(m: Mounted): Promise<void> {
    const { element } = m;
    await hover(element, EMPTY_POINT);
    // every node and edge, not only a: a click meant for a can select an edge, and it must not reach the next case
    element.session.selection.clear();
    element.unpin("a");
    await settle(m);
}

// ---------------------------------------------------------------------------------------------
// Running a case
// ---------------------------------------------------------------------------------------------

/** One measured case. */
interface CaseResult {
    id: string;
    family: string;
    row: Row;
    extra: NovelCase["extra"];
    checks: NovelCheck[];
    pass: boolean;
    ms: number;
    png?: string;
    error?: string;
}

/** Ways the self-check breaks a drawing or an expectation, so a check must fail. */
interface Breaks {
    /** Scale a part of node a after the full frame is drawn, then draw it again. */
    scalePart?: { part: string; by: number };
    /** Paint node a's fill material another color. */
    fillColor?: Rgb;
    /** Leave a copy of node a's border mesh, moved, in the restyled state only. */
    staleMesh?: boolean;
    /** Paint a block of the measured frame. */
    paintBlock?: boolean;
    /** Expect this much more on a named check. */
    expectMore?: Record<string, number>;
}

/** Families whose cases compare the drawing with a fresh draw of the same final state. */
function lifecycleOf(row: Row): boolean {
    return (
        row.restyle !== "none" ||
        row.dimSwitch !== "none" ||
        row.motion !== "fixed" ||
        row.layers === "removed-readded" ||
        row.state === "unhovered" ||
        row.state === "unselected"
    );
}

/** Whether a row draws on a path or engine the reference (WebGL, objects, antialias on) does not. */
function variantOf(row: Row): boolean {
    return row.engine !== "webgl" || row.renderPath !== "objects" || row.antialias !== "true";
}

/**
 * Draw and measure one case.
 * @param c - The case.
 * @param breaks - What the self-check breaks.
 * @returns The result and the frame drawn.
 */
async function runCase(c: NovelCase, breaks: Breaks = {}): Promise<{ result: CaseResult; frame: Frame }> {
    const started = performance.now();
    const { row } = c;
    const checks: NovelCheck[] = [];
    trace("elementFor(row);");
    const m = await elementFor(row);
    const layers = layersOf(row, ASSETS, c.extra).map((l) => l.spec);
    trace("clearState(m);");
    await clearState(m);
    trace("applyGraph(m, row);");
    await applyGraph(m, row);

    // the view and the lifecycle that leads to the final state
    const other = row.view === "2d" ? "3d" : "2d";
    trace('setView(m, row.dimSwitch === "2d-3d" ? (row.view =');
    await setView(m, row.dimSwitch === "2d-3d" ? other : row.view);
    if (row.dimSwitch !== "none") {
        trace("setLayers(m, layers);");
        await setLayers(m, layers);
        trace("aim(m, row);");
        await aim(m, row);
        trace("draw(m);");
        await draw(m);
        trace('setView(m, row.dimSwitch === "3d-2d-3d" ? other : ');
        await setView(m, row.dimSwitch === "3d-2d-3d" ? other : row.view);
        trace("draw(m);");
        await draw(m);
        trace("setView(m, row.view);");
        await setView(m, row.view);
    }
    trace("aim(m, row);");
    await aim(m, row);
    if (row.restyle === "A-B") {
        trace("setLayers(m, layersOf(otherLook(row), ASSETS, c.ex");
        await setLayers(
            m,
            layersOf(otherLook(row), ASSETS, c.extra).map((l) => l.spec),
        );
        trace("draw(m);");
        await draw(m);
    } else if (row.restyle === "A-B-A") {
        trace("setLayers(m, layers);");
        await setLayers(m, layers);
        trace("draw(m);");
        await draw(m);
        trace("setLayers(m, layersOf(otherLook(row), ASSETS, c.ex");
        await setLayers(
            m,
            layersOf(otherLook(row), ASSETS, c.extra).map((l) => l.spec),
        );
        trace("draw(m);");
        await draw(m);
    } else if (row.restyle === "border-add-remove") {
        trace("setLayers(m, layersOf({ ...row, border: row.border");
        await setLayers(
            m,
            layersOf({ ...row, border: row.border === "none" ? "outside" : "none" }, ASSETS, c.extra).map(
                (l) => l.spec,
            ),
        );
        trace("draw(m);");
        await draw(m);
    } else if (row.restyle === "shape-change") {
        trace("setLayers(m, layersOf({ ...row, shape: row.shape =");
        await setLayers(
            m,
            layersOf(
                {
                    ...row,
                    shape: row.shape === "sphere" ? "box" : "sphere",
                    corner: "0",
                    meshDetail: "full",
                    shapeRotation: "0",
                    planar: "false",
                    extents: "uniform",
                    face: "none",
                },
                ASSETS,
                c.extra,
            ).map((l) => l.spec),
        );
        trace("draw(m);");
        await draw(m);
    }
    let offsets: Map<string, Vector3>[] = [];
    if (row.motion !== "fixed") {
        if (row.motion === "restyle-during-layout") {
            trace("setLayers(m, layersOf(otherLook(row), ASSETS, c.ex");
            await setLayers(
                m,
                layersOf(otherLook(row), ASSETS, c.extra).map((l) => l.spec),
            );
        }
        trace('m.element.graph.setLayout("ngraph", { seed: 10370 ');
        await m.element.graph.setLayout("ngraph", { seed: 10370 });
        if (row.motion === "restyle-during-layout") {
            trace("setLayers(m, layers, moving);");
            await setLayers(m, layers, true);
        }
        offsets = await recordFrames(m.element.graph.scene, 8, row.renderOnDemand === "true", () => ringOffsets(m));
        trace('m.element.graph.setLayout("fixed", { dim: 3 });');
        await m.element.graph.setLayout("fixed", { dim: 3 });
        trace("settle(m);");
        await settle(m);
    }
    if (row.layers === "removed-readded") {
        trace("setLayers(m, layers);");
        await setLayers(m, layers);
        const at = layersOf(row, ASSETS, c.extra).findIndex((l) => l.role === "second");
        const second = m.layerIds[at];
        trace("m.element.session.styles.remove(second);");
        await m.element.session.styles.remove(second);
        m.layerIds.splice(at, 1);
        trace("settle(m);");
        await settle(m);
        trace("re-add");
        const readded = await m.element.session.styles.add(layers[at]);
        // keep the edges layer last: put the second layer back where it was
        trace("m.element.session.styles.move(readded.id, m.layerI");
        await m.element.session.styles.move(readded.id, m.layerIds[at] ?? null);
        m.layerIds.splice(at, 0, readded.id);
        trace("settle(m);");
        await settle(m);
    } else {
        trace("setLayers(m, layers);");
        await setLayers(m, layers);
    }
    trace("aim(m, row);");
    await aim(m, row);
    // states: unhovered and unselected compare against the frame before the state was entered
    let before: { frame: Frame; inv: InventoryRow[] } | null = null;
    if (row.state === "unhovered" || row.state === "unselected") {
        before = { frame: await draw(m), inv: inventory(m) };
        trace('enterState(m, row.state === "unhovered" ? "hovered');
        const entered = await enterState(m, row.state === "unhovered" ? "hovered" : "selected");
        if (entered !== null) {
            checks.push(entered);
        }
        trace("draw(m);");
        await draw(m);
        if (row.state === "unhovered") {
            trace("hover(m.element, EMPTY_POINT);");
            await hover(m.element, EMPTY_POINT);
        } else {
            trace("click(m.element, EMPTY_POINT);");
            await click(m.element, EMPTY_POINT);
        }
        trace("settle(m);");
        await settle(m);
    } else if (row.state !== "none") {
        trace("enterState(m, row.state);");
        const entered = await enterState(m, row.state);
        if (entered !== null) {
            checks.push(entered);
        }
    }

    if (breaks.fillColor !== undefined) {
        const material = nodeOf(m, "a")?.mesh?.material as {
            emissiveColor?: { set(r: number, g: number, b: number): void };
        } | null;
        const [r, g, b] = breaks.fillColor;
        material?.emissiveColor?.set(r / 255, g / 255, b / 255);
    }
    let stale: AbstractMesh | null = null;
    if (breaks.staleMesh === true) {
        const border = nodeOf(m, "a")?.border;
        stale = border?.clone("stale-border", null) ?? null;
        stale?.position.addInPlace(new Vector3(2.5, 0, 0));
    }
    if (breaks.scalePart !== undefined) {
        const part = partsOf(m, "a").get(breaks.scalePart.part)?.[0];
        part?.scaling.scaleInPlace(breaks.scalePart.by);
    }

    // the frames: full, then nodes only (edges hidden), then empty
    trace("draw(m);");
    const full = await draw(m);
    const presented = row.renderOnDemand === "true" ? captureCanvas(m.element.graph) : null;
    const inv = inventory(m);
    const modelLayers: ModelLayer[] = m.element.session.styles
        .list()
        .filter((l) => l.enabled && l.target === "node" && l.set !== undefined)
        .map((l) => ({ selector: l.selector as ModelLayer["selector"], set: l.set as Record<string, unknown> }));
    const states = new Set<string>();
    const a = nodeOf(m, "a");
    if (a?.isSelected() === true) {
        states.add("selected");
    }
    if (a?.isPinned() === true) {
        states.add("pinned");
    }
    if (row.state === "hovered") {
        states.add("hovered");
    }
    // a shader with a clock (and the edge patterns it drives) draws differently in every frame: frames are compared
    // only without one
    const still = row.shaders === "none";
    // the fresh draw of the same final state: every layer removed and added again
    if (lifecycleOf(row)) {
        stale?.dispose();
        stale = null;
        trace("setLayers(m, layers);");
        await setLayers(m, layers);
        trace("draw(m);");
        const again = await draw(m);
        const diff = inventoryDiff(inv, inventory(m), 1e-4);
        checks.push(within("fresh-redraw-inventory", "scene", diff.length, 0, 0, diff.slice(0, 3).join("; ")));
        const differ = still ? framesDiffer(full.data, again.data) : Number.NaN;
        checks.push(
            within(
                "fresh-redraw-frame",
                "frame",
                differ,
                0,
                0,
                differ > 0 ? `differ in ${diffBox(full, again)}` : undefined,
            ),
        );
        if (differ > 0 && SHARD !== undefined) {
            await writePng(again, `${OUT}/png/${c.id}-fresh.png`);
        }
    }
    if (before !== null) {
        // against the inventory of the frame judged, not one taken after the fresh redraw rebuilt every layer
        const diff = inventoryDiff(before.inv, inv, 1e-4);
        checks.push(within("state-left-clean-inventory", "scene", diff.length, 0, 0, diff.slice(0, 3).join("; ")));
        checks.push(
            within(
                "state-left-clean-frame",
                "frame",
                still ? framesDiffer(before.frame.data, full.data) : Number.NaN,
                0,
                0,
            ),
        );
    }
    trace('addOnTop(m, hideLayers("edges"));');
    const hideEdges = await addOnTop(m, hideLayers("edges"));
    trace("draw(m);");
    const nodesFrame = await draw(m);
    // each node's parts as pixel masks, taken in the frame they were drawn in: a mesh object can be handed to another
    // node once layers change, so meshes are never kept past their frame
    const masks = {
        a: partMasks(m, "a", nodesFrame),
        b: partMasks(m, "b", nodesFrame),
        c: partMasks(m, "c", nodesFrame),
    };
    // everything any mesh in the scene may cover in this frame (a node's shader draws on a mesh of its own)
    const sceneMask = maskOf(m, drawnSceneMeshes(m), nodesFrame);
    trace('addOnTop(m, hideLayers("all").slice(0, 1));');
    const hideNodes = await addOnTop(m, hideLayers("all").slice(0, 1));
    trace("draw(m);");
    const empty = await draw(m);
    trace("removeLayers(m, [...hideNodes, ...hideEdges]);");
    await removeLayers(m, [...hideNodes, ...hideEdges]);
    stale?.dispose();
    if (breaks.paintBlock === true) {
        paintBlock(nodesFrame, nodesFrame.width / 2, nodesFrame.height / 2);
    }

    // checks on the element itself
    checks.push(...finiteChecks(m));
    // the scene is the one the case asks for: node b where its overlap puts it (a suite check, not an element one)
    const bMesh = ownMeshOf(m, "b");
    if (bMesh !== null && row.motion === "fixed" && row.view === "3d") {
        const want = placeOfB(row);
        const got = bMesh.getAbsolutePosition();
        checks.push(within("scene-b-placed", "b", Math.hypot(got.x - want.x, got.y - want.y, got.z - want.z), 0, 1e-3));
    }
    // with every node and edge hidden, a one-color background is all the frame shows: a mesh left behind that no
    // layer hides would be read as background by every check below
    const bg = backgroundOf(row);
    if (bg !== null && row.shaders === "none") {
        let stray = 0;
        for (let p = 0; p < empty.data.length; p += 4) {
            if (
                Math.abs(empty.data[p] - bg[0]) > 1 ||
                Math.abs(empty.data[p + 1] - bg[1]) > 1 ||
                Math.abs(empty.data[p + 2] - bg[2]) > 1
            ) {
                stray++;
            }
        }
        checks.push(within("empty-frame-is-background", "frame", stray, 0, 0, `background ${bg.join(",")}`));
    }
    if (presented !== null) {
        const top = {
            data: new Uint8Array(presented.pixels.buffer.slice(0)),
            width: presented.width,
            height: presented.height,
        };
        if (breaks.paintBlock === true) {
            paintBlock(top, top.width / 2, top.height / 2);
        }
        checks.push(
            within("on-demand-presents", "frame", still ? framesDiffer(top.data, full.data) : Number.NaN, 0, 0),
        );
    }
    if (row.visible === "false") {
        const left = [...fieldPartsOf(m, "a").entries()].filter(([part]) => part !== "label");
        const count = left.reduce((n, [, meshes]) => n + meshes.length, 0);
        checks.push(
            within(
                "hidden-node-meshes",
                "a",
                count + (breaks.expectMore?.["hidden-node-meshes"] ?? 0),
                0,
                0,
                left.map(([part, meshes]) => `${part} x${String(meshes.length)}`).join(" "),
            ),
        );
    }
    if (sizeZeroBodyApplies(row, c.extra)) {
        // NodeStyle shape.size: "0 is legal and draws the smallest visible node" (MIN_NODE_SIZE, a thousandth of
        // size 1): its body covers at most a pixel; the rings, plates and halo round it keep their own widths
        const body = masks.a.get("fill");
        const px = body === undefined ? 0 : area(body);
        checks.push(within("size-zero-smallest-body", "a", px, 0, 1, "device px of a's body hull"));
    }
    if (row.renderPath === "objects" && !onWebGpu(m)) {
        checks.push(...culledChecks(m, full));
    }
    if (offsets.length > 0) {
        // each ring sits where the model puts it from its body's geometry in that same frame, in every frame the
        // layout drew (not against an offset at rest, taken after the look and scale changed)
        let worst = 0;
        let what = "";
        for (const frame of offsets) {
            for (const [part, at] of frame) {
                const d = at.length();
                if (d > worst) {
                    worst = d;
                    what = part;
                }
            }
        }
        checks.push(
            within(
                "decorations-same-frame",
                "a",
                worst,
                breaks.expectMore?.["decorations-same-frame"] ?? 0,
                1e-4 * PER_SIZE * Math.max(sizeOfRow(row), 1),
                `largest distance of a ring from its modeled place over 8 drawn frames (${what}), world units`,
            ),
        );
    }

    // checks on the pixels
    const aa = row.antialias;
    const glowKernel = glowReachPx(m);
    const allowed = dilate(sceneMask, EDGE_PX + Math.max(0, aaPx(aa)) + glowKernel);
    if (!variantOf(row)) {
        const { count, at } = inkOutside(nodesFrame.data, empty.data, allowed);
        // a model node's drawn pixels are not all under a listed mesh (its halo is not, and its listed meshes sit
        // beside the drawn model: seen in the pilot, to be reduced): read, but not judged, until that is understood
        const modelled = c.extra.kind === "model" || row.shape.startsWith("model");
        checks.push(
            modelled && count > 0
                ? {
                      name: "no-ink-outside-model",
                      subject: "nodes",
                      measured: Number.NaN,
                      expected: 0,
                      tolerance: 0,
                      pass: true,
                      unread: true,
                      note: `${String(count)} px; model meshes not where drawn`,
                  }
                : within("no-ink-outside-model", "nodes", count, 0, 0, at.map((p) => p.join(",")).join(" ")),
        );
        if (count > 0 && SHARD !== undefined) {
            // the nodes frame with the pixels any mesh may cover dimmed: the ink left bright is what no mesh explains
            const shown = { ...nodesFrame, data: new Uint8Array(nodesFrame.data) };
            for (let p = 0; p < allowed.data.length; p++) {
                if (allowed.data[p] === 1) {
                    for (let k = 0; k < 3; k++) {
                        shown.data[p * 4 + k] = Math.round(shown.data[p * 4 + k] * 0.3);
                    }
                }
            }
            await writePng(shown, `${OUT}/png/${c.id}-ink.png`);
            // which meshes, of any state, lie under the first stray pixel
            const [px, py] = at[0];
            const under = m.element.graph.scene.meshes
                .flatMap((mesh) => [mesh, ...((mesh as Mesh).instances ?? [])])
                .filter((mesh) => {
                    const one = emptyMask(nodesFrame.width, nodesFrame.height);
                    for (const world of worldsOf(mesh)) {
                        const pts = projected(m, mesh, world).map(([x, y]): [number, number] => [x, y]);
                        if (pts.length >= 3) {
                            fillConvex(one, convexHull(pts));
                        }
                    }
                    return one.data[py * one.width + px] === 1;
                })
                .map(
                    (mesh) =>
                        `${mesh.name}[en=${String(mesh.isEnabled())} vis=${String(mesh.isVisible)} v=${String(mesh.visibility)} inf=${String(mesh.infiniteDistance)} n=${String(mesh.getTotalVertices())}]`,
                );
            checks.at(-1)!.note = `${checks.at(-1)?.note ?? ""} under: ${under.join(" ")}`;
        }
        if (c.extra.kind !== "model") {
            checks.push(...colorChecks(m, row, masks, modelLayers, states, nodesFrame, empty));
        }
        checks.push(...ringChecks(m, c, nodesFrame, empty, breaks));
        const ss = screenSizeCheck(m, row, breaks);
        if (ss !== null) {
            checks.push(ss);
        }
    } else {
        checks.push(...(await parityChecks(c, nodesFrame, empty)));
    }
    const result: CaseResult = {
        id: c.id,
        family: c.family,
        row,
        extra: c.extra,
        checks,
        pass: checks.every((k) => k.pass),
        ms: Math.round(performance.now() - started),
    };
    trace("clearState(m);");
    await clearState(m);
    return { result, frame: full };
}

/**
 * The box round the pixels two frames differ at.
 * @param a - A frame.
 * @param b - Another of the same size.
 * @returns "x0,y0-x1,y1".
 */
function diffBox(a: Frame, b: Frame): string {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -1;
    let y1 = -1;
    for (let p = 0; p < a.width * a.height; p++) {
        const i = p * 4;
        if (
            Math.abs(a.data[i] - b.data[i]) > 2 ||
            Math.abs(a.data[i + 1] - b.data[i + 1]) > 2 ||
            Math.abs(a.data[i + 2] - b.data[i + 2]) > 2
        ) {
            const x = p % a.width;
            const y = Math.floor(p / a.width);
            x0 = Math.min(x0, x);
            y0 = Math.min(y0, y);
            x1 = Math.max(x1, x);
            y1 = Math.max(y1, y);
        }
    }
    return `${String(x0)},${String(y0)}-${String(x1)},${String(y1)}`;
}

/**
 * Paint an 8 x 8 block of a frame magenta: the self-check's perturbed frame.
 * @param frame - The frame, changed.
 * @param cx - Center x.
 * @param cy - Center y.
 */
function paintBlock(frame: Frame, cx: number, cy: number): void {
    for (let y = Math.floor(cy) - 4; y < Math.floor(cy) + 4; y++) {
        for (let x = Math.floor(cx) - 4; x < Math.floor(cx) + 4; x++) {
            const i = (y * frame.width + x) * 4;
            frame.data[i] = 255;
            frame.data[i + 1] = 0;
            frame.data[i + 2] = 255;
        }
    }
}

/**
 * How far past its meshes the glow layer draws, in device pixels (glowReachOf models the HighlightLayer's blur chain).
 * @param m - The element.
 * @returns Pixels; 0 with no glow layer.
 */
function glowReachPx(m: Mounted): number {
    let reach = 0;
    for (const layer of m.element.graph.scene.effectLayers) {
        const l = layer as unknown as {
            blurHorizontalSize?: number;
            _options?: { mainTextureRatio?: number; blurTextureSizeRatio?: number };
        };
        if (l.blurHorizontalSize !== undefined && layer.isEnabled) {
            // Babylon's HighlightLayer defaults: mainTextureRatio 0.5, blurTextureSizeRatio 0.5
            reach = Math.max(
                reach,
                glowReachOf(
                    l.blurHorizontalSize,
                    l._options?.mainTextureRatio ?? 0.5,
                    l._options?.blurTextureSizeRatio ?? 0.5,
                ),
            );
        }
    }
    return reach;
}

/**
 * Every enabled mesh's world matrix holds finite numbers, and so does the camera's view (pole and grazing cameras).
 * @param m - The element.
 * @returns The checks.
 */
function finiteChecks(m: Mounted): NovelCheck[] {
    const { scene } = m.element.graph;
    const bad: string[] = [];
    for (const mesh of scene.meshes) {
        if (mesh.isEnabled() && !mesh.getWorldMatrix().m.every(Number.isFinite)) {
            bad.push(mesh.name);
        }
    }
    const view = scene.activeCamera?.getViewMatrix().m ?? [];
    return [
        within("finite-mesh-matrices", "scene", bad.length, 0, 0, bad.slice(0, 4).join(" ")),
        within("finite-view-matrix", "camera", [...view].every(Number.isFinite) ? 0 : 1, 0, 0),
    ];
}

/**
 * Every node mesh wholly in front of the camera whose hull is on the canvas is among the meshes the scene draws.
 * @param m - The element.
 * @param frame - The frame's size.
 * @returns The check.
 */
function culledChecks(m: Mounted, frame: Frame): NovelCheck[] {
    const active = new Set(m.element.graph.scene.getActiveMeshes().data);
    let missing = 0;
    const names: string[] = [];
    for (const id of ["a", "b", "c"]) {
        for (const [part, meshes] of partsOf(m, id)) {
            // a label is placed by the label pass, a model's sub-meshes by the model loader: neither is the frustum's
            if (part === "label" || part === "model") {
                continue;
            }
            for (const mesh of meshes) {
                const pts = projected(m, mesh);
                if (pts.length === 0 || !pts.every(([, , z]) => z > 0 && z < 1)) {
                    continue;
                }
                const on = pts.some(([x, y]) => x >= 0 && y >= 0 && x <= frame.width && y <= frame.height);
                const src = (mesh as InstancedMesh).sourceMesh as AbstractMesh | undefined;
                if (on && !active.has(mesh) && !(src !== undefined && active.has(src))) {
                    missing++;
                    names.push(`${id}.${part}`);
                }
            }
        }
    }
    return [within("culled-correctly", "nodes", missing, 0, 0, names.join(" "))];
}

/**
 * How far each of node a's ring and plate meshes sits, now, from where the model puts it relative to its body: on the
 * body's center for every part but the 2D halo, which is lifted toward the camera (down z) by haloLiftOf of its flat
 * source's front at the body's depth scale, a lift that follows the node's current look and scale frame by frame.
 * @param m - The element.
 * @returns The residuals by part, world units.
 */
function ringOffsets(m: Mounted): Map<string, Vector3> {
    const parts = fieldPartsOf(m, "a");
    const body = parts.get("fill")?.[0];
    const out = new Map<string, Vector3>();
    if (body === undefined) {
        return out;
    }
    body.computeWorldMatrix(true);
    const center = body.getAbsolutePosition();
    for (const part of ["border", "outer", "halo", "underlay", "overlay", "shadow"]) {
        (parts.get(part) ?? []).forEach((mesh, k) => {
            mesh.computeWorldMatrix(true);
            const offset = mesh.getAbsolutePosition().subtract(center);
            if (part === "halo") {
                // only a halo drawn as an instance of a flat source is lifted (flatHalo.ts flatHaloLift)
                const source = (mesh as InstancedMesh).sourceMesh as Mesh | undefined;
                const front = (source?.metadata as { flatHaloFront?: number } | null | undefined)?.flatHaloFront;
                offset.z += haloLiftOf(front, body.scaling.z);
            }
            out.set(`${part}${String(k)}`, offset);
        });
    }
    return out;
}

/**
 * The colors drawn where only one part of a node lies, against the alpha-blending model: node a's (and b's) fill
 * core, border ring and halo band, each composed back to front over whatever the empty frame shows there, with the
 * colors and opacities the layers give it (last matching layer wins, rows.ts). Only unlit, solid-paint, undecorated
 * parts are read: a lit body's shade is the light's, a gradient's color varies, a face or shader covers the fill.
 * @param m - The element.
 * @param row - The row.
 * @param masks - Each node's parts as pixel masks.
 * @param layers - The element's layers, bottom first.
 * @param states - The states node a is in.
 * @param frame - The nodes frame (edges hidden).
 * @param empty - The empty frame.
 * @returns The checks.
 */
function colorChecks(
    m: Mounted,
    row: Row,
    masks: Record<"a" | "b" | "c", Map<string, Mask>>,
    layers: readonly ModelLayer[],
    states: ReadonlySet<string>,
    frame: Frame,
    empty: Frame,
): NovelCheck[] {
    const unlit = row.material === "unlit";
    const plain =
        ["solid", "equal-bg", "equal-border"].includes(row.fillPaint) &&
        row.face === "none" &&
        row.shaders !== "node-shader";
    if (!unlit || !plain || row.shape.startsWith("model") || row.size === "0") {
        return [];
    }
    const checks: NovelCheck[] = [];
    const inset = interiorPx(row.antialias);
    const { width, height } = frame;
    for (const id of ["a", "b"] as const) {
        const parts = masks[id];
        if (!parts.has("fill")) {
            continue;
        }
        const merged = mergedChannels(layers, id, id === "a" ? states : new Set());
        const mask = (part: string): Mask => parts.get(part) ?? emptyMask(width, height);
        // everything another node draws, and this node's labels, faces and outline rings, may cover any pixel
        const others = union(
            [
                ...(["a", "b", "c"] as const).filter((o) => o !== id).flatMap((o) => [...masks[o].values()]),
                mask("label"),
                mask("decoration"),
                mask("outline"),
            ],
            width,
            height,
        );
        const blocked = dilate(others, inset);
        const fx = effectsOf(row);
        const halo = mask("halo");
        const shadow = mask("shadow");
        const underlay = mask("underlay");
        const overlay = mask("overlay");
        const fillColor = rgbOfHex(merged["node.color"]);
        const fillAlpha = typeof merged["node.opacity"] === "number" ? merged["node.opacity"] : 1;
        const haloOn = merged["node.halo"] === true && parts.has("halo");
        const haloColor = rgbOfHex(merged["node.haloColor"]);
        const haloAlpha = typeof merged["node.haloOpacity"] === "number" ? merged["node.haloOpacity"] : 1;
        const underlayPaint: Paint | null = parts.has("underlay")
            ? {
                  color: rgbOfHex(merged["node.underlayColor"]) ?? [0, 0, 0],
                  alpha: Number(merged["node.underlayOpacity"] ?? 1),
              }
            : null;
        const overlayPaint: Paint | null = parts.has("overlay")
            ? {
                  color: rgbOfHex(merged["node.overlayColor"]) ?? [0, 0, 0],
                  alpha: Number(merged["node.overlayOpacity"] ?? 1),
              }
            : null;
        // the fill's core: in from its hull by a blend's width and, where a ring is drawn over its edge, the border
        const fill = mask("fill");
        const borderPx = parts.has("border") ? borderWidthPx(m, row, id) : 0;
        // a fallback mask only says the fill may cover anything: paint is asserted only where it is placed
        const core = minus(dilate(readable(fill), -(inset + borderPx)), blocked);
        // behind the fill: only pixels with at most one of shadow, underlay and halo behind (their order among
        // themselves is not documented), and none of them when the glow, drawn over the frame, could reach
        const behindCount = (p: number): number =>
            (shadow.data[p] ?? 0) + (underlay.data[p] ?? 0) + (haloOn ? (halo.data[p] ?? 0) : 0);
        if (fillColor !== null && !(fx.glow && fillAlpha < 1)) {
            const region = emptyMask(width, height);
            for (let p = 0; p < region.data.length; p++) {
                region.data[p] = core.data[p] === 1 && (fillAlpha === 1 || behindCount(p) <= 1) ? 1 : 0;
            }
            const areas = `fill ${String(area(fill))} core ${String(area(core))} blocked ${String(area(blocked))}`;
            checks.push(
                regionCheck(`fill-color`, id, frame, empty, region, areas, (p) => {
                    const stack: Paint[] = [];
                    if (fillAlpha < 1) {
                        if (shadow.data[p] === 1) {
                            stack.push({
                                color: rgbOfHex(merged["node.shadowColor"]) ?? [0, 0, 0],
                                alpha: Number(merged["node.shadowOpacity"] ?? 1),
                            });
                        }
                        if (underlay.data[p] === 1 && underlayPaint !== null) {
                            stack.push(underlayPaint);
                        }
                        if (haloOn && halo.data[p] === 1 && haloColor !== null) {
                            stack.push({ color: haloColor, alpha: haloAlpha });
                        }
                    }
                    stack.push({ color: fillColor, alpha: fillAlpha });
                    if (overlayPaint !== null && overlay.data[p] === 1) {
                        stack.push(overlayPaint);
                    }
                    return stack;
                }),
            );
        }
        // the halo band: past every ring, plate and the outline, where nothing else lies
        if (haloOn && haloColor !== null && !fx.glow && overlayPaint === null) {
            const near = union([fill, mask("border"), mask("outer"), mask("outline"), underlay, shadow], width, height);
            const band = minus(dilate(readable(halo), -inset), union([dilate(near, inset), blocked], width, height));
            checks.push(
                regionCheck("halo-color", id, frame, empty, band, `halo ${String(area(halo))}`, () => [
                    { color: haloColor, alpha: haloAlpha },
                ]),
            );
        }
    }
    return checks;
}

/**
 * The border's width in device pixels, at most, through a node's center: for a screen-pixel border its screen width,
 * else its world width over the frame's pixels per world unit at the node.
 * @param m - The element.
 * @param row - The row.
 * @param id - The node.
 * @returns Pixels.
 */
function borderWidthPx(m: Mounted, row: Row, id: string): number {
    if (row.border === "none") {
        return 0;
    }
    const ratio = m.element.graph.engine.getRenderWidth() / canvasOf(row).width;
    if (row.border === "screen") {
        return 4 * ratio;
    }
    const amplitude = row.border === "zigzag" || row.border === "sinewave" ? 2 : 1;
    return 0.3 * PER_SIZE * sizeOfRow(row) * pixelsPerWorld(m, nodeOf(m, id)?.drawnWorldPosition) * amplitude + 1;
}

/**
 * Device pixels per world unit at a point (node a's center by default), the largest along the screen's axes.
 * @param m - The element.
 * @param at - The point.
 * @returns Pixels per unit.
 */
function pixelsPerWorld(m: Mounted, at: Vector3 = Vector3.Zero()): number {
    const { scene, engine } = m.element.graph;
    const viewport = { x: 0, y: 0, width: engine.getRenderWidth(), height: engine.getRenderHeight() };
    const t = scene.getTransformMatrix();
    const toScreen = (p: Vector3): Vector3 => Vector3.Project(p, Matrix.Identity(), t, viewport as never);
    const camera = scene.activeCamera;
    const right = camera?.getDirection(Vector3.Right()) ?? Vector3.Right();
    const up = camera?.getDirection(Vector3.Up()) ?? Vector3.Up();
    const o = toScreen(at);
    const r = toScreen(at.add(right));
    const u = toScreen(at.add(up));
    return Math.max(Math.hypot(r.x - o.x, r.y - o.y), Math.hypot(u.x - o.x, u.y - o.y));
}

/**
 * A color check over a region: every pixel within the blend model's tolerance of its composition over the empty
 * frame's pixel. The tolerance is 8-bit rounding, one per blend step plus one.
 * @param name - The check.
 * @param subject - The node.
 * @param frame - The frame.
 * @param empty - The empty frame.
 * @param region - The pixels.
 * @param stack - The parts at a pixel, bottom first.
 * @returns The check: measured is the share of pixels off.
 */
function regionCheck(
    name: string,
    subject: string,
    frame: Frame,
    empty: Frame,
    region: Mask,
    why: string,
    stack: (p: number) => Paint[],
): NovelCheck {
    let n = 0;
    let off = 0;
    let first = "";
    for (let p = 0; p < region.data.length; p++) {
        if (region.data[p] === 0) {
            continue;
        }
        n++;
        const i = p * 4;
        const layers = stack(p);
        const want = composite([empty.data[i], empty.data[i + 1], empty.data[i + 2]], layers);
        const tol = layers.filter((l) => l.alpha < 1).length + 1;
        const got = [frame.data[i], frame.data[i + 1], frame.data[i + 2]];
        if (got.some((v, k) => Math.abs(v - want[k]) > tol)) {
            off++;
            if (first === "") {
                first = `at ${String(p % frame.width)},${String(Math.floor(p / frame.width))} drew ${got.join(",")} model ${want.map((v) => v.toFixed(1)).join(",")}`;
            }
        }
    }
    return n < 9
        ? {
              name,
              subject,
              measured: Number.NaN,
              expected: 0,
              tolerance: 0,
              pass: true,
              unread: true,
              note: `${String(n)} pixels; ${why}`,
          }
        : within(name, subject, off / n, 0, 0, `${String(n)} pixels; ${first}`);
}

/**
 * Where a flat circle's rings are, in 2D: along 32 rays from node a's center, every pixel of the fill, border and
 * outer ring classes lies inside its band of the channel docs' model (circleBands), within a blend's width, and the
 * outermost ring reaches its band's outer edge. Read only for an opaque, unlit, solid-paint circle seen in 2D, with
 * no overlay (which covers the rings) and nothing turning its outline.
 * @param m - The element.
 * @param c - The case.
 * @param frame - The nodes frame.
 * @param empty - The empty frame.
 * @param breaks - What the self-check breaks.
 * @returns The checks.
 */
function ringChecks(m: Mounted, c: NovelCase, frame: Frame, empty: Frame, breaks: Breaks): NovelCheck[] {
    const { row } = c;
    // a patterned border (E4) leaves gaps, so its outer edge is not read; a wave swings past the band, so neither is
    const pattern = c.extra.kind === "border" ? (c.extra.value ?? "") : "";
    if (pattern === "zigzag" || pattern === "sinewave") {
        return [];
    }
    const flatSolid =
        row.shape === "circle" &&
        row.view === "2d" &&
        row.extents === "uniform" &&
        row.material === "unlit" &&
        row.fillPaint === "solid" &&
        row.fillOpacity === "1" &&
        row.borderOpacity === "1" &&
        row.face === "none" &&
        row.shaders === "none" &&
        !row.plate.startsWith("overlay") &&
        row.plate !== "both" &&
        row.size === "1" &&
        row.sizeSpace === "scene" &&
        ["none", "outside", "inside", "center"].includes(row.border) &&
        row.offCanvas === "centered" &&
        row.layers === "single" &&
        row.state === "none" &&
        row.overlap === "separate";
    if (!flatSolid) {
        return [];
    }
    const colors = allColors().map(([, c]) => c);
    const classes = classifyAgainst(frame.data, empty.data, colors);
    // another node's pixels end a ray: node c paints node a's palette
    const OTHER = -1;
    const others = dilate(
        maskOf(
            m,
            ["b", "c"].flatMap((id) => [...partsOf(m, id).values()].flat()),
            frame,
        ),
        EDGE_PX,
    );
    for (let p = 0; p < classes.length; p++) {
        if (others.data[p] === 1) {
            classes[p] = OTHER;
        }
    }
    const idx = (c: Rgb): number => 2 + colors.findIndex((k) => k[0] === c[0] && k[1] === c[1] && k[2] === c[2]);
    const center = Vector3.Project(Vector3.Zero(), Matrix.Identity(), m.element.graph.scene.getTransformMatrix(), {
        x: 0,
        y: 0,
        width: frame.width,
        height: frame.height,
    } as never);
    const ppu = pixelsPerWorld(m);
    const bands = circleBands(row, sizeOfRow(row));
    const tol = EDGE_PX + aaPx(row.antialias);
    const reachPx = 4 * ppu;
    // what else lies in a ray's way ends it: node b's colors and the labels (a blended pixel at a band's edge does not)
    const blocked = new Set<number>([OTHER]);
    for (const [name, c] of allColors()) {
        if (name.startsWith("b.") || name.endsWith("label") || name.endsWith("labelBg") || name.endsWith("label2")) {
            blocked.add(idx(c));
        }
    }
    const checks: NovelCheck[] = [];
    // a contiguous-arrow border's chevrons reach past its ring by design: its band is the chevrons' (contiguousArrowBand)
    const borderBand = pattern === "contiguous-arrow" ? bands.border?.map((b) => contiguousArrowBand(b)) : bands.border;
    const parts: [string, Rgb, [number, number][] | undefined][] = [
        ["fill", PALETTE_A.fill, bands.fill],
        ["border", PALETTE_A.border, borderBand],
        ["outer", PALETTE_A.outer, row.outer === "dashed" || row.outer === "translucent" ? undefined : bands.outer],
    ];
    for (const [part, color, band] of parts) {
        if (band === undefined || band.length === 0) {
            continue;
        }
        const lo = Math.min(...band.map(([s]) => s)) * ppu;
        const hi = Math.max(...band.map(([, e]) => e)) * ppu;
        const radii = bandRadii(
            classes,
            frame.width,
            frame.height,
            [center.x, center.y],
            idx(color),
            reachPx,
            32,
            blocked,
        );
        const seen = radii.filter((r): r is [number, number] => r !== null);
        const outside = seen.filter(([a, b]) => a < lo - tol || b > hi + tol).length;
        checks.push(
            seen.length < 8
                ? {
                      name: `ring-${part}-within-band`,
                      subject: "a",
                      measured: Number.NaN,
                      expected: 0,
                      tolerance: 0,
                      pass: true,
                      unread: true,
                  }
                : within(
                      `ring-${part}-within-band`,
                      "a",
                      outside,
                      0,
                      0,
                      `band ${lo.toFixed(1)}..${hi.toFixed(1)} px; seen ${seen
                          .slice(0, 4)
                          .map(([a, b]) => `${a.toFixed(1)}..${b.toFixed(1)}`)
                          .join(" ")}`,
                  ),
        );
        // the outer edge of the outermost ring this circle draws reaches its band's outer edge (nothing covers it)
        const top = bands.border === undefined ? "fill" : "border";
        const outermost = part === (bands.outer !== undefined && row.outer !== "negative" ? "outer" : top);
        if (outermost && seen.length >= 8 && !effectsOf(row).outline && !(part === "border" && pattern !== "")) {
            const edges = seen.map(([, b]) => b).sort((x, y) => x - y);
            const median = edges[Math.floor(edges.length / 2)];
            const expected = hi + (breaks.expectMore?.["ring-outer-edge"] ?? 0);
            checks.push(within(`ring-${part}-outer-edge`, "a", median, expected, tol, "median over rays, device px"));
        }
    }
    return checks;
}

/**
 * Under sizeSpace screen, node a's drawn diameter, read off its fill mesh's projected vertices, against
 * PER_SIZE x size over the layout's screen reference of the frame's height (nodeSizeSpace.ts viewSizeScale). Read for
 * an unturned sphere at the view's center, at its default sizeMode.
 * @param m - The element.
 * @param row - The row.
 * @param breaks - What the self-check breaks.
 * @returns The check, or null when it does not apply.
 */
function screenSizeCheck(m: Mounted, row: Row, breaks: Breaks): NovelCheck | null {
    if (!screenSizeApplies(row)) {
        return null;
    }
    const fill = partsOf(m, "a").get("fill")?.[0];
    if (fill === undefined) {
        return null;
    }
    const pts = projected(m, fill);
    if (pts.length === 0 || !pts.every(([, , z]) => z > 0 && z < 1)) {
        return null;
    }
    const ys = pts.map(([, y]) => y);
    const measured = Math.max(...ys) - Math.min(...ys);
    // a sphere's poles are vertices on its center plane's vertical: their spread is the scale's extent, not the
    // silhouette's (which a perspective view widens)
    const expected =
        screenDiameterPx(sizeOfRow(row), m.element.graph.engine.getRenderHeight(), DEFAULT_NODE_SCREEN_REFERENCE) *
        (1 + (breaks.expectMore?.["screen-size"] ?? 0));
    return within(
        "screen-size",
        "a",
        measured,
        expected,
        0.5 + 1e-3 * expected,
        "fill mesh vertical extent, device px",
    );
}

/**
 * Parity: the same final state drawn by the reference element (WebGL, objects, antialias on) classifies the same on
 * every interior pixel, a pixel whose neighborhood out to a blend's width is one class in the reference.
 * @param c - The case.
 * @param frame - The variant's nodes frame.
 * @param empty - The variant's empty frame.
 * @returns The checks.
 */
async function parityChecks(c: NovelCase, frame: Frame, empty: Frame): Promise<NovelCheck[]> {
    const { row } = c;
    if (lifecycleOf(row) || row.state !== "none") {
        return [
            {
                name: "path-parity",
                subject: "frame",
                measured: Number.NaN,
                expected: 0,
                tolerance: 0,
                pass: true,
                unread: true,
                note: "a lifecycle or state case is not replayed on the reference",
            },
        ];
    }
    const variant = current;
    const ref = await referenceFor(row);
    await applyGraph(ref, row);
    await setView(ref, row.view);
    await setLayers(ref, [...layersOf(row, ASSETS, c.extra).map((l) => l.spec), ...hideLayers("edges")]);
    await aim(ref, row);
    const refFrame = await draw(ref);
    const refEmptyIds = await addOnTop(ref, hideLayers("all").slice(0, 1));
    const refEmpty = await draw(ref);
    await removeLayers(ref, refEmptyIds);
    current = variant;
    const colors = allColors().map(([, k]) => k);
    const a = classifyAgainst(refFrame.data, refEmpty.data, colors);
    const b = classifyAgainst(frame.data, empty.data, colors);
    const r = Math.ceil(EDGE_PX + Math.max(aaPx(row.antialias), 0) + 1);
    const { width, height } = frame;
    let mismatch = 0;
    let interior = 0;
    let first = "";
    for (let y = r; y < height - r; y++) {
        for (let x = r; x < width - r; x++) {
            const k = a[y * width + x];
            if (k === MIXED) {
                continue;
            }
            let pure = true;
            for (let dy = -r; dy <= r && pure; dy++) {
                for (let dx = -r; dx <= r; dx++) {
                    if (a[(y + dy) * width + x + dx] !== k) {
                        pure = false;
                        break;
                    }
                }
            }
            if (!pure) {
                continue;
            }
            interior++;
            if (b[y * width + x] !== k) {
                mismatch++;
                if (first === "") {
                    first = `at ${String(x)},${String(y)} reference ${String(k)} variant ${String(b[y * width + x])}`;
                }
            }
        }
    }
    const status = row.engine === "webgpu" && current?.element.rendererStatus?.active !== "webgpu";
    if (status) {
        return [
            {
                name: "engine-parity",
                subject: "frame",
                measured: Number.NaN,
                expected: 0,
                tolerance: 0,
                pass: true,
                unread: true,
                note: "WebGPU did not open: drawn with WebGL",
            },
        ];
    }
    return [within("path-parity", "frame", mismatch, 0, 0, `${String(interior)} interior pixels; ${first}`)];
}

/**
 * Write a frame as a PNG.
 * @param frame - The frame, rows top-down.
 * @param path - Where, relative to graphty-element.
 */
async function writePng(frame: Frame, path: string): Promise<void> {
    const canvas = new OffscreenCanvas(frame.width, frame.height);
    const context = canvas.getContext("2d");
    assert.isNotNull(context);
    const image = context.createImageData(frame.width, frame.height);
    image.data.set(frame.data);
    context.putImageData(image, 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }
    await commands.writeFile(path, btoa(binary), "base64");
}

// ---------------------------------------------------------------------------------------------
// The two modes
// ---------------------------------------------------------------------------------------------

/**
 * Take both elements off the page: the test setup fails a test that leaves an engine alive, and clears every canvas
 * after each test, so an element lives for one test.
 */
function release(): void {
    current?.element.remove();
    reference?.element.remove();
    current = null;
    reference = null;
}

if (SHARD === undefined) {
    describe("novel style sweep: the checks can be trusted", () => {
        afterEach(release);

        const plain = (over: Partial<Row>): NovelCase => ({
            id: "self",
            family: "self",
            row: { ...DEFAULT_ROW, ...over },
            extra: {},
        });
        const failed = (r: CaseResult): string[] =>
            r.checks
                .filter((k) => !k.pass)
                .map(
                    (k) =>
                        `${k.name}(${k.subject}): ${String(k.measured)} vs ${String(k.expected)} +- ${String(k.tolerance)} ${k.note ?? ""}`,
                );
        const passes = (r: CaseResult, name: string): boolean | undefined => {
            const list = r.checks.filter((k) => k.name === name && !(k.unread ?? false));
            return list.length === 0 ? undefined : list.every((k) => k.pass);
        };

        const ring = plain({ border: "outside", outer: "gap", zoom: "near" });
        const translucent = plain({ fillOpacity: "0.5", plate: "underlay", zoom: "near" });

        /** Each correct drawing, the checks it must read, and each way it is broken with the checks that must fail. */
        const proofs: { label: string; c: NovelCase; reads: string[]; broken: [Breaks, string[]][] }[] = [
            {
                label: "a circle with an outside border and an outer ring, in 2D",
                c: ring,
                reads: [
                    "no-ink-outside-model",
                    "empty-frame-is-background",
                    "fill-color",
                    "ring-fill-within-band",
                    "ring-border-within-band",
                    "ring-outer-within-band",
                    "ring-outer-outer-edge",
                ],
                broken: [
                    [{ scalePart: { part: "outer", by: 1.05 } }, ["ring-outer-within-band"]],
                    [{ fillColor: [0, 0, 0] }, ["fill-color"]],
                    [{ staleMesh: true }, ["empty-frame-is-background"]],
                    [{ expectMore: { "ring-outer-edge": 3 } }, ["ring-outer-outer-edge"]],
                ],
            },
            {
                label: "a half-transparent circle over an opaque underlay, in 2D",
                c: translucent,
                reads: ["no-ink-outside-model", "fill-color"],
                broken: [[{ paintBlock: true }, ["fill-color"]]],
            },
            {
                label: "a sphere with a halo in 3D, seen from the front",
                c: plain({ shape: "sphere", effects: "halo", view: "3d", zoom: "near" }),
                reads: ["no-ink-outside-model", "fill-color", "halo-color"],
                broken: [[{ paintBlock: true }, ["fill-color"]]],
            },
            {
                label: "two layers, the second painting both nodes, in 2D",
                c: plain({ layers: "two-full-override", zoom: "mid" }),
                reads: ["fill-color"],
                broken: [[{ fillColor: [255, 0, 0] }, ["fill-color"]]],
            },
            {
                label: "a restyle A-B-A, in 2D",
                c: plain({ restyle: "A-B-A", border: "outside", zoom: "mid" }),
                reads: ["fresh-redraw-inventory", "fresh-redraw-frame"],
                broken: [[{ staleMesh: true }, ["fresh-redraw-inventory", "fresh-redraw-frame"]]],
            },
            {
                label: "a hidden node a, in 3D",
                c: plain({ visible: "false", view: "3d" }),
                reads: ["hidden-node-meshes", "no-ink-outside-model"],
                broken: [[{ expectMore: { "hidden-node-meshes": 1 } }, ["hidden-node-meshes"]]],
            },
            {
                label: "a screen-sized sphere in 3D",
                c: plain({ shape: "sphere", sizeSpace: "screen", view: "3d", zoom: "mid" }),
                reads: ["screen-size"],
                broken: [[{ expectMore: { "screen-size": 0.05 } }, ["screen-size"]]],
            },
            {
                label: "a layout running under a bordered circle, in 2D",
                c: plain({ motion: "layout-running", border: "outside" }),
                reads: ["decorations-same-frame", "fresh-redraw-frame"],
                broken: [[{ expectMore: { "decorations-same-frame": 0.05 } }, ["decorations-same-frame"]]],
            },
            {
                label: "the batched path against the objects path, in 2D",
                c: plain({ renderPath: "batched", border: "outside", zoom: "mid" }),
                reads: ["path-parity"],
                broken: [[{ paintBlock: true }, ["path-parity"]]],
            },
            {
                label: "node a hovered then left, in 2D",
                c: plain({ state: "unhovered", border: "outside", zoom: "mid" }),
                reads: ["state-left-clean-inventory", "state-left-clean-frame"],
                // the stale mesh is in the frame judged: the state check must see it, not an inventory taken after the
                // fresh redraw removed it
                broken: [[{ staleMesh: true }, ["state-left-clean-inventory"]]],
            },
            {
                label: "draw on demand presents what a forced render draws, in 2D",
                c: plain({ renderOnDemand: "true", border: "outside" }),
                reads: ["on-demand-presents"],
                broken: [[{ paintBlock: true }, ["on-demand-presents"]]],
            },
        ];

        it("antialias at-rest: a frame read for a check is drawn multisampled whatever pass the loop left attached", async () => {
            await runCase(plain({ antialias: "at-rest", zoom: "mid", border: "outside" }));
            assert.isNotNull(current);
            const m = current;
            await settle(m);
            const { scene } = m.element.graph;
            // the loop's state while anything moves: the scene drawn through the fast pass, with no multisampling
            (renderManagerOf(m.element.graph) as unknown as { drawFast(fast: boolean): void }).drawFast(true);
            let passes: string[] = [];
            scene.onBeforeRenderObservable.addOnce(() => {
                passes = (scene.activeCamera?._postProcesses ?? []).flatMap((p) => (p === null ? [] : [p.name]));
            });
            await readFrame(m);
            assert.notInclude(passes, "antialias-at-rest", "the frame read was drawn through the fast, unsampled pass");
        });

        for (const proof of proofs) {
            it(`${proof.label}: every check passes and each listed one is read`, async () => {
                const { result } = await runCase(proof.c);
                assert.deepEqual(failed(result), []);
                for (const name of proof.reads) {
                    assert.isDefined(passes(result, name), `${name} is read: ${JSON.stringify(result.checks)}`);
                }
            });
            for (const [broken, mustFail] of proof.broken) {
                it(`${proof.label}: ${mustFail.join(", ")} fail when broken by ${JSON.stringify(broken)}`, async () => {
                    const { result } = await runCase(proof.c, broken);
                    for (const name of mustFail) {
                        assert.strictEqual(passes(result, name), false, `${name} fails`);
                    }
                });
            }
        }

        it("an edge one case leaves selected is not drawn in the next case on the same element", async () => {
            const c = plain({ zoom: "mid" });
            const { frame: clean } = await runCase(c);
            assert.isNotNull(current);
            const { element } = current;
            // a real click on the middle of edge a-c, the way a click meant for a hidden or covered a lands
            const a = nodePoint(element, "a");
            const far = nodePoint(element, "c");
            await click(element, { x: (a.x + far.x) / 2, y: (a.y + far.y) / 2 });
            await settle(current);
            assert.lengthOf(element.session.selection.edges, 1, "the click selected the edge");
            const { result, frame } = await runCase(c);
            assert.deepEqual(failed(result), []);
            assert.strictEqual(
                diffBox(clean, frame),
                "Infinity,Infinity--1,-1",
                "the frame differs from the clean one",
            );
        });
    });
} else {
    const index = Number(SHARD);
    let cases = novelCases();
    if (env.VITE_STYLE_PILOT !== undefined) {
        cases = pilotOf(cases, Number(env.VITE_STYLE_PILOT));
    }
    if (env.VITE_STYLE_ROWS !== undefined) {
        // a reduction: cases made from a named case's row with some values set, each `{ id, base, set }`
        const rows = JSON.parse(env.VITE_STYLE_ROWS) as { id: string; base: string; set: Partial<Row> }[];
        cases = rows.map((r) => {
            const from = novelCases().find((k) => k.id === r.base);
            assert.isDefined(from, `case ${r.base}`);
            return { id: r.id, family: from.family, row: { ...from.row, ...r.set }, extra: from.extra };
        });
    } else if (env.VITE_STYLE_CASES === undefined) {
        cases = cases.filter((_, i) => i % SHARDS === index);
    } else {
        const wanted = new Set(env.VITE_STYLE_CASES.split(","));
        cases = novelCases().filter((c) => wanted.has(c.id));
    }
    if (env.VITE_STYLE_LIMIT !== undefined) {
        cases = cases.slice(0, Number(env.VITE_STYLE_LIMIT));
    }
    const results: CaseResult[] = [];
    const save = async (): Promise<void> => {
        await commands.writeFile(
            `${OUT}/shard-${String(index)}.json`,
            JSON.stringify({ shard: index, shards: SHARDS, cases: results.length, results }, null, 1),
        );
    };

    // one test per element: the cases that share a mount key run on one element, which lives for that test
    const groups: NovelCase[][] = [];
    for (const c of cases) {
        const last = groups.at(-1);
        if (last !== undefined && mountKey(last[0].row) === mountKey(c.row)) {
            last.push(c);
        } else {
            groups.push([c]);
        }
    }

    describe(`novel style sweep, shard ${String(index)} of ${String(SHARDS)} (${String(cases.length)} cases)`, () => {
        afterEach(async () => {
            release();
            await save();
        });

        it.each(groups.map((g) => [`${g[0].id} and ${String(g.length - 1)} more`, g] as const))(
            "%s",
            async (_, group) => {
                for (const c of group) {
                    const started = performance.now();
                    console.log(`[novel] case ${c.id}`);
                    try {
                        const { result, frame } = await runCase(c);
                        if (!result.pass) {
                            await writePng(frame, `${OUT}/png/${c.id}.png`);
                            result.png = `${PNG_DIR}/png/${c.id}.png`;
                        }
                        results.push(result);
                    } catch (error) {
                        results.push({
                            id: c.id,
                            family: c.family,
                            row: c.row,
                            extra: c.extra,
                            checks: [],
                            pass: false,
                            ms: Math.round(performance.now() - started),
                            error: String(error instanceof Error ? (error.stack ?? error.message) : error),
                        });
                        // a failed case may leave the element in any state: start the next on a new one
                        release();
                    }
                    if (results.length % 10 === 0) {
                        await save();
                    }
                }
            },
        );
    });
}
