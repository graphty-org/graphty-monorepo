#!/usr/bin/env node
/**
 * The growth intro's zoomed-out globe has no glow at its edge, checked on a frame the real app draws:
 *
 *   node tools/demo-video/clips/r5-intro-growth/globe-edges.check.js     (DEMO_DIST=<dist> for another build)
 *
 * It opens the flights sample in the built graphty app on the GPU, puts it on the globe with the
 * clip's own look (GLOBE_LOOK) and routes (GLOBE_ROUTES), lets the element frame the whole globe,
 * then measures three things and exits 1 if any fails:
 *
 *  - pixels: in a ring just outside the globe's outline on screen (RING times its radius, the
 *    outline from the scene's camera and the element's mapFrame), the share of pixels that differ
 *    from the background; the atmosphere's blue rim lights most of that ring;
 *  - meshes: no enabled "-atmosphere" mesh in the scene;
 *  - edges: no route carries a shader (comets, packets), read through styles.explain.
 *
 * The ring is measured with the routes hidden (their arcs rise a little past the rim); the frame
 * with them is saved to <main>/tmp/demo-video/review/globe-edges.png to look at, the earth alone
 * to globe-edges-earth.png.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { PNG } from "pngjs";

import * as app from "../../lib/app.mjs";
import { appUrl, launch, mkdirp, OUT, serve } from "../../lib/env.mjs";
import { gated } from "../../lib/gate.mjs";
import { FLIGHTS } from "../ch6/map.js";
import { hideLegend } from "../r2-5b-and-more/more.js";
import { COOL, GLOBE, GLOBE_LOOK, GLOBE_ROUTES } from "./growth.js";

/** At most this share of the ring outside the globe may differ from the background. */
const MAX_RING_LIT = 0.02;
/** The ring outside the globe, in its radius on screen: past the edge's antialiasing, within the air's glow. */
const RING = [1.02, 1.08];

/**
 * The ring just outside the globe (RING times its radius on screen): how many of its pixels differ
 * from the background (the frame's top left pixel, outside the globe).
 * @param img - the decoded frame of the canvas
 * @param img.data - its RGBA bytes
 * @param img.width - its width
 * @param img.height - its height
 * @param disk - the globe on screen in the frame's pixels, { cx, cy, r }
 * @returns the background, the ring's pixels and how many of them are lit
 */
function edgeRing({ data, width, height }, disk) {
    const bg = [data[0], data[1], data[2]];
    const off = (i) => Math.max(...[0, 1, 2].map((k) => Math.abs(data[i + k] - bg[k])));
    let inRing = 0;
    let lit = 0;
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
            const f = Math.hypot(x - disk.cx, y - disk.cy) / disk.r;
            if (f < RING[0] || f > RING[1]) continue;
            inRing++;
            if (off((y * width + x) * 4) > 6) lit++;
        }
    return { bg, inRing, lit };
}

/**
 * Where the globe is on the canvas, in CSS pixels (run in the page): its center projected through
 * the scene's camera and its radius (the element's mapFrame) seen from the camera's distance.
 * @param e - the graphty element
 * @returns its center and radius and the canvas's box on the page, or null with no globe
 */
function globeOnScreen(e) {
    const scene = e.getScene();
    const root = scene.getTransformNodeByName("graphty-globe");
    const radius = e.mapFrame?.radius;
    const cam = scene.activeCamera;
    if (!root || !radius || !cam) return null;
    const c = root.getAbsolutePosition();
    const m = scene.getTransformMatrix().m;
    const w = c.x * m[3] + c.y * m[7] + c.z * m[11] + m[15];
    const nx = (c.x * m[0] + c.y * m[4] + c.z * m[8] + m[12]) / w;
    const ny = (c.x * m[1] + c.y * m[5] + c.z * m[9] + m[13]) / w;
    const box = scene.getEngine().getRenderingCanvas().getBoundingClientRect();
    const p = cam.globalPosition;
    const d = Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z);
    const r = (Math.tan(Math.asin(Math.min(1, radius / d))) / Math.tan(cam.fov / 2)) * (box.height / 2);
    return {
        cx: ((nx + 1) / 2) * box.width,
        cy: ((1 - ny) / 2) * box.height,
        r,
        box: { x: box.x, y: box.y, width: box.width, height: box.height },
    };
}

gated();
const server = await serve();
const b = await launch();
const problems = [];
try {
    const { page } = b;
    await page.goto(appUrl(server.origin), { waitUntil: "commit" });
    await app.start(page);
    await app.closeToast(page);
    await app.openSample(page, FLIGHTS);
    const el = page.getByRole("region", { name: "Graph drawing" }).locator("graphty-element");
    await el.evaluate(
        async (e, o) => {
            e.globeLook = o.look;
            await e.session.styles.add({
                name: "Globe routes",
                target: "edge",
                selector: { match: "everything" },
                set: { ...o.routes, "edge.color": o.color },
            });
            // the airports out of the way (no shader: a shaded node draws at any opacity), so the
            // disk measured is the earth's
            await e.session.styles.add({
                name: "Hidden airports",
                target: "node",
                selector: { match: "everything" },
                set: {
                    "node.opacity": 0,
                    "node.shaders": ["glass", "glass-marble", "lantern", "pearl"].map((shader) => ({
                        shader,
                        off: true,
                    })),
                },
            });
        },
        { look: GLOBE_LOOK, routes: GLOBE_ROUTES, color: COOL[0] },
    );
    // the opened sample's own layout done first, so it never lands over the globe
    await app.settled(page);
    await el.evaluate((e, globe) => e.setLayout("location-map", globe), GLOBE);
    await app.settled(page);
    // the earth's map is in (or its fallback): before that the globe is only the routes
    const map = await el.evaluate(
        (e) =>
            new Promise((done) => {
                // at most this many frames, so a map that never comes fails the check, never hangs it
                let left = 1800;
                const look = () => {
                    const now = e.mapFrame ? e.basemapStatus.state : "no map layout";
                    if (now === "ready" || now === "fallback" || left-- === 0) done(now);
                    else globalThis.requestAnimationFrame(look);
                };
                look();
            }),
    );
    if (map !== "ready") problems.push(`the earth's map did not load (${map})`);
    await hideLegend(page);
    await el.evaluate(async (e) => {
        await e.zoomToFit();
        // a little further out, like the take's end globe (about 760 of 1,080 px), so the disk
        // and the ring round it stay clear of the toolbar
        const cam = e.getCameraState();
        await e.setCameraState({ ...cam, cameraDistance: cam.cameraDistance * 1.15 }, { skipQueue: true });
    });
    await app.settled(page);
    await app.frames(page, 120);

    const facts = await el.evaluate((e) => ({
        air: e
            .getScene()
            .meshes.filter((m) => m.name.endsWith("-atmosphere") && m.isEnabled())
            .map((m) => m.name),
        shaded: e
            .getEdges()
            .filter((x) => (e.session.styles.explain({ edge: x.id }).merged["edge.shaders"] ?? []).some((s) => !s.off))
            .map((x) => x.id),
    }));
    if (facts.air.length) problems.push(`the scene draws the atmosphere (${facts.air.join(", ")})`);
    if (facts.shaded.length)
        problems.push(`${facts.shaded.length} routes carry a shader (${facts.shaded.slice(0, 5).join(", ")})`);

    const disk = await el.evaluate(globeOnScreen);
    if (!disk || disk.r < 100) problems.push(`no globe on screen (${JSON.stringify(disk)})`);
    else {
        // the whole look, to see; then the earth alone: the routes bunched at the rim rise a
        // little past it (their arcs) and would be read as a glow
        writeFileSync(
            join(mkdirp(join(OUT, "review")), "globe-edges.png"),
            await page.screenshot({ type: "png", clip: disk.box }),
        );
        await el.evaluate((e) =>
            e.session.styles.add({
                name: "Hidden routes",
                target: "edge",
                selector: { match: "everything" },
                set: { "edge.opacity": 0 },
            }),
        );
        await app.settled(page);
        await app.frames(page, 60);
        const shot = await page.screenshot({ type: "png", clip: disk.box });
        writeFileSync(join(OUT, "review", "globe-edges-earth.png"), shot);
        const ring = edgeRing(PNG.sync.read(shot), disk);
        const share = ring.lit / ring.inRing;
        console.log(`globe ${Math.round(2 * disk.r)} px across at ${Math.round(disk.cx)},${Math.round(disk.cy)}`);
        console.log(`ring outside it: ${ring.lit} of ${ring.inRing} pixels lit (${(share * 100).toFixed(1)}%)`);
        if (share > MAX_RING_LIT)
            problems.push(`the globe's edge glows: ${(share * 100).toFixed(1)}% of the ring outside it is lit`);
    }
} finally {
    await b.close();
    server.close();
}
for (const p of problems) console.log(`FAIL ${p}`);
console.log(problems.length ? "globe edges: FAIL" : "globe edges: ok, no glow at the globe's edge");
process.exit(problems.length ? 1 : 0);
