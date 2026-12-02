/**
 * @file Routes on a globe hold still while the camera pulls back from a close-up on one airport to
 * the whole globe (the owner, of the demo video's globe: "the edges on the globe change size and /
 * or color 2 or three times as the camera pulls out", then "none of the edges should change,
 * appear, or disappear as the camera pulls out"). San Francisco's OpenFlights routes are laid on the
 * globe in the shot's route style (GLOBE_ROUTES: width 0 in the world, 3 px on screen, opacity
 * 0.85, arcs 0.01 high), here magenta so each one can be measured, and the camera flies the take's
 * own pull back (the growth intro's `pullBack`, its close-up, creep, pull and turn) pose by pose.
 * At each of 49 poses, every route is traced on screen about a pixel at a time, and every 8 px
 * along it, wherever it is clearly over the horizon and no other route or airport comes within
 * 6 px, it must be drawn in the route's color at its opacity (so none disappears, appears late or
 * fades) and its drawn width across the line must be its 3 px, give or take 1 (so none grows or
 * thins as the camera pulls back). Two more cases show the check catches the shot's routes as they
 * were before 2026-11-25 (9 wide in the world), and routes that fade or vanish partway.
 */

import "../../src/graphty-element";

import { Matrix, Vector3 } from "@babylonjs/core";
import type { GraphSnapshot } from "@graphty/graph-format";
import { openflights } from "@graphty/graph-samples/datasets/openflights";
import { afterEach, assert, describe, it } from "vitest";

import { pullBack } from "../../../tools/demo-video/clips/r5-intro-growth/1-growth-world.mjs";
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
const FRA = { latitude: 50.03, longitude: 8.56 };
/** How many poses of the pull back are measured, spread over its close-up, pull and turn. */
const STEPS = 48;
/** The shot's routes on screen (GLOBE_EDGE) and how see-through (tools/demo-video growth.js). */
const ROUTE_PX = 3;
const ROUTE_OPACITY = 0.85;
/** How high the routes rise, as a share of the distance between their ends (the demo's). */
const ARC_HEIGHT = 0.01;
/** The globe's radius (the shot's GLOBE size). */
const GLOBE_RADIUS = 25;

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
 * San Francisco, every airport it flies to, its routes to them, and Frankfurt (where the pull back
 * turns toward): a fan, so few routes cross and
 * one that is missing is not hidden by another drawn over the same pixels.
 * @returns The airports, the routes and San Francisco's id.
 */
function neighborhood(): {
    nodes: Record<string, unknown>[];
    edges: [string, string][];
    sfo: string;
    fra: string;
} {
    const sfo = nearestRow(SFO);
    const fra = nearestRow(FRA);
    const keep = new Set<number>([sfo, fra]);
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
    return { nodes, edges, sfo: String(FLIGHTS.ids.idOf(sfo)), fra: String(FLIGHTS.ids.idOf(fra)) };
}

/**
 * A point of the arc the element draws a great-circle route on (`edgeRoute.greatCircleArc`): along
 * the great circle between its ends' directions, its distance from the center running from one
 * end's to the other's, lifted by `height` times the straight distance between them, times
 * sin(pi t).
 * @param a - One end's center.
 * @param b - The other's.
 * @param height - The route's `edge.arcHeight`.
 * @param t - How far along, 0 to 1.
 * @returns The point.
 */
function arcAt(a: Xyz, b: Xyz, height: number, t: number): Xyz {
    const [ra, rb] = [length(a), length(b)];
    const angle = Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (ra * rb))));
    const [wa, wb] = [Math.sin((1 - t) * angle), Math.sin(t * angle)];
    const dir = {
        x: (a.x / ra) * wa + (b.x / rb) * wb,
        y: (a.y / ra) * wa + (b.y / rb) * wb,
        z: (a.z / ra) * wa + (b.z / rb) * wb,
    };
    const lift = height * length(minus(b, a));
    return scale(dir, (ra + (rb - ra) * t + lift * Math.sin(Math.PI * t)) / length(dir));
}

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * Put San Francisco's neighborhood on a globe in the shot's look, its routes magenta.
 * @param renderPath - How the element draws.
 * @param width - The routes' width: the shot's, 0 in the world and ROUTE_PX on screen, unless given.
 * @param width.world - Their `edge.width`.
 * @param width.screen - Their `edge.minScreenWidth`.
 * @returns The element and the neighborhood.
 */
async function globe(
    renderPath: "objects" | "batched",
    width = { world: 0, screen: ROUTE_PX },
): Promise<{ element: Graphty; data: ReturnType<typeof neighborhood> }> {
    const element: Graphty = document.createElement("graphty-element");
    element.renderPath = renderPath;
    element.style.display = "block";
    // the take's canvas, 1920 x 1016, at half size
    element.style.width = "960px";
    element.style.height = "508px";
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
            "edge.opacity": ROUTE_OPACITY,
            "edge.width": width.world,
            "edge.minScreenWidth": width.screen,
            "edge.arcHeight": ARC_HEIGHT,
        },
    });
    await element.graph.setLayout("location-map", {
        latitude: "latitude",
        longitude: "longitude",
        mapDimension: "3d",
        extent: "world",
        size: GLOBE_RADIUS,
    });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return { element, data };
}

/** What a pull back measured: every route sample that broke the rule, and how much it saw. */
interface Pulled {
    problems: string[];
    measuredWidths: number;
    measuredRoutes: Set<string>;
}

/** How near another route or an airport may come to a sample, in pixels, before it is not measured. */
const CLEAR_PX = 6;

/**
 * Fly the take's pull back and measure every route at each of STEPS poses.
 * @param element - The element.
 * @param data - Its neighborhood.
 * @param during - Called before the pose at that step is drawn (a check of the check).
 * @returns What it measured.
 */
async function flyPullBack(
    element: Graphty,
    data: ReturnType<typeof neighborhood>,
    during?: (step: number) => Promise<void>,
): Promise<Pulled> {
    const scene = element.graph.getScene();
    const engine = scene.getEngine();
    const where = (id: string): Xyz => {
        // read from the coordinate rows, so no Node object is built and batched rows stay batched
        const p = element.session.positions.get(id);
        assert.isDefined(p, id);
        return { x: p.x, y: p.y, z: p.z };
    };
    const routes = data.edges.map(([a, b]) => ({ name: `${a}-${b}`, a: where(a), b: where(b) }));
    const airports = data.nodes.map((n) => where(String(n.id)));
    // the take's move: its close-up, the creep, the pull and the first stretch of the turn after
    const { poses } = pullBack(where(data.sfo), where(data.fra));
    const out: Pulled = { problems: [], measuredWidths: 0, measuredRoutes: new Set() };
    for (let step = 0; step <= STEPS; step++) {
        await during?.(step);
        const pose = poses[Math.round((step / STEPS) * (poses.length - 1) * 0.85)];
        // as the take's playPoses sets it
        const d = minus(pose.p, pose.t);
        const dist = length(d);
        await element.setCameraState(
            {
                target: pose.t,
                cameraDistance: dist,
                pivotRotation: { x: Math.asin(d.y / dist), y: Math.atan2(d.x, d.z) + Math.PI, z: pose.r },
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
        const project = (p: Xyz): Vector3 =>
            Vector3.Project(new Vector3(p.x, p.y, p.z), Matrix.Identity(), transform, viewport);
        // in front of the camera and over the globe's horizon by a margin (not grazing its edge)
        const elevation = (p: Xyz): number => {
            const toEye = minus(eye, p);
            return dot(toEye, p) / (length(toEye) * length(p));
        };
        const inFront = (p: Xyz): boolean => {
            // the globe does not stand between the point and the eye (a lifted route shows past its edge)
            const d = minus(eye, p);
            const [a, b, c] = [dot(d, d), 2 * dot(p, d), dot(p, p) - (0.995 * GLOBE_RADIUS) ** 2];
            const disc = b * b - 4 * a * c;
            if (disc <= 0) {
                return true;
            }
            const [t1, t2] = [(-b - Math.sqrt(disc)) / (2 * a), (-b + Math.sqrt(disc)) / (2 * a)];
            return t2 <= 0 || t1 >= 1;
        };
        const seen = (p: Xyz, q: Vector3): boolean => q.z > 0 && q.z < 1 && inFront(p);
        const inside = (q: Vector3, margin: number): boolean =>
            q.x > -margin && q.y > -margin && q.x < w + margin && q.y < h + margin;
        // each route, sampled along its arc densely enough that its points on screen are about a pixel apart
        const traced = routes.map((route) => {
            const point = (t: number): { t: number; p: Xyz; q: Vector3 } => {
                const p = arcAt(route.a, route.b, ARC_HEIGHT, t);
                return { t, p, q: project(p) };
            };
            const pts: ReturnType<typeof point>[] = [];
            const walk = (a: ReturnType<typeof point>, b: ReturnType<typeof point>, depth: number): void => {
                const near = seen(a.p, a.q) && seen(b.p, b.q) && (inside(a.q, w) || inside(b.q, w));
                if (near && depth < 24 && Math.hypot(b.q.x - a.q.x, b.q.y - a.q.y) > 1) {
                    const m = point((a.t + b.t) / 2);
                    walk(a, m, depth + 1);
                    walk(m, b, depth + 1);
                } else {
                    pts.push(b);
                }
            };
            let last = point(0);
            pts.push(last);
            for (let k = 1; k <= 256; k++) {
                const next = point(k / 256);
                walk(last, next, 0);
                last = next;
            }
            return pts.filter((x) => seen(x.p, x.q) && inside(x.q, 2 * CLEAR_PX));
        });
        // who owns each pixel near the routes: a route's index, or -2 where two routes or an airport meet
        const owner = new Int32Array(w * h).fill(-1);
        const stamp = (x0: number, y0: number, r: number, who: number): void => {
            for (let y = Math.max(0, y0 - r); y <= Math.min(h - 1, y0 + r); y++) {
                for (let x = Math.max(0, x0 - r); x <= Math.min(w - 1, x0 + r); x++) {
                    const o = y * w + x;
                    owner[o] = owner[o] === -1 || owner[o] === who ? who : -2;
                }
            }
        };
        traced.forEach((pts, i) => {
            for (const { q } of pts) {
                stamp(Math.round(q.x), Math.round(q.y), CLEAR_PX, i);
            }
        });
        const right = camera.getDirection(Vector3.Right());
        for (const c of airports) {
            const q = project(c);
            if (q.z > 0 && q.z < 1) {
                const edge = project({ x: c.x + right.x * 0.2, y: c.y + right.y * 0.2, z: c.z + right.z * 0.2 });
                const r = Math.ceil(Math.hypot(edge.x - q.x, edge.y - q.y)) + CLEAR_PX;
                if (r < Math.max(w, h)) {
                    stamp(Math.round(q.x), Math.round(q.y), r, -2);
                }
            }
        }
        const at = (x: number, y: number): number => ((h - 1 - y) * w + x) * 4;
        // how strongly a pixel shows the magenta route: 0 or less on the map, about 180 on a route
        const ink = (x: number, y: number): number => {
            if (x < 0 || y < 0 || x >= w || y >= h) {
                return 0;
            }
            const o = at(x, y);
            return Math.min(pixels[o], pixels[o + 2]) - pixels[o + 1];
        };
        // magenta at 0.85 over anything: red and blue at least 0.85 of full, green at most 0.15
        const lo = Math.round(255 * ROUTE_OPACITY) - 10;
        const hi = Math.round(255 * (1 - ROUTE_OPACITY)) + 10;
        const label = `at pose ${String(step)} (${dist.toFixed(1)} out)`;
        traced.forEach((pts, i) => {
            const route = routes[i];
            let lastAt: Vector3 | undefined;
            let missing = 0;
            let shown = 0;
            pts.forEach(({ p, q }, k) => {
                const [x0, y0] = [Math.round(q.x), Math.round(q.y)];
                if (!inside(q, -12) || elevation(p) < 0.05 || owner[y0 * w + x0] !== i) {
                    return;
                }
                // measure a point about every 8 pixels along the route
                if (lastAt && Math.hypot(q.x - lastAt.x, q.y - lastAt.y) < 8) {
                    return;
                }
                lastAt = q;
                shown++;
                // the route's core: its most strongly inked pixel within a pixel of the sample
                let [cx, cy, best] = [x0, y0, -Infinity];
                for (let dy = -1; dy <= 1; dy++) {
                    for (let dx = -1; dx <= 1; dx++) {
                        if (ink(x0 + dx, y0 + dy) > best) {
                            [cx, cy, best] = [x0 + dx, y0 + dy, ink(x0 + dx, y0 + dy)];
                        }
                    }
                }
                const o = at(cx, cy);
                if (pixels[o] < lo || pixels[o + 2] < lo || pixels[o + 1] > hi) {
                    missing++;
                    if (missing <= 2) {
                        const rgb = `${String(pixels[o])},${String(pixels[o + 1])},${String(pixels[o + 2])}`;
                        out.problems.push(
                            `${route.name} not drawn in its color at ${String(cx)},${String(cy)} ${label}: ${rgb}`,
                        );
                    }
                    return;
                }
                // near the globe's edge a route turning over the horizon folds onto itself on screen
                if (elevation(p) < 0.2) {
                    return;
                }
                // its width across the line: each pixel's share of the core's ink, summed along the row or
                // column nearest across it, times how squarely that crosses the line (a 3 px line between
                // pixel centers reads 98/214/214/98 down a column: 2.9)
                const a = pts[Math.max(0, k - 1)].q;
                const b = pts[Math.min(pts.length - 1, k + 1)].q;
                const along = Math.hypot(b.x - a.x, b.y - a.y);
                if (along === 0) {
                    return;
                }
                const [nx, ny] = [-(b.y - a.y) / along, (b.x - a.x) / along];
                const [sx, sy] = Math.abs(nx) > Math.abs(ny) ? [1, 0] : [0, 1];
                const reach = (sign: number): number => {
                    let sum = 0;
                    for (let u = 1; u < 60; u++) {
                        const share = ink(cx + sign * u * sx, cy + sign * u * sy) / best;
                        if (share < 0.05) {
                            break;
                        }
                        sum += Math.min(1, share);
                    }
                    return sum;
                };
                const across = (1 + reach(1) + reach(-1)) * Math.max(Math.abs(nx), Math.abs(ny));
                out.measuredWidths++;
                if (Math.abs(across - ROUTE_PX) > 1) {
                    out.problems.push(
                        `${route.name} ${across.toFixed(1)} px wide at ${String(cx)},${String(cy)} ${label}`,
                    );
                }
            });
            if (shown > 0) {
                out.measuredRoutes.add(route.name);
            }
        });
    }
    return out;
}

describe("globe routes through the demo video's pull back", () => {
    it.for(["objects", "batched"] as const)(
        "no route changes width or color, appears or disappears (%s)",
        async (path) => {
            const { element, data } = await globe(path);
            const pulled = await flyPullBack(element, data);
            assert.deepEqual(pulled.problems.slice(0, 60), [], `${String(pulled.problems.length)} problems`);
            // on batched, every airport is still drawn by the batch: the routes measured are the batched ones
            const batchedNodes = path === "batched" ? data.nodes.length : 0;
            assert.equal(element.rowCounts.batchedNodes, batchedNodes, JSON.stringify(element.rowCounts));
            // and it saw what it must: most routes, and widths all along
            assert.isAbove(pulled.measuredRoutes.size, data.edges.length / 3, "routes were measured");
            assert.isAbove(pulled.measuredWidths, STEPS * 20, "widths were measured at every pose");
        },
    );

    it("catches routes drawn at a width in the world, as the shot drew them before 2026-11-25", async () => {
        // width 9 in the world, no least width on screen: the owner saw them change size as the camera pulled out
        const { element, data } = await globe("objects", { world: 9, screen: 0 });
        const pulled = await flyPullBack(element, data);
        assert.isTrue(
            pulled.problems.some((p) => p.includes("px wide")),
            `width changes reported: ${pulled.problems.slice(0, 3).join("; ")}`,
        );
    });

    it("catches routes that fade, and routes that disappear, partway through the pull back", async () => {
        const { element, data } = await globe("objects");
        // every other route fades to half; the rest vanish
        const names = data.edges.map(([a, b]) => `${a}-${b}`);
        const pulled = await flyPullBack(element, data, async (step) => {
            if (step === STEPS / 2) {
                const ids = element.session.data
                    .edges()
                    .map((e) => ({ id: e.id, i: names.indexOf(`${e.source}-${e.target}`) }));
                for (const [name, opacity, odd] of [
                    ["Faded", 0.5, 0],
                    ["Gone", 0, 1],
                ] as const) {
                    await element.session.styles.add({
                        name,
                        target: "edge",
                        selector: { match: "ids", edges: ids.filter((e) => e.i % 2 === odd).map((e) => e.id) },
                        set: { "edge.opacity": opacity },
                    });
                }
                await operationQueueOf(element.graph).waitForCompletion();
            }
        });
        const late = pulled.problems.filter(
            (p) => p.includes("not drawn in its color") && Number(/at pose (\d+)/.exec(p)?.[1]) >= STEPS / 2,
        );
        const reported = (odd: number): boolean => late.some((p) => names.indexOf(p.split(" ")[0]) % 2 === odd);
        assert.deepEqual(
            pulled.problems.filter((p) => Number(/at pose (\d+)/.exec(p)?.[1]) < STEPS / 2),
            [],
            "nothing is reported before they change",
        );
        assert.isTrue(reported(0), `a faded route is reported: ${late.slice(0, 3).join("; ")}`);
        assert.isTrue(reported(1), "a vanished route is reported");
    });
});
