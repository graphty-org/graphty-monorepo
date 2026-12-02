/**
 * @file Routes on a globe stay drawn while the camera pulls back from a close-up on one airport to
 * the whole globe (the owner, of the demo video's globe: "none of the edges should change, appear,
 * or disappear as the camera pulls out"). San Francisco's OpenFlights routes are laid on the
 * globe as great-circle arcs drawn a fixed number of pixels wide (width 0 in the world, a
 * minimum screen width), low over the map; the camera pulls back from 2 units over San Francisco
 * to the whole globe, swinging down to the equator as it goes. At every step, each route is
 * sampled along the arc the element draws it on, and the samples that are on screen, in front of
 * the globe and clear of the airports at its ends must be inked in the route's color: a route that
 * vanished, or sank under the map, fails.
 */

import "../../src/graphty-element";

import { Matrix, Vector3 } from "@babylonjs/core";
import type { GraphSnapshot } from "@graphty/graph-format";
import { openflights } from "@graphty/graph-samples/datasets/openflights";
import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { drawnFrames } from "../helpers/drawn-frames";

/**
 * OpenFlights from graph-samples' build output, never the network.
 * @returns The response holding the gzipped snapshot.
 */
async function local(): Promise<Response> {
    const served = await import("../../../graph-samples/dist/data/v1/openflights.gsnp.gz?url");
    return fetch(served.default);
}

const FLIGHTS: GraphSnapshot = await openflights({ fetch: local });
const SFO = { latitude: 37.62, longitude: -122.38 };
const STEPS = 24;
/** The close-up's distance above San Francisco, and the whole globe's from its center (the demo's). */
const CLOSE = 2;
const FAR = 115;
/** How high the routes rise, as a share of the distance between their ends (the demo's). */
const ARC_HEIGHT = 0.01;

interface Xyz {
    x: number;
    y: number;
    z: number;
}

const length = (v: Xyz): number => Math.hypot(v.x, v.y, v.z);
const scale = (v: Xyz, k: number): Xyz => ({ x: v.x * k, y: v.y * k, z: v.z * k });
const minus = (a: Xyz, b: Xyz): Xyz => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: Xyz, b: Xyz): number => a.x * b.x + a.y * b.y + a.z * b.z;

/**
 * The OpenFlights row nearest a place.
 * @param place - Its latitude and longitude.
 * @returns The row.
 */
function nearestRow(place: { latitude: number; longitude: number }): number {
    let found = 0;
    let best = Infinity;
    for (let row = 0; row < FLIGHTS.nodeCount; row++) {
        const lat = FLIGHTS.nodes.value("latitude", row) as number;
        const lon = FLIGHTS.nodes.value("longitude", row) as number;
        const d = (lat - place.latitude) ** 2 + (lon - place.longitude) ** 2;
        if (d < best) {
            best = d;
            found = row;
        }
    }
    return found;
}

/**
 * San Francisco, every airport it flies to, and its routes to them: a fan, so few routes cross and
 * one that is missing is not hidden by another drawn over the same pixels.
 * @returns The airports, the routes and San Francisco's id.
 */
function neighborhood(): { nodes: Record<string, unknown>[]; edges: [string, string][]; sfo: string } {
    const sfo = nearestRow(SFO);
    const keep = new Set<number>([sfo]);
    for (let e = 0; e < FLIGHTS.edgeCount; e++) {
        if (FLIGHTS.edgeSource(e) === sfo) {
            keep.add(FLIGHTS.edgeTarget(e));
        } else if (FLIGHTS.edgeTarget(e) === sfo) {
            keep.add(FLIGHTS.edgeSource(e));
        }
    }
    const seen = new Set<string>();
    const edges: [string, string][] = [];
    for (let e = 0; e < FLIGHTS.edgeCount; e++) {
        const [a, b] = [FLIGHTS.edgeSource(e), FLIGHTS.edgeTarget(e)];
        const key = a < b ? `${String(a)}-${String(b)}` : `${String(b)}-${String(a)}`;
        if (a !== b && (a === sfo || b === sfo) && !seen.has(key)) {
            seen.add(key);
            edges.push([String(FLIGHTS.ids.idOf(a)), String(FLIGHTS.ids.idOf(b))]);
        }
    }
    const nodes = [...keep].map((row) => ({
        id: String(FLIGHTS.ids.idOf(row)),
        latitude: FLIGHTS.nodes.value("latitude", row),
        longitude: FLIGHTS.nodes.value("longitude", row),
    }));
    return { nodes, edges, sfo: String(FLIGHTS.ids.idOf(sfo)) };
}

/**
 * Points along the arc the element draws a great-circle route on (`edgeRoute.greatCircleArc`):
 * along the great circle between its ends' directions, its distance from the center running from
 * one end's to the other's, lifted by `height` times the straight distance between them, times
 * sin(pi t).
 * @param a - One end's center.
 * @param b - The other's.
 * @param height - The route's `edge.arcHeight`.
 * @param count - How many points between the ends.
 * @returns The points.
 */
function arcPoints(a: Xyz, b: Xyz, height: number, count: number): Xyz[] {
    const [ra, rb] = [length(a), length(b)];
    const angle = Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (ra * rb))));
    const lift = height * length(minus(b, a));
    const out: Xyz[] = [];
    for (let k = 1; k <= count; k++) {
        const t = k / (count + 1);
        const [wa, wb] = [Math.sin((1 - t) * angle), Math.sin(t * angle)];
        const dir = {
            x: (a.x / ra) * wa + (b.x / rb) * wb,
            y: (a.y / ra) * wa + (b.y / rb) * wb,
            z: (a.z / ra) * wa + (b.z / rb) * wb,
        };
        out.push(scale(dir, (ra + (rb - ra) * t + lift * Math.sin(Math.PI * t)) / length(dir)));
    }
    return out;
}

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * Put San Francisco's neighborhood on a globe, its routes magenta and 3 px wide at every distance.
 * @param renderPath - How the element draws.
 * @returns The element and the neighborhood.
 */
async function globe(
    renderPath: "objects" | "batched",
): Promise<{ element: Graphty; data: ReturnType<typeof neighborhood> }> {
    const element: Graphty = document.createElement("graphty-element");
    element.renderPath = renderPath;
    element.style.display = "block";
    element.style.width = "640px";
    element.style.height = "360px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    await element.graph.setViewMode("3d");
    element.globeLook = { atmosphere: true, background: "#05070d" };
    const data = neighborhood();
    await element.session.data.addNodes(data.nodes);
    await element.session.data.addEdges(data.edges.map(([src, dst]) => ({ src, dst })));
    await element.session.styles.add({
        name: "Airports",
        target: "node",
        selector: { match: "everything" },
        set: { "node.sizeSpace": "scene", "node.size": 0.19, "node.color": "#ffffff" },
    });
    await element.session.styles.add({
        name: "Routes",
        target: "edge",
        selector: { match: "everything" },
        set: {
            "edge.color": "#ff00ff",
            "edge.arrowHead": "none",
            "edge.opacity": 0.85,
            "edge.width": 0,
            "edge.minScreenWidth": 3,
            "edge.arcHeight": ARC_HEIGHT,
        },
    });
    await element.graph.setLayout("location-map", {
        latitude: "latitude",
        longitude: "longitude",
        mapDimension: "3d",
        extent: "world",
        size: 25,
    });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return { element, data };
}

describe("globe routes as the camera pulls back from a close-up", () => {
    it.for(["objects", "batched"] as const)("keeps every route in front of the globe drawn (%s)", async (path) => {
        const { element, data } = await globe(path);
        const scene = element.graph.getScene();
        const engine = scene.getEngine();
        const where = (id: string): Xyz => {
            const p = element.getNode(id)?.getPosition();
            assert.isDefined(p, id);
            return { x: p.x, y: p.y, z: p.z };
        };
        const sfo = where(data.sfo);
        const up = scale(sfo, 1 / length(sfo));
        const level = { x: up.x, y: 0, z: up.z };
        const equator = scale(level, 1 / length(level));
        const routes = data.edges.map(([a, b]) => ({ name: `${a}-${b}`, a: where(a), b: where(b) }));
        const samples = routes.map((r) => arcPoints(r.a, r.b, ARC_HEIGHT, 15));

        const missing: string[] = [];
        let drawnAtEnd = 0;
        for (let step = 0; step <= STEPS; step++) {
            // out from the close-up to the whole globe, the look swinging down to the equator
            const k = step / STEPS;
            const distance = CLOSE * (FAR / CLOSE) ** k;
            const swing = k * k * (3 - 2 * k);
            const raw = {
                x: up.x * (1 - swing) + equator.x * swing,
                y: up.y * (1 - swing),
                z: up.z * (1 - swing) + equator.z * swing,
            };
            const dir = scale(raw, 1 / length(raw));
            await element.setCameraState(
                {
                    target: scale(sfo, Math.max(0, 1 - (distance - CLOSE) / (FAR - CLOSE))),
                    cameraDistance: distance,
                    pivotRotation: { x: Math.asin(dir.y), y: Math.atan2(dir.x, dir.z) + Math.PI, z: 0 },
                },
                { skipQueue: true },
            );
            await drawnFrames(scene, 2);
            const camera = scene.activeCamera;
            assert.isNotNull(camera);
            const eye = { x: camera.globalPosition.x, y: camera.globalPosition.y, z: camera.globalPosition.z };
            const [w, h] = [engine.getRenderWidth(), engine.getRenderHeight()];
            const pixels = (await engine.readPixels(0, 0, w, h)) as unknown as Uint8Array;
            const viewport = camera.viewport.toGlobal(w, h);
            const transform = scene.getTransformMatrix();
            const inked = (x: number, y: number): boolean => {
                for (let dy = -2; dy <= 2; dy++) {
                    for (let dx = -2; dx <= 2; dx++) {
                        const o = ((h - 1 - (y + dy)) * w + x + dx) * 4;
                        if (pixels[o] > 170 && pixels[o + 1] < 100 && pixels[o + 2] > 170) {
                            return true;
                        }
                    }
                }
                return false;
            };
            // an airport (white) drawn over the spot: the route is hidden behind it, as it should be
            const underAirport = (x: number, y: number): boolean => {
                const o = ((h - 1 - y) * w + x) * 4;
                return pixels[o] > 200 && pixels[o + 1] > 200 && pixels[o + 2] > 200;
            };
            let drawn = 0;
            routes.forEach((route, i) => {
                let shown = 0;
                let hit = 0;
                for (const p of samples[i]) {
                    // a point outside the globe whose way to the eye leads away from the center is not behind it
                    const behind = dot(minus(eye, p), p) <= 0;
                    const underEnd = length(minus(p, route.a)) < 0.4 || length(minus(p, route.b)) < 0.4;
                    const s = Vector3.Project(new Vector3(p.x, p.y, p.z), Matrix.Identity(), transform, viewport);
                    const off = s.z < 0 || s.z > 1 || s.x < 3 || s.y < 3 || s.x > w - 4 || s.y > h - 4;
                    if (!behind && !underEnd && !off && !underAirport(Math.round(s.x), Math.round(s.y))) {
                        shown++;
                        hit += inked(Math.round(s.x), Math.round(s.y)) ? 1 : 0;
                    }
                }
                if (shown >= 2) {
                    drawn++;
                    if (hit < shown / 2) {
                        missing.push(`${route.name} at ${distance.toFixed(1)} (${String(hit)}/${String(shown)})`);
                    }
                }
            });
            drawnAtEnd = drawn;
        }
        assert.isAbove(drawnAtEnd, routes.length / 2, "most routes are in front of the globe at the end");
        assert.deepEqual(
            missing,
            [],
            `every route in front of the globe is drawn at every step: ${missing.join("; ")}`,
        );
    });
});
