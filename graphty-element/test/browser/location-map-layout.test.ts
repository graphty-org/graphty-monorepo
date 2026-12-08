/**
 * @file The location map layout in a real Graph: OpenFlights' airports placed at their latitude
 * and longitude on the projected map, the map drawn under them with its credits, flat in 2D,
 * a flat map or a globe in 3D, raised and great-circle arcs for edges, and nodes with no location
 * put in a tray and reported.
 */

import "../../src/graphty-element";

import type { AbstractMesh } from "@babylonjs/core";
import type { GraphSnapshot } from "@graphty/graph-format";
import { openflights } from "@graphty/graph-samples/datasets/openflights";
import { createMapFrame, longitudeIn } from "babylonjs-map/projection";
import { afterEach, assert, beforeEach, describe, it, vi } from "vitest";

import type { Edge } from "../../src/Edge";
import type { LayoutWarningEvent } from "../../src/events";
import { Graph, operationQueueOf } from "../../src/Graph";
import type { LocationMapFrame } from "../../src/layout/locationMap/place";
import { LocationMapLayout } from "../../src/layout/LocationMapLayoutEngine";
import { drawnFrames } from "../helpers/drawn-frames";

/**
 * OpenFlights from graph-samples' build output, never the network.
 * @returns The response holding the gzipped snapshot.
 */
async function local(): Promise<Response> {
    const served = await import("../../../graph-samples/dist/data/v1/openflights.gsnp.gz?url");
    return fetch(served.default);
}

/**
 * The graph's location map layout.
 * @param graph - The graph.
 * @returns Its layout engine, asserted to be the location map.
 */
function mapEngineOf(graph: Graph): LocationMapLayout {
    const engine = graph.getLayoutManager().layoutEngine;
    assert.instanceOf(engine, LocationMapLayout);
    return engine;
}

/**
 * How the location map laid the map in the scene, asserted to be on the surface asked for.
 * @param graph - The graph.
 * @param surface - The surface expected: a flat map or a globe.
 * @returns The frame.
 */
function mapFrameOf<S extends LocationMapFrame["surface"]>(
    graph: Graph,
    surface: S,
): Extract<LocationMapFrame, { surface: S }> {
    const frame = mapEngineOf(graph).geoFrame;
    assert(frame?.surface === surface, `the map was laid out ${surface === "flat" ? "flat" : "on a globe"}`);
    return frame as Extract<LocationMapFrame, { surface: S }>;
}

const FLIGHTS: GraphSnapshot = await openflights({ fetch: local });
/** Enough airports and routes to cover the world, few enough to draw quickly. */
const AIRPORTS = 400;

/**
 * The first airports as node records, with their coordinates.
 * @returns The records.
 */
function airportRecords(): Record<string, unknown>[] {
    return Array.from({ length: AIRPORTS }, (_, row) => ({
        id: String(FLIGHTS.ids.idOf(row)),
        latitude: FLIGHTS.nodes.value("latitude", row),
        longitude: FLIGHTS.nodes.value("longitude", row),
    }));
}

/**
 * Routes between the first airports.
 * @param limit - The most routes.
 * @returns The edge records.
 */
function routeRecords(limit: number): { src: string; dst: string }[] {
    const out: { src: string; dst: string }[] = [];
    for (let e = 0; e < FLIGHTS.edgeCount && out.length < limit; e++) {
        const s = FLIGHTS.edgeSource(e);
        const t = FLIGHTS.edgeTarget(e);
        if (s < AIRPORTS && t < AIRPORTS && s !== t) {
            out.push({ src: String(FLIGHTS.ids.idOf(s)), dst: String(FLIGHTS.ids.idOf(t)) });
        }
    }

    return out;
}

describe("the location map layout", () => {
    let container: HTMLDivElement;
    let graph: Graph;
    let warnings: Omit<LayoutWarningEvent, "type">[];

    beforeEach(async () => {
        container = document.createElement("div");
        container.style.width = "600px";
        container.style.height = "400px";
        container.style.position = "relative";
        document.body.appendChild(container);
        graph = new Graph(container);
        await graph.init();
        warnings = [];
        graph.addListener("layout-warning", (event) => {
            warnings.push({ layoutType: event.layoutType, code: event.code, params: event.params });
        });
    });

    afterEach(() => {
        graph.dispose();
        container.remove();
    });

    /** Let the element draw until its layout has published its answer. */
    async function settled(): Promise<void> {
        await operationQueueOf(graph).waitForCompletion();
        const manager = graph.getLayoutManager();
        while (!(manager.layoutEngine?.isSettled ?? false) || manager.running) {
            await drawnFrames(graph.getScene(), 1);
        }
    }

    /**
     * Where a node is drawn.
     * @param id - The node.
     * @returns Its position.
     */
    function at(id: string): { x: number; y: number; z: number } {
        const position = graph.getNode(id)?.getPosition();
        assert.isDefined(position, id);
        return { x: position.x, y: position.y, z: position.z };
    }

    /**
     * Load airports (and routes), choose the layout, and wait for it.
     * @param options - The layout's options.
     * @param routes - How many routes.
     */
    async function placeAirports(options: Record<string, unknown> = {}, routes = 0): Promise<void> {
        await graph.addNodes(airportRecords());
        if (routes > 0) {
            await graph.addEdges(routeRecords(routes));
        }

        await graph.setLayout("location-map", options);
        await settled();
    }

    it("places OpenFlights' airports at their projected coordinates in 2D, found with no options", async () => {
        await graph.setViewMode("2d");
        await placeAirports();

        const { bounds } = mapFrameOf(graph, "flat");
        const frame = createMapFrame({ projection: "web-mercator", bounds, size: 100 });
        for (const row of [0, 57, 199, AIRPORTS - 1]) {
            const id = String(FLIGHTS.ids.idOf(row));
            const lat = Number(FLIGHTS.nodes.value("latitude", row));
            const lon = Number(FLIGHTS.nodes.value("longitude", row));
            // the box may run past 180 degrees (the gap rule), so a longitude is shifted into it
            const expected = frame.toScene({ lat, lon: longitudeIn(lon, bounds) });
            const drawn = at(id);
            // co-located airports are spread by up to a few node sizes
            assert.closeTo(drawn.x, expected.x, 3, `${id} x`);
            assert.closeTo(drawn.y, expected.y, 3, `${id} y`);
            assert.equal(drawn.z, 0);
        }

        assert.deepEqual(
            warnings.filter((w) => w.layoutType === "location-map"),
            [],
        );
    });

    it("draws the map under the nodes, draws no credit over the canvas, and removes the map with another layout", async () => {
        await placeAirports({ latitude: "latitude", longitude: "longitude" });
        // a hang guard for the bundled picture loading, not a pass/fail timing
        await vi.waitFor(() => {
            assert.equal(graph.basemapStatus.state, "ready");
        });
        assert.equal(graph.basemapStatus.source, "natural-earth");
        // Natural Earth is public domain: nothing to credit.
        assert.deepEqual(graph.basemapStatus.attribution, []);

        // A tile service's credit is reported as data, and never drawn over the canvas (owner, 2026-11-15).
        await graph.setLayout("location-map", {
            latitude: "latitude",
            longitude: "longitude",
            map: { source: "openstreetmap" },
        });
        await settled();
        // a hang guard for the tiles loading, not a pass/fail timing
        await vi.waitFor(() => {
            assert.equal(graph.basemapStatus.source, "openstreetmap");
            assert.equal(graph.basemapStatus.state, "ready");
        });
        assert.include(graph.basemapStatus.attribution, "(c) OpenStreetMap contributors");
        assert.notInclude(container.textContent, "OpenStreetMap");

        await graph.setLayout("circular");
        await settled();
        await drawnFrames(graph.getScene(), 1);
        assert.equal(graph.basemapStatus.state, "off");
    });

    it("switches between a 2D map and a globe in 3D, with raised arcs and great-circle arcs", async () => {
        await graph.setViewMode("3d");
        await placeAirports({ mapDimension: "2d" }, 60);
        const edges = [...graph.getDataManager().edges.values()];
        assert.isAbove(edges.length, 10);

        // flat 3D: nodes just above the map (toward the camera), edges raised toward the camera
        await drawnFrames(graph.getScene(), 2);
        const id = String(FLIGHTS.ids.idOf(0));
        assert.isBelow(at(id).z, 0);
        const flatArc = longestCurve(edges);
        assert.isNotNull(flatArc);
        const lowest = Math.min(...(flatArc ?? []).map((p) => p.z));
        assert.isBelow(lowest, at(id).z - 0.5, "the arc rises off the map");

        await graph.setLayout("location-map", { mapDimension: "3d" });
        await settled();
        await drawnFrames(graph.getScene(), 2);
        const p = at(id);
        const { radius } = mapFrameOf(graph, "globe");
        // the radius makes the data span `size` units of arc; a node sits half its size above it
        assert.closeTo(Math.hypot(p.x, p.y, p.z), radius, 2, "on the globe's surface");
        const globeArc = longestCurve(edges);
        assert.isNotNull(globeArc);
        const radii = (globeArc ?? []).map((q) => Math.hypot(q.x, q.y, q.z));
        // a thousandth of the radius: 0.1 when the globe's radius was 100
        assert.isAbove(
            Math.max(...radii),
            Math.max(radii[0], radii.at(-1) ?? 0) + radius / 1000,
            "the arc rises off the globe",
        );
        await vi.waitFor(() => {
            assert.notEqual(graph.basemapStatus.state, "off");
        });

        // back to 2D: the flat map, straight edges
        await graph.setViewMode("2d");
        await settled();
        await drawnFrames(graph.getScene(), 2);
        mapFrameOf(graph, "flat");
        assert.isNull(longestCurve(edges));
    });

    it("draws a globe mapScale times larger under nodes, edges and arcs that keep their size", async () => {
        await graph.setViewMode("3d");
        const id = String(FLIGHTS.ids.idOf(0));
        const edges = (): Edge[] => [...graph.getDataManager().edges.values()];
        /**
         * How deep a mesh stands in the camera's view.
         * @param mesh - The mesh.
         * @returns Its depth.
         */
        function depthInView(mesh: AbstractMesh): number {
            const m = graph.getScene().activeCamera?.getViewMatrix().m ?? [];
            const p = mesh.getAbsolutePosition();
            return p.x * m[2] + p.y * m[6] + p.z * m[10] + m[14];
        }

        /** What the globe and the drawing measure at one mapScale, at the default view. */
        async function measure(
            mapScale: number,
            sizeSpace: "scene" | "screen",
        ): Promise<{
            radius: number;
            lift: number;
            nodeWorld: number;
            nodeOverHeight: number;
            widths: number[];
            arcRise: number;
        }> {
            graph.setLayoutBehavior({ node: { sizeSpace } });
            await graph.setLayout("location-map", { mapScale });
            await settled();
            await drawnFrames(graph.getScene(), 2);
            const frame = mapFrameOf(graph, "globe");
            const p = at(id);
            const mesh = graph.getNode(id)?.mesh;
            assert.isDefined(mesh);
            const curve = longestCurve(edges()) ?? [];
            const first = curve[0];
            const last = curve.at(-1) ?? first;
            const surface = Math.max(Math.hypot(first.x, first.y, first.z), Math.hypot(last.x, last.y, last.z));
            const rise = Math.max(...curve.map((q) => Math.hypot(q.x, q.y, q.z))) - surface;
            const chord = Math.hypot(first.x - last.x, first.y - last.y, first.z - last.z);
            return {
                radius: frame.radius,
                lift: Math.hypot(p.x, p.y, p.z) - frame.radius,
                nodeWorld: mesh.getBoundingInfo().boundingBox.extendSizeWorld.length(),
                // a node's scene size over its depth in the view: what one size on screen holds
                // fixed, however the camera stands
                nodeOverHeight: mesh.getBoundingInfo().boundingBox.extendSizeWorld.length() / depthInView(mesh),
                widths: edges().map((e) => e.drawnLine?.width ?? Number.NaN),
                arcRise: rise / chord,
            };
        }

        await placeAirports({}, 60);
        const one = await measure(1, "scene");
        const three = await measure(3, "scene");
        assert.closeTo(three.radius / one.radius, 3, 1e-9, "the globe is three times larger");
        assert.closeTo(three.lift, one.lift, 1e-3, "a node stands the same height above it");
        assert.closeTo(three.nodeWorld, one.nodeWorld, 1e-6, "a node keeps its size in scene units");
        assert.deepEqual(three.widths, one.widths, "an edge keeps its width");
        assert.closeTo(three.arcRise, one.arcRise, 0.02, "an arc still rises in proportion to the distance it spans");

        // on screen: a screen-sized node keeps its size on screen, so it does not grow with the globe
        const screenOne = await measure(1, "screen");
        const screenThree = await measure(3, "screen");
        assert.isAbove(screenOne.nodeOverHeight, 0);
        assert.closeTo(
            screenThree.nodeOverHeight / screenOne.nodeOverHeight,
            1,
            0.01,
            "a node keeps its size on screen",
        );
    });

    it("draws the 2D map mapScale times larger under nodes and edges that keep their size, framed whole", async () => {
        await graph.setViewMode("2d");
        const ids = [String(FLIGHTS.ids.idOf(0)), String(FLIGHTS.ids.idOf(57))];
        /**
         * A node's size in the drawing's plane: in 2D its depth is only a draw order, not scaled with the view.
         * @param mesh - The node's mesh.
         * @returns The half-diagonal of its box across x and y, in the world.
         */
        const across = (mesh: AbstractMesh): number => {
            const { x, y } = mesh.getBoundingInfo().boundingBox.extendSizeWorld;
            return Math.hypot(x, y);
        };
        /** What the map and the drawing measure at one mapScale, at the default view. */
        async function measure(
            mapScale: number,
            sizeSpace: "scene" | "screen",
        ): Promise<{ apart: number; nodeWorld: number; viewHeight: number; mapHeight: number; widths: number[] }> {
            graph.setLayoutBehavior({ node: { sizeSpace } });
            await graph.setLayout("location-map", { mapScale });
            await settled();
            await drawnFrames(graph.getScene(), 2);
            const frame = mapFrameOf(graph, "flat");
            const camera = graph.getScene().activeCamera;
            const [a, b] = ids.map((id) => at(id));
            const mesh = graph.getNode(ids[0])?.mesh;
            assert.isDefined(mesh);
            return {
                apart: Math.hypot(a.x - b.x, a.y - b.y),
                nodeWorld: across(mesh),
                viewHeight: (camera?.orthoTop ?? Number.NaN) - (camera?.orthoBottom ?? Number.NaN),
                mapHeight: frame.mapFrame.height,
                widths: [...graph.getDataManager().edges.values()].map((e) => e.drawnLine?.width ?? Number.NaN),
            };
        }

        await placeAirports({}, 60);
        const one = await measure(1, "scene");
        const six = await measure(6, "scene");
        assert.closeTo(six.apart / one.apart, 6, 0.01, "nodes are drawn six times further apart");
        assert.closeTo(six.mapHeight / one.mapHeight, 6, 1e-6, "on a map six times larger");
        assert.closeTo(six.nodeWorld, one.nodeWorld, 1e-6, "a node keeps its size in scene units");
        assert.deepEqual(six.widths, one.widths, "an edge keeps its width");
        assert.closeTo(six.viewHeight / one.viewHeight, 6, 0.6, "the default view still frames the whole map");
        assert.isAtLeast(six.viewHeight, six.mapHeight, "the whole map is in view");

        // on screen: the map is framed whole, so a map six times larger only gives its nodes room
        // when a node screen-sized against the drawn map is six times smaller against the view
        const screenOne = await measure(1, "screen");
        const screenSix = await measure(6, "screen");
        assert.closeTo(
            screenSix.nodeWorld / screenSix.viewHeight / (screenOne.nodeWorld / screenOne.viewHeight),
            1 / 6,
            0.01,
            "a node is six times smaller against the map in view",
        );

        // flatNodeScale gives those nodes back some size, under the same map
        await graph.setLayout("location-map", { mapScale: 6, flatNodeScale: 2 });
        await settled();
        await drawnFrames(graph.getScene(), 2);
        const mesh = graph.getNode(ids[0])?.mesh;
        assert.isDefined(mesh);
        assert.closeTo(across(mesh) / screenSix.nodeWorld, 2, 0.02, "a node is drawn twice the size");
    });

    it("still builds from a saved nodeScale, which node.sizeSpace replaced, and drops it", async () => {
        await graph.setViewMode("2d");
        await placeAirports({ nodeScale: "screen" });
        const engine = mapEngineOf(graph);
        assert.isNotNull(engine.geoFrame, "the map was laid out");
        assert.notProperty(engine.config, "nodeScale");
        assert.strictEqual(graph.getNode(String(FLIGHTS.ids.idOf(0)))?.drawnScale, 1, "nothing sizes it on screen");
    });

    it("keeps a city's whole 2D map in front of the far clip plane in 3D, however far the camera is", async () => {
        // A few stops across Venice: the flat map goes on past them for a whole world, thousands of
        // times wider than the data, and a view tilted over it must not cut it off along a line.
        await graph.addNodes([
            { id: "a", latitude: 45.44, longitude: 12.31 },
            { id: "b", latitude: 45.43, longitude: 12.34 },
            { id: "c", latitude: 45.41, longitude: 12.37 },
        ]);
        await graph.setLayout("location-map", { mapDimension: "2d", mapScale: 6 });
        await settled();
        const frame = mapFrameOf(graph, "flat").mapFrame;
        const [[west], [east]] = frame.bounds;
        const center = (west + east) / 2;
        const max = frame.projection.maxLatitude;
        const camera = graph.getScene().activeCamera;
        assert.isNotNull(camera);
        const eye = camera.globalPosition;
        let farthest = 0;
        for (const lon of [center - 180, center + 180]) {
            for (const lat of [-max, max]) {
                const { x, y } = frame.toScene({ lat, lon });
                farthest = Math.max(farthest, Math.hypot(x - eye.x, y - eye.y, eye.z));
            }
        }
        assert.isAtLeast(camera.maxZ, farthest, "the far plane reaches the map's farthest corner");
    });

    it("leaves the depth range room for the globe map's stacking past its edge, seen from afar", async () => {
        // A city on a globe six times larger: the default view stands hundreds of thousands of
        // units off. A tile pushed back past the far end of the depth range is clamped there, ties
        // with the globe's far side, and the far side shows through in bands.
        await graph.setViewMode("3d");
        await graph.addNodes([
            { id: "a", latitude: 45.44, longitude: 12.31 },
            { id: "b", latitude: 45.43, longitude: 12.34 },
            { id: "c", latitude: 45.41, longitude: 12.37 },
        ]);
        // A tile service drawn over the bundled world, from this page: every tile one green picture.
        const tile = document.createElement("canvas");
        tile.width = 4;
        tile.height = 4;
        const context = tile.getContext("2d");
        assert.isNotNull(context);
        context.fillStyle = "#00ff00";
        context.fillRect(0, 0, 4, 4);
        const map = { tiles: tile.toDataURL("image/png"), attribution: "green" };
        await graph.setLayout("location-map", { mapDimension: "3d", mapScale: 6, map });
        await settled();
        const tiles = (): AbstractMesh[] =>
            graph.getScene().meshes.filter((m) => m.name.includes("-tile-") && m.isEnabled());
        while (!tiles().some((m) => m.name.includes("green"))) {
            await drawnFrames(graph.getScene(), 1);
        }
        const { radius } = mapFrameOf(graph, "globe");
        const camera = graph.getScene().activeCamera;
        assert.isNotNull(camera);
        const pushes = tiles().map((m) => m.material?.zOffsetUnits ?? 0);
        assert.isAbove(Math.max(...pushes), 0, "the bundled world is pushed under the tile service");
        // Where the globe's edge is: the farthest point of the near side, from the eye.
        const edge = Math.sqrt(camera.globalPosition.lengthSquared() - radius * radius);
        const [n, f] = [camera.minZ, camera.maxZ];
        const depth = (f / (f - n)) * (1 - n / edge);
        // A 24-bit depth buffer: one unit of a depth offset is 2^-24 of the range.
        const room = (1 - depth) * 2 ** 24;
        assert.isAbove(room, Math.max(...pushes), "the largest push still lands inside the depth range");
    });

    it("puts nodes with no usable location in a tray and reports them", async () => {
        await graph.addNodes([
            { id: "JFK", where: "40.64, -73.78" },
            { id: "LHR", where: "51.47, -0.45" },
            { id: "lost", where: "somewhere" },
            { id: "blank", where: "" },
        ]);
        await graph.setLayout("location-map", { location: "where" });
        await settled();

        const unparsed = warnings.find((w) => w.code === "W_LOCATION_UNPARSED");
        assert.isDefined(unparsed);
        assert.deepInclude(unparsed?.params, { missing: 1, unparsed: 1, total: 4 });
        const lowestPlaced = Math.min(at("JFK").y, at("LHR").y);
        assert.isBelow(at("lost").y, lowestPlaced);
        assert.isBelow(at("blank").y, lowestPlaced);
        assert.isFalse(at("lost").x === 0 && at("lost").y === 0, "never at latitude 0, longitude 0");
    });

    it("keeps nodes with no usable location off the canvas with unplaced: hide, still reporting them", async () => {
        await graph.addNodes([
            { id: "JFK", where: "40.64, -73.78" },
            { id: "LHR", where: "51.47, -0.45" },
            { id: "lost", where: "somewhere" },
        ]);
        await graph.addEdges([
            { src: "JFK", dst: "LHR" },
            { src: "JFK", dst: "lost" },
        ]);
        /** Whether the node and the edge to it are drawn, and the reported unplaced nodes. */
        const seen = async (): Promise<{ node: boolean; edge: boolean; kept: boolean; unplaced: unknown }> => {
            await settled();
            await operationQueueOf(graph).waitForCompletion();
            await drawnFrames(graph.getScene(), 1);
            const edges = [...graph.getDataManager().edges.values()];
            const toLost = edges.find((e) => e.dstId === "lost");
            const kept = edges.find((e) => e.dstId === "LHR");
            assert.isDefined(toLost);
            assert.isDefined(kept);
            return {
                node: graph.getNode("lost")?.getRenderState() === "visible" && graph.getNode("lost")?.isDrawn === true,
                edge: toLost.isRenderVisible(),
                kept: kept.isRenderVisible() && graph.getNode("JFK")?.getRenderState() === "visible",
                unplaced: graph.mapFrame?.unplaced,
            };
        };

        // In the tray first, so the node has a place it would still be drawn at.
        await graph.setLayout("location-map", { location: "where", unplaced: "tray" });
        assert.deepEqual(await seen(), { node: true, edge: true, kept: true, unplaced: ["lost"] });
        assert.isBelow(at("lost").y, Math.min(at("JFK").y, at("LHR").y));

        warnings.length = 0;
        await graph.setLayout("location-map", { location: "where", unplaced: "hide" });
        assert.deepEqual(await seen(), { node: false, edge: false, kept: true, unplaced: ["lost"] });
        const unparsed = warnings.find((w) => w.code === "W_LOCATION_UNPARSED");
        assert.deepInclude(unparsed?.params, { unparsed: 1, unplaced: 1, total: 3 });

        // Another layout draws it again.
        await graph.setLayout("circular");
        await settled();
        await operationQueueOf(graph).waitForCompletion();
        await drawnFrames(graph.getScene(), 1);
        assert.strictEqual(graph.getNode("lost")?.getRenderState(), "visible");
    });

    it("saves the map with the layout, and an undo brings back the map it replaced", async () => {
        await placeAirports();
        const session = graph.getSession();
        await session.layout.set("location-map", { options: { map: { source: "openstreetmap" } } });
        assert.deepEqual(session.layout.options.map, { source: "openstreetmap" });
        const saved = await session.project.save({ markSaved: false });
        assert.include(saved.text.replace(/\s/g, ""), '"map":{"source":"openstreetmap"}');
        await session.undo();
        await settled();
        await drawnFrames(graph.getScene(), 1);
        assert.strictEqual(graph.basemapStatus.source, "natural-earth");
    });
});

/**
 * The points of the edge whose drawn curve has the farthest apart ends, or null when every edge is straight.
 * @param edges - The edges.
 * @returns The points.
 */
function longestCurve(edges: readonly Edge[]): { x: number; y: number; z: number }[] | null {
    let best: { x: number; y: number; z: number }[] | null = null;
    let longest = -1;
    for (const edge of edges) {
        const curve = edge.drawnCurve;
        const first = curve?.[0];
        const last = curve?.at(-1);
        // the farthest apart ends: the arc that rises highest
        const chord = first === undefined || last === undefined ? -1 : first.subtract(last).length();
        if (curve !== null && chord > longest) {
            longest = chord;
            best = curve.map((v) => ({ x: v.x, y: v.y, z: v.z }));
        }
    }

    return best;
}
