// Babylon installs scene.createPickingRay only when this loads.
import "@babylonjs/core/Culling/ray.js";

import { Camera } from "@babylonjs/core/Cameras/camera.js";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Scalar } from "@babylonjs/core/Maths/math.scalar.js";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { Scene } from "@babylonjs/core/scene.js";
import { raySphere } from "babylonjs-map/projection";

import { type FreeArea, freeArea, fullInsets, paddedArea } from "../camera/insets";
import { outline } from "../camera/outline";
import type { ViewInsets } from "../camera/types";
import type { FitBounds, FitInsets } from "../config/GraphBehavior";
import { glideTowards } from "./CameraManager";
import { PivotController } from "./PivotController";

export interface OrbitConfig {
    trackballRotationSpeed: number;
    keyboardRotationSpeed: number;
    /**
     * The fraction of the camera's distance that W or S moves the camera each frame it is held,
     * so a held key zooms by the same factor per frame however far out the camera is.
     */
    keyboardZoomSpeed: number;
    keyboardYawSpeed: number;
    twistYawSensitivity: number;
    minZoomDistance: number;
    maxZoomDistance: number;
    inertiaDamping: number;
}

/**
 * Babylon's own default far plane. The derived far plane never goes below it, so a
 * small graph keeps exactly the picture and the depth precision it had before.
 */
const DEFAULT_FAR_PLANE = 10000;

/** Babylon's own near clip plane, kept everywhere but close to a globe. */
const DEFAULT_NEAR_PLANE = 1;

/** The nearest the near clip plane comes, close to a globe, so depth keeps its precision. */
const MIN_NEAR_PLANE = 0.01;

/** How squarely the line of sight must face a {@link OrbitCameraController.surfacePlane} to reach it. */
const MIN_PLANE_FACING = 0.01;

/** No room kept clear: framing uses the whole canvas. */
const NO_INSETS: FitInsets = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 });

/**
 * What every fit keeps clear at each edge, in CSS pixels: the larger of the view insets (what
 * something else covers) and the fit insets (`camera.fitInsets`), side by side.
 * @param viewInsets - The view insets.
 * @param fitInsets - The fit insets.
 * @returns Every side.
 */
export function framingInsets(viewInsets: ViewInsets, fitInsets: FitInsets): Required<ViewInsets> {
    const view = fullInsets(viewInsets);
    const fit = fullInsets(fitInsets);
    return {
        top: Math.max(view.top, fit.top),
        right: Math.max(view.right, fit.right),
        bottom: Math.max(view.bottom, fit.bottom),
        left: Math.max(view.left, fit.left),
    };
}

/** A point a fit must keep in view, and how far the thing drawn there reaches around it. */
export interface FramingSpot {
    readonly pos: Vector3;
    readonly half: number;
}

/**
 * How far from the center the camera must stand to keep every spot in view at every angle the
 * view turns to about the vertical axis through the center, for `camera.fitBounds` "turning".
 *
 * A spot `r` from that axis and `dy` above the center, seen from a camera `d` away, is drawn
 * highest when it has turned nearest the camera: it fits when `d >= dy / tan(halfFovY) + r`.
 * Sideways it sits at `r sin(a)` and `r cos(a)` nearer, and the worst angle needs
 * `d >= r * sqrt(1 + 1 / tan(halfFovX)^2)`. Spots near the axis, the top and bottom of most
 * graphs, ask for much less than the corners of the box around them would.
 * @param center - The center the view turns about.
 * @param spots - What must stay in view.
 * @param tanX - The tangent of half the horizontal field of view.
 * @param tanY - The tangent of half the vertical field of view.
 * @param points - More spots, half 0 each, as flat x, y, z.
 * @returns The distance.
 */
export function turningFitDistance(
    center: Vector3,
    spots: readonly FramingSpot[],
    tanX: number,
    tanY: number,
    points: ArrayLike<number> = [],
): number {
    const sideways = Math.sqrt(1 + 1 / (tanX * tanX));
    let distance = 0;
    for (const { pos, half } of spots) {
        const r = Math.hypot(pos.x - center.x, pos.z - center.z) + half;
        const dy = Math.abs(pos.y - center.y) + half;
        distance = Math.max(distance, dy / tanY + r, r * sideways);
    }

    for (let at = 0; at + 2 < points.length; at += 3) {
        const r = Math.hypot(points[at] - center.x, points[at + 2] - center.z);
        const dy = Math.abs(points[at + 1] - center.y);
        distance = Math.max(distance, dy / tanY + r, r * sideways);
    }

    return distance;
}

/**
 * How far from a sphere's center a perspective camera stands for the sphere's outline to touch the
 * edges of a view whose half field of view has this tangent: `radius / sin(atan(tan))`.
 * @param radius - The sphere's radius.
 * @param tan - The tangent of half the field of view, along the view's shorter side.
 * @returns The distance.
 */
export function sphereFitDistance(radius: number, tan: number): number {
    return (radius * Math.sqrt(1 + tan * tan)) / tan;
}

/**
 * Controls a 3D orbit camera with pivot-based rotation and distance-based zoom.
 * Provides trackball-style rotation and keyboard/touch controls.
 */
export class OrbitCameraController {
    public scene: Scene;
    public camera: UniversalCamera;
    public cameraDistance: number;
    public config: OrbitConfig;
    /** Room framing leaves clear at each edge, in CSS pixels; see `camera.fitInsets`. */
    public fitInsets: FitInsets = NO_INSETS;
    /** What a fit fits into view; see `camera.fitBounds`. */
    public fitBounds: FitBounds = "box";
    /** CSS pixels a fit keeps clear at each end of the free area's shorter side, in place of its margin. */
    public fitPadding: number | undefined = undefined;
    /** The largest zoom a fit may use, in CSS pixels per world unit at the pivot; undefined for no limit. */
    public fitMaxZoom: number | undefined = undefined;

    private readonly pivotController: PivotController;

    /**
     * Margins of the canvas something else covers, in CSS pixels. Every fit keeps the graph out
     * of them, and the camera is shifted sideways so the pivot sits at the center of what is
     * left -- a lens shift, so the graph still turns about its own center.
     */
    public viewInsets: ViewInsets = {};
    /** Told each time {@link rotate}, {@link spin} or {@link zoom} moves the camera: the reader's input. */
    public onReaderMove?: () => void;

    /** Half the diagonal of the last bounding box fitted by zoomToBoundingBox. */
    #sceneRadius = 0;

    readonly #canvas: Element;

    /**
     * Expose pivot TransformNode for compatibility with existing code.
     * This is the underlying pivot from PivotController.
     * @returns The pivot TransformNode used for rotation
     */
    public get pivot(): TransformNode {
        return this.pivotController.pivot;
    }

    /**
     * Creates a new OrbitCameraController instance.
     * @param canvas - The canvas element to attach the camera to
     * @param scene - The Babylon.js scene
     * @param config - Configuration options for the orbit camera
     */
    constructor(canvas: Element, scene: Scene, config: OrbitConfig) {
        this.config = config;
        this.#canvas = canvas;

        this.scene = scene;
        this.scene.clearColor = new Color4(0, 0, 0, 1);

        // Use shared PivotController instead of raw TransformNode
        this.pivotController = new PivotController(scene);

        this.cameraDistance = 10;

        this.camera = new UniversalCamera("camera", new Vector3(0, 0, -this.cameraDistance), this.scene);
        this.camera.inputs.clear();
        this.scene.activeCamera = this.camera;
        this.camera.attachControl(canvas, true);

        // Force initial update after camera is properly set up
        this.updateCameraPosition();
    }

    /**
     * Rotate the scene by dx (yaw) and dy (pitch) amounts.
     * Delegates to PivotController for consistent rotation behavior.
     * @param dx - Horizontal rotation delta in pixels
     * @param dy - Vertical rotation delta in pixels
     */
    public rotate(dx: number, dy: number): void {
        // Match XR rotation convention: drag right = rotate right (positive yaw)
        // Pitch follows "drag up = graph moves up" convention (not inverted)
        const speed = this.config.trackballRotationSpeed;
        const sphere = this.grabSphere ?? this.surfaceFloor;
        if (sphere === null) {
            this.pivotController.rotate(dx * speed, dy * speed);
        } else {
            // Over a globe the turn is about its center, so the camera keeps its height and never
            // enters it, and slows with the height: a full-speed turn swept the camera a fixed
            // angle of the whole globe, thousands of kilometers a frame at street level.
            const scale = Math.min(1, this.#heightAbove(sphere.radius) / sphere.radius);
            this.#aboutGlobeCenter(() => {
                this.pivotController.rotate(dx * speed * scale, dy * speed * scale);
            });
        }

        this.updateCameraPosition();
        this.onReaderMove?.();
    }

    /**
     * Run a turn of the pivot about the globe's center (the origin) rather than the pivot's own
     * center: a camera framed on data looks at a point near the surface.
     * @param turn - The turn.
     */
    #aboutGlobeCenter(turn: () => void): void {
        const { center } = this.pivotController;
        this.pivotController.center = Vector3.Zero();
        turn();
        this.pivotController.center = center;
    }

    /**
     * The camera's height above a sphere at the origin.
     * @param radius - The sphere's radius.
     * @returns The height; negative inside it.
     */
    #heightAbove(radius: number): number {
        return (
            Vector3.TransformCoordinates(this.camera.position, this.pivot.computeWorldMatrix(true)).length() - radius
        );
    }

    /**
     * Turn the scene about its vertical axis on its own, for `camera.autoRotate`.
     * @param radians - The angle.
     */
    public autoTurn(radians: number): void {
        this.pivotController.rotate(radians, 0);
        this.updateCameraPosition();
    }

    /**
     * Spin the scene around the Z-axis (roll).
     * Delegates to PivotController for consistent rotation behavior.
     * @param dz - Rotation delta around Z-axis in radians
     */
    public spin(dz: number): void {
        this.pivotController.spin(dz);
        this.updateCameraPosition();
        this.onReaderMove?.();
    }

    /**
     * Zoom by adjusting camera distance.
     * Note: This uses camera-distance based zoom (not scale-based like XR).
     * This feels more natural for desktop interaction.
     * @param delta - Distance delta to adjust camera by
     */
    public zoom(delta: number): void {
        // The configured ceiling suits a small graph. A fitted large graph already sits
        // beyond it, so the ceiling follows the graph and a reader can still pull back.
        const ceiling = Math.max(this.config.maxZoomDistance, this.cameraDistance + this.#sceneRadius * 2);
        this.cameraDistance = Scalar.Clamp(this.cameraDistance + delta, this.#floor(), ceiling);
        this.onReaderMove?.();
    }

    /**
     * Zoom like {@link zoom}, keeping the point under a spot on the screen where it is: the pivot
     * slides toward that spot by the share of the distance the zoom took away.
     *
     * Exact for a point on the plane through the pivot that faces the camera, and close for a
     * node in front of or behind it.
     * ponytail: plane through the pivot, not the picked depth; pick the node under the pointer if
     * a deep 3D layout drifts noticeably.
     * @param delta - Distance delta to adjust the camera by; negative zooms in.
     * @param x - The spot's horizontal position, -1 (left edge) to 1 (right edge).
     * @param y - The spot's vertical position, -1 (bottom edge) to 1 (top edge).
     */
    public zoomToward(delta: number, x: number, y: number): void {
        const before = this.cameraDistance;
        this.zoom(delta);
        const taken = before - this.cameraDistance;
        const { tanX, tanY } = this.#halfFovTangents();
        const free = this.#freeArea();
        const slide = new Vector3((x - free.x) * tanX * taken, (y - free.y) * tanY * taken, 0);
        this.pivot.position.addInPlace(Vector3.TransformNormal(slide, this.pivot.computeWorldMatrix(true)));
        this.pivot.computeWorldMatrix(true);
        this.updateCameraPosition();
    }

    /**
     * Slide the view across the screen by a drag of some CSS pixels: the pivot moves in the plane
     * through it that faces the camera, so a point on that plane stays under the pointer. Any
     * point the view turns about moves with it.
     * @param dx - Pixels the pointer moved right.
     * @param dy - Pixels the pointer moved down.
     */
    public pan(dx: number, dy: number): void {
        const { tanY } = this.#halfFovTangents();
        const perPixel = (2 * tanY * this.cameraDistance) / Math.max(1, this.#canvas.clientHeight);
        const slide = new Vector3(-dx * perPixel, dy * perPixel, 0);
        const world = Vector3.TransformNormal(slide, this.pivot.computeWorldMatrix(true));
        this.pivot.position.addInPlace(world);
        const { center } = this.pivotController;
        if (center !== null) {
            this.pivotController.center = center.add(world);
        }
        this.pivot.computeWorldMatrix(true);
        this.updateCameraPosition();
        this.onReaderMove?.();
    }

    /**
     * Zoom by a factor of the current distance, within the same limits as `zoom`. Over a globe the
     * factor scales the camera's height above its surface instead; see {@link zoomDelta}.
     * @param factor - The distance multiplier (< 1 zooms in, > 1 zooms out)
     */
    public zoomBy(factor: number): void {
        this.zoom(this.zoomDelta(factor));
    }

    /**
     * How far a zoom by a factor moves the camera: that share of its distance from the pivot, or,
     * over a globe ({@link grabSphere} or {@link surfaceFloor}), of its height above the surface
     * along the view. The camera turns about the globe's center, so its distance is the radius
     * plus its height, and a share of that moved it near the surface by most of its height in one
     * step; a share of the height slows as the surface nears and never jumps onto it.
     * @param factor - The multiplier (< 1 zooms in, > 1 zooms out).
     * @returns The distance delta for {@link zoom}.
     */
    public zoomDelta(factor: number): number {
        const sphere = this.grabSphere ?? this.surfaceFloor;
        const span = sphere === null ? this.cameraDistance : this.cameraDistance - this.#outside(sphere.radius);
        return Math.max(0, span) * (factor - 1);
    }

    /**
     * The distance rule every programmatic writer of `cameraDistance` follows: floored at
     * `minZoomDistance`, never capped. The ceiling is a zoom-out limit for a reader, not a
     * framing limit -- a saved state for a large graph can sit beyond it, and `zoom` accepts that
     * -- while a distance under the floor would make the next zoom IN jump the camera outwards.
     * @param distance - The distance asked for.
     * @returns The distance to use.
     */
    public clampDistance(distance: number): number {
        return Math.max(distance, this.#floor());
    }

    /**
     * A sphere at the origin the camera never enters (a globe under a map layout), as its radius;
     * null for none.
     */
    public surfaceFloor: { readonly radius: number } | null = null;

    /**
     * A sphere at the origin a drag turns as a globe (the globe under a map layout), as its
     * radius: the point grabbed stays under the pointer. Null for the ordinary turn.
     */
    public grabSphere: { readonly radius: number } | null = null;

    /**
     * A sphere at the origin the far clip plane reaches past wherever the camera is (a flat map
     * under a map layout, which can be far larger than the graph), as its radius; null for none.
     */
    public farReach: { readonly radius: number } | null = null;

    /**
     * The plane z = 0 of a flat map under a map layout: the pivot stays on it, so a turn is about
     * a point of the map and the camera's distance from the pivot is its distance from the map,
     * however far framing or a zoom toward the pointer put the pivot off it. `floor` is the least
     * distance from the map. Null for none.
     */
    public surfacePlane: { readonly floor: number } | null = null;

    /**
     * Turn the view so the point of the {@link grabSphere} under one spot of the canvas moves to
     * another, as a hand turns a globe.
     * @param from - The pointer's last spot, CSS pixels from the canvas's top-left corner.
     * @param from.x - Its x.
     * @param from.y - Its y.
     * @param to - Its spot now.
     * @param to.x - Its x.
     * @param to.y - Its y.
     * @returns False when there is no sphere or a spot misses it, so the drag turns as usual.
     */
    public dragOnSphere(from: { x: number; y: number }, to: { x: number; y: number }): boolean {
        const sphere = this.grabSphere;
        const canvas = this.scene.getEngine().getRenderingCanvas();
        if (sphere === null || canvas === null || canvas.clientWidth === 0) {
            return false;
        }

        const ratio = this.scene.getEngine().getRenderWidth() / canvas.clientWidth;
        const hit = (spot: { x: number; y: number }): Vector3 | null => {
            const ray = this.scene.createPickingRay(spot.x * ratio, spot.y * ratio, Matrix.Identity(), this.camera);
            const at = raySphere(ray.origin, ray.direction, sphere.radius);
            return at === null ? null : new Vector3(at.x, at.y, at.z).normalize();
        };
        const a = hit(from);
        const b = hit(to);
        if (a === null || b === null) {
            return false;
        }

        // atan2, not acos of the dot product: near the surface the angle is millionths of a radian,
        // which acos rounds away. The camera turns the other way about the globe's center, so the
        // globe seems to turn a to b.
        const axis = Vector3.Cross(a, b);
        const angle = Math.atan2(axis.length(), Vector3.Dot(a, b));
        if (angle > 0) {
            this.#aboutGlobeCenter(() => {
                this.pivotController.rotateAroundAxis(axis, -angle);
            });
            this.updateCameraPosition();
        }

        this.onReaderMove?.();
        return true;
    }

    /**
     * The least distance from the pivot: `minZoomDistance`, and, with a {@link surfaceFloor}, the
     * distance that keeps the camera outside it, looking the way it looks now.
     * @returns The floor.
     */
    #floor(): number {
        const floor = this.surfaceFloor;
        if (floor === null) {
            return Math.min(this.config.minZoomDistance, this.surfacePlane?.floor ?? Infinity);
        }

        return Math.max(this.config.minZoomDistance, this.#outside(floor.radius));
    }

    /**
     * The least distance from the pivot, looking the way the camera looks now, that keeps the
     * camera outside a sphere at the origin; 0 when its line of sight misses the sphere.
     * @param radius - The sphere's radius.
     * @returns The distance.
     */
    #outside(radius: number): number {
        // The camera stands at pivot - forward * distance; solve |q - f d| >= R for d.
        const world = this.pivot.computeWorldMatrix(true);
        const forward = Vector3.TransformNormal(Vector3.Forward(), world).normalize();
        const q = this.pivot.position;
        const along = Vector3.Dot(q, forward);
        const disc = along * along - q.lengthSquared() + radius * radius;
        return disc < 0 ? 0 : Math.max(0, along + Math.sqrt(disc));
    }

    /**
     * Glide the pivot to a point, turning about that point meanwhile, so the camera ends up
     * looking at it and orbits, spins and zooms about it.
     * @param point - The point, in world space.
     * @param frames - How many nominal 60 Hz frames this pass stands for; see `glideTowards`.
     * @returns Whether the pivot moved.
     */
    public followPoint(point: Vector3, frames = 1): boolean {
        // The point's own place on a map's plane: what stands above the map, the pivot never reaches.
        const target = this.#onPlane(point);
        this.pivotController.center = target;
        const moved = glideTowards(this.pivot.position, target, frames);
        this.updateCameraPosition();
        return moved;
    }

    /**
     * Update camera position relative to the pivot.
     * Parents camera to pivot and positions at negative Z distance.
     */
    public updateCameraPosition(): void {
        this.#settleOnPlane();

        // Parent the camera to the pivot for proper transformation
        this.camera.parent = this.pivot;

        // Set local position relative to pivot, shifted sideways so the pivot lands at the
        // center of the part of the canvas the view insets leave free. The shift is a share of
        // the distance, so the pivot stays at that point on screen as the reader zooms.
        const { tanX, tanY } = this.#halfFovTangents();
        const free = this.#freeArea();
        this.camera.position.set(
            -free.x * tanX * this.cameraDistance,
            -free.y * tanY * this.cameraDistance,
            -this.cameraDistance,
        );

        // Reset camera rotation - when parented, the camera inherits the pivot's rotation
        this.camera.rotation.set(0, 0, 0);

        // Every writer of cameraDistance passes through here, so this is the one place the
        // far plane has to follow the graph. A layout that settles tens of thousands of units
        // across would otherwise be clipped away by Babylon's default 10000.
        // A map under the graph reaches past it: the far plane reaches the map's farthest point
        // from wherever the camera stands, or a tilted view cuts the map off along a line.
        const reach =
            this.farReach === null
                ? 0
                : this.camera.position.length() + this.pivot.position.length() + this.farReach.radius;
        this.camera.maxZ = Math.max(DEFAULT_FAR_PLANE, this.cameraDistance + this.#sceneRadius * 2, reach);
        this.camera.minZ = this.#nearPlane();

        // A turn made between frames (a held arrow, A or D turns the pivot in the update pass) must
        // reach the camera's view matrix before the next frame, or the render loop, which reads it
        // to tell whether anything moved, rests on the old picture: Babylon hands out the pivot's
        // matrix as computed for the current render id, and a loop at rest draws no new render. The
        // camera then moved only when a key's auto-repeat asked for a frame (issue #9620). Rebuilt
        // only when the pivot changed, so a still scene still reads as still.
        if (!this.pivot.isSynchronized()) {
            this.pivot.computeWorldMatrix(true);
        }
    }

    /**
     * The near clip plane: Babylon's 1 unit, or, over a globe, a quarter of the camera's height
     * above its surface when that is less, so zooming down to the surface never cuts it away, and a
     * sixteenth of that height when that is more. A globe seen from far away is hundreds of
     * thousands of units off, and with the near plane at 1 almost all of the depth range lies in
     * front of it: what is left cannot hold the map's stacking offsets, which are clamped at the
     * range's end, so the globe's far side ties with its near side and shows through in bands.
     * @returns The distance.
     */
    #nearPlane(): number {
        const sphere = this.grabSphere ?? this.surfaceFloor;
        if (sphere === null) {
            return this.surfacePlane === null
                ? DEFAULT_NEAR_PLANE
                : Scalar.Clamp(this.cameraDistance / 4, MIN_NEAR_PLANE, DEFAULT_NEAR_PLANE);
        }

        const height = this.#heightAbove(sphere.radius);
        return Math.max(Scalar.Clamp(height / 4, MIN_NEAR_PLANE, DEFAULT_NEAR_PLANE), height / 16);
    }

    /**
     * The way the camera looks, in world space.
     * @returns The unit vector.
     */
    #forward(): Vector3 {
        // Not forced: a forced rebuild stamps the pivot's matrix as new, the camera's view matrix
        // follows it, and a scene asked every frame never reads as still, so it never freezes.
        return Vector3.TransformNormal(Vector3.Forward(), this.pivot.computeWorldMatrix()).normalize();
    }

    /**
     * How far along the line of sight a point is from the {@link surfacePlane}. Edge on, the line
     * of sight meets the plane too far away to move to.
     * @param point - The point, in world space.
     * @returns The distance, signed; 0 with no plane, or edge on.
     */
    #alongToPlane(point: Vector3): number {
        if (this.surfacePlane === null) {
            return 0;
        }

        const facing = this.#forward().z;
        return Math.abs(facing) < MIN_PLANE_FACING ? 0 : -point.z / facing;
    }

    /**
     * Where the line of sight through a point meets the {@link surfacePlane}. Its z is exactly 0,
     * not the last bits of a tilted view's sum: a glide ends when the pivot equals its target.
     * @param point - The point, in world space.
     * @returns The place on the plane, or the point itself with no plane, or edge on.
     */
    #onPlane(point: Vector3): Vector3 {
        const along = this.#alongToPlane(point);
        if (along === 0) {
            return point;
        }

        const place = point.add(this.#forward().scale(along));
        place.z = 0;
        return place;
    }

    /**
     * Slide the pivot along the line of sight onto the {@link surfacePlane}, the camera staying
     * where it is.
     */
    #settleOnPlane(): void {
        const along = this.#alongToPlane(this.pivot.position);
        if (along === 0) {
            return;
        }

        this.pivot.position.copyFrom(this.#onPlane(this.pivot.position));
        this.pivot.computeWorldMatrix(true);
        this.cameraDistance = this.clampDistance(this.cameraDistance + along);
    }

    /**
     * Slide the pivot along the line from the camera through it to where it passes nearest a point,
     * the camera staying where it is, so the view does not move. Framed on a globe's data, the pivot
     * sat among the arcs above the surface and the camera stopped short of the surface, at
     * `minZoomDistance` from the pivot; slid to near the globe's center, the camera comes down to
     * the surface floor along its line of sight, as it does from a whole-sphere framing.
     * @param point - The point, in world space.
     */
    public slidePivotNear(point: Vector3): void {
        // The camera stands at pivot - shifted * distance, where shifted carries the lens shift, so
        // moving the pivot by shifted * a and the distance by a leaves the camera where it is.
        const { tanX, tanY } = this.#halfFovTangents();
        const free = this.#freeArea();
        const world = this.pivot.computeWorldMatrix(true);
        const shifted = Vector3.TransformNormal(new Vector3(free.x * tanX, free.y * tanY, 1), world);
        const a = Vector3.Dot(point.subtract(this.pivot.position), shifted) / shifted.lengthSquared();
        this.pivot.position.addInPlace(shifted.scale(a));
        this.pivot.computeWorldMatrix(true);
        this.cameraDistance = this.clampDistance(this.cameraDistance + a);
        this.updateCameraPosition();
    }

    /**
     * Take new view insets without moving what is drawn. The lens shift follows the insets, so
     * the pivot moves by the change in the shift and the camera stays where it is; the next fit
     * centers the graph on the new free area.
     * ponytail: until that fit the graph turns about a point off its center by up to half the
     * inset change; re-center the pivot on the next turn if that ever reads as wrong.
     * @param insets - CSS pixels per side.
     */
    public setViewInsets(insets: ViewInsets): void {
        const before = this.camera.position.clone();
        this.viewInsets = insets;
        this.updateCameraPosition();
        const moved = before.subtract(this.camera.position);
        this.pivot.position.addInPlace(Vector3.TransformNormal(moved, this.pivot.computeWorldMatrix(true)));
        this.pivot.computeWorldMatrix(true);
    }

    /**
     * Stand where another orbit camera stands.
     * @param from - The camera.
     */
    public takeView(from: OrbitCameraController): void {
        this.pivot.position.copyFrom(from.pivot.position);
        this.pivot.rotationQuaternion = from.pivot.rotationQuaternion?.clone() ?? null;
        this.cameraDistance = from.cameraDistance;
        this.pivot.computeWorldMatrix(true);
        this.updateCameraPosition();
    }

    /**
     * The way the view faces: the pivot's turn, which the camera inherits.
     * @returns A new quaternion.
     */
    public viewTurn(): Quaternion {
        return this.pivot.rotationQuaternion?.clone() ?? Quaternion.FromEulerVector(this.pivot.rotation);
    }

    /** The pivot's own turn while {@link holdTurn} faces it another way, and the turn it last wrote. */
    #held: { readonly own: Quaternion; readonly written: Quaternion } | null = null;

    /**
     * Face the view a given way about the pivot, or its own way again. A turn given to the pivot
     * by anything else since the last call (the reader, a placed camera state) ends the hold
     * where it stands.
     * @param turn - The way, or null for the pivot's own turn.
     * @returns False when the pivot was turned by something else since the last call.
     */
    public holdTurn(turn: Quaternion | null): boolean {
        const held = this.#held;
        const current = this.pivot.rotationQuaternion;
        if (held !== null && current?.equals(held.written) !== true) {
            this.#held = null;
            return false;
        }

        if (turn === null) {
            if (held === null) {
                return true;
            }

            this.pivot.rotationQuaternion = held.own;
            this.#held = null;
        } else {
            this.#held = { own: held?.own ?? this.viewTurn(), written: turn.clone() };
            this.pivot.rotationQuaternion = turn.clone();
        }

        this.pivot.computeWorldMatrix(true);
        this.updateCameraPosition();
        return true;
    }

    /**
     * Called when the canvas resizes: the shift that centers the free area depends on its aspect.
     */
    public onResize(): void {
        this.updateCameraPosition();
    }

    /**
     * The part of the canvas the view insets leave free.
     * @returns The free area in normalized device coordinates.
     */
    #freeArea(): FreeArea {
        const { clientWidth, clientHeight } = this.#canvas;
        return freeArea(framingInsets(this.viewInsets, this.fitInsets), clientWidth, clientHeight);
    }

    /**
     * The part of the canvas a fit fills: the free area less the fit padding.
     * @returns The area in normalized device coordinates.
     */
    #fitArea(): FreeArea {
        const { clientWidth, clientHeight } = this.#canvas;
        return paddedArea(this.#freeArea(), this.fitPadding, clientWidth, clientHeight);
    }

    /**
     * The tangents of half the horizontal and the vertical field of view.
     * @returns Both tangents.
     */
    #halfFovTangents(): { tanX: number; tanY: number } {
        const engine = this.scene.getEngine();
        const aspectRatio = engine.getRenderWidth() / engine.getRenderHeight() || 1;

        let verticalFov = 0.8; // default ~45.8 degrees
        if (this.camera.fovMode === Camera.FOVMODE_VERTICAL_FIXED) {
            verticalFov = this.camera.fov;
        } else if (this.camera.fovMode === Camera.FOVMODE_HORIZONTAL_FIXED && this.camera.fov) {
            // Convert horizontal to vertical
            verticalFov = 2 * Math.atan(Math.tan(this.camera.fov / 2) / aspectRatio);
        }

        const tanY = Math.tan(verticalFov / 2);
        return { tanX: tanY * aspectRatio, tanY };
    }

    /**
     * Frame a sphere so it fills the free area's shorter side: the camera stands where the sphere's
     * outline touches the view's edges, `radius / sin(half the field of view)` from its center.
     * A box around the sphere would leave it about a quarter smaller: the box's near corners stand
     * in front of the sphere and out to the side of it.
     * @param center - The sphere's center, in world space.
     * @param radius - Its radius.
     */
    public zoomToSphere(center: Vector3, radius: number): void {
        this.#sceneRadius = radius;
        this.pivot.position.copyFrom(center);
        this.pivot.computeWorldMatrix(true);
        this.scene.getEngine().resize();
        const { tanX, tanY } = this.#halfFovTangents();
        const free = this.#fitArea();
        const tan = Math.min(tanX * free.width, tanY * free.height);
        this.cameraDistance = this.clampDistance(sphereFitDistance(radius, tan));
        this.updateCameraPosition();
    }

    /**
     * Zoom the camera to fit a bounding box in view, the drawing centered on the screen.
     *
     * The camera stands as far out as the box's corners need, and sideways where what is drawn
     * (the spots) sits in the middle of the fit area: the pivot is moved off the box's center by
     * as much as the perspective needs. A drawing
     * whose near side lies to one side of the box is drawn larger on that side, so centering the
     * box's center drew it off-center by up to a twentieth of the canvas (issue #9506). The pivot
     * keeps the box center's depth, and the graph turns about it as before.
     *
     * With `fitBounds` "turning" the pivot stays on the box's center, which the view turns about.
     *
     * While the graph moves (`moving`), every frame is framed again, so the drawing is centered on
     * its box alone, work that does not grow with the node count: centering on every node cost a
     * running 10,000-node layout several milliseconds a frame (issue #10154). The fit taken once it
     * settles centers on the nodes, so the picture it ends on is the same.
     * @param min - The minimum corner of the bounding box
     * @param max - The maximum corner of the bounding box
     * @param spots - What the box holds; centered when they fill the box (a map around them does not).
     * @param moving - Whether the graph is moving and will be framed again on a later frame.
     * @param points - More of what the box holds, half 0 each, as flat x, y, z: the curves' points.
     */
    public zoomToBoundingBox(
        min: Vector3,
        max: Vector3,
        spots?: readonly FramingSpot[],
        moving = false,
        points?: ArrayLike<number>,
    ): void {
        const center = min.add(max).scale(0.5);
        const size = max.subtract(min);
        const turning = this.fitBounds === "turning" && spots !== undefined && spots.length > 0;

        this.#sceneRadius = size.length() / 2;

        this.pivot.position.copyFrom(center);
        const world = this.pivot.computeWorldMatrix(true);

        const engine = this.scene.getEngine();
        engine.resize(); // Ensure we have current dimensions
        const { tanX, tanY } = this.#halfFovTangents();
        const free = this.#fitArea();

        // Every point must be drawn inside the fit area: on each axis, between these tangents of
        // the line of sight from the camera.
        const across = { lo: tanX * (free.x - free.width), hi: tanX * (free.x + free.width) };
        const upward = { lo: tanY * (free.y - free.height), hi: tanY * (free.y + free.height) };
        const right = Vector3.TransformNormal(Vector3.Right(), world).normalize();
        const up = Vector3.TransformNormal(Vector3.Up(), world).normalize();
        const forward = Vector3.TransformNormal(Vector3.Forward(), world).normalize();
        // As far out as the box needs, as before; then what is drawn is centered.
        const box = [{ pos: Vector3.Zero(), half: size.scale(0.5) }];

        const required = turning
            ? turningFitDistance(center, spots, tanX * free.width, tanY * free.height, points)
            : Math.max(
                  axisFit(box, right, forward, across.lo, across.hi).distance,
                  axisFit(box, up, forward, upward.lo, upward.hi).distance,
              );

        // A small margin for visual comfort and edge arrows; the labels are in the box already.
        // The turning fit is already met only at the worst angle, so it gets no more room.
        const PADDING_PERCENT = turning || this.fitPadding !== undefined ? 0 : 5;

        // Only the floor applies: a fit that the configured ceiling cut short would put the
        // camera inside the graph. The ceiling stays a zoom-out limit, not a framing limit.
        // No nearer than the largest zoom: at distance d the canvas's CSS height spans 2 * tanY * d units at the pivot
        const farthest = this.fitMaxZoom === undefined ? 0 : this.#canvas.clientHeight / (2 * tanY * this.fitMaxZoom);
        this.cameraDistance = this.clampDistance(Math.max(required * (1 + PADDING_PERCENT / 100), farthest));

        if (!turning) {
            // The camera stands `offset` sideways of the center and the pivot is drawn at the fit
            // area's center, `free.x * tanX * distance` sideways of the camera (updateCameraPosition).
            const d = this.cameraDistance;
            const blocks = moving
                ? blocksIn(min, max, undefined)
                : blocksIn(min, max, spots, points, { axes: [right, up], forward, distance: d });
            const depths = blockDepths(blocks, forward, d);
            const x = centeredOffset(blocks, depths, right, forward, across.lo, across.hi, d) + free.x * tanX * d;
            const y = centeredOffset(blocks, depths, up, forward, upward.lo, upward.hi, d) + free.y * tanY * d;
            this.pivot.position.addInPlace(right.scale(x)).addInPlace(up.scale(y));
            this.pivot.computeWorldMatrix(true);
        }

        // Apply the new camera position immediately
        this.updateCameraPosition();
    }
}

/** A box about a point, relative to the fitted box's center: its middle and its half sides. */
interface Block {
    readonly pos: Vector3;
    readonly half: Vector3;
}

/** How many numbers {@link blocksIn} keeps for a block: its middle, then its half sides. */
const BLOCK = 6;

/**
 * What a fit centers: each spot cut to the box (a spot is as wide as its node's widest half on every
 * side, and stands out of a flat or tall node's box), when the spots fill the box; else the box,
 * as for a map framed around them. Six plain numbers a block in one array, never a vector: this
 * runs over every node on every frame a moving graph is framed (issues #9420, #10154).
 * @param min - The box's smallest corner.
 * @param max - Its largest corner.
 * Points (half 0) are weighed for the fill like any spot, but only those that can be on the outline the camera sees
 * along either screen axis become blocks ({@link pointsOnOutline}): a curve point inside the outline of the spots
 * cannot move a fit, and a flat circle of curved edges handed it about 1,370,000 (issue #11330).
 * @param spots - What the box holds, if known.
 * @param points - More of what it holds, half 0 each, as flat x, y, z.
 * @param view - The camera the blocks are seen from, which decides which points can be on the outline.
 * @returns The blocks, each one's middle relative to the box's center and then its half sides.
 */
function blocksIn(
    min: Vector3,
    max: Vector3,
    spots: readonly FramingSpot[] | undefined,
    points: ArrayLike<number> = [],
    view?: OutlineView,
): Float64Array {
    const center = min.add(max).scale(0.5);
    const size = max.subtract(min);
    const whole = Float64Array.of(0, 0, 0, size.x * 0.5, size.y * 0.5, size.z * 0.5);
    if (spots === undefined || spots.length === 0) {
        return whole;
    }

    const blocks = new Float64Array(spots.length * BLOCK);
    let [reachX, reachY, reachZ] = [Infinity, Infinity, Infinity];
    let [farX, farY, farZ] = [-Infinity, -Infinity, -Infinity];
    for (let b = 0; b < spots.length; b++) {
        const { pos, half } = spots[b];
        const lx = Math.max(pos.x - half, min.x);
        const ly = Math.max(pos.y - half, min.y);
        const lz = Math.max(pos.z - half, min.z);
        const hx = Math.min(pos.x + half, max.x);
        const hy = Math.min(pos.y + half, max.y);
        const hz = Math.min(pos.z + half, max.z);
        reachX = Math.min(reachX, lx);
        reachY = Math.min(reachY, ly);
        reachZ = Math.min(reachZ, lz);
        farX = Math.max(farX, hx);
        farY = Math.max(farY, hy);
        farZ = Math.max(farZ, hz);
        const o = b * BLOCK;
        blocks[o] = (lx + hx) / 2 - center.x;
        blocks[o + 1] = (ly + hy) / 2 - center.y;
        blocks[o + 2] = (lz + hz) / 2 - center.z;
        blocks[o + 3] = (hx - lx) / 2;
        blocks[o + 4] = (hy - ly) / 2;
        blocks[o + 5] = (hz - lz) / 2;
    }

    centeringWork.walked += spots.length;
    const [loX, loY, loZ, hiX, hiY, hiZ] = [min.x, min.y, min.z, max.x, max.y, max.z];
    for (let at = 0; at + 2 < points.length; at += 3) {
        reachX = Math.min(reachX, Math.max(points[at], loX));
        reachY = Math.min(reachY, Math.max(points[at + 1], loY));
        reachZ = Math.min(reachZ, Math.max(points[at + 2], loZ));
        farX = Math.max(farX, Math.min(points[at], hiX));
        farY = Math.max(farY, Math.min(points[at + 1], hiY));
        farZ = Math.max(farZ, Math.min(points[at + 2], hiZ));
    }

    const slack = 1e-6 * (size.length() + 1);
    const fills =
        new Vector3(reachX, reachY, reachZ).subtract(min).length() <= slack &&
        max.subtract(new Vector3(farX, farY, farZ)).length() <= slack;
    if (!fills) {
        return whole;
    }

    if (points.length < 3) {
        return blocks;
    }

    const kept = pointsOnOutline(blocks, points, min, max, view);
    const all = new Float64Array(blocks.length + kept.length * BLOCK);
    all.set(blocks);
    let o = blocks.length;
    for (const at of kept) {
        // as a spot of half 0 is cut to the box and centered above
        all[o] = (Math.max(points[at], loX) + Math.min(points[at], hiX)) / 2 - center.x;
        all[o + 1] = (Math.max(points[at + 1], loY) + Math.min(points[at + 1], hiY)) / 2 - center.y;
        all[o + 2] = (Math.max(points[at + 2], loZ) + Math.min(points[at + 2], hiZ)) / 2 - center.z;
        o += BLOCK;
    }

    return all;
}

/** One point in this many joins the spots in finding the polygon {@link pointsOnOutline} drops the points inside. */
const SEED_STRIDE = 32;

/** The camera a fit centers for: its two screen axes and line of sight, unit vectors, and how far back it stands. */
interface OutlineView {
    readonly axes: readonly [Vector3, Vector3];
    readonly forward: Vector3;
    readonly distance: number;
}

/**
 * Whether {@link pointsOnOutline} drops the points inside the outline of the spots; false keeps them all, as before,
 * which the tests compare the fit against (issue #11330).
 */
export const outlinePointPruning = { enabled: true };

/**
 * The points (half 0, as flat x, y, z) that can be on the outline the camera sees along either screen axis: every
 * one not wholly inside the polygon of the spots' outermost corners in eight directions, seen along that axis and in
 * depth, as {@link blocksOnOutline} drops blocks. That polygon's corners are corners of the spots, so a point inside
 * it on both axes lies inside the outline of everything framed and moves no fit; the fit is the same to the last bit.
 * One walk over the points, with no vector made for any: a flat circle of curved edges seen face on has almost
 * every curve point inside the outline of its nodes, though almost none inside their hull in space (issue #11330).
 * @param spots - The spots' blocks, from {@link blocksIn}.
 * @param points - The points.
 * @param min - The box's smallest corner.
 * @param max - Its largest corner.
 * @param view - The camera, or none to keep every point.
 * @returns The offsets in `points` of the points kept, in order.
 */
function pointsOnOutline(
    spots: Float64Array,
    points: ArrayLike<number>,
    min: Vector3,
    max: Vector3,
    view: OutlineView | undefined,
): number[] {
    const every = (): number[] => Array.from({ length: Math.floor(points.length / 3) }, (_, i) => 3 * i);
    if (view === undefined || !outlinePointPruning.enabled || spots.length / BLOCK <= FEWEST_PRUNED) {
        return every();
    }

    const { axes, forward, distance } = view;
    const count = Math.floor(points.length / 3);
    const center = min.add(max).scale(0.5);
    const [loX, loY, loZ, hiX, hiY, hiZ] = [min.x, min.y, min.z, max.x, max.y, max.z];
    const [cx, cy, cz] = [center.x, center.y, center.z];

    // The polygon is found from the spots and every few points: curves bowed out of the nodes' plane reach outside
    // the polygon of the nodes alone. Found from real corners, it lies inside the outline of everything framed.
    // Each point's middle is worked out where it is read, as blocksIn writes it, with no array of them all: that
    // array was 31 MB on a 10,000-node graph of curves (issue #11330).
    const seeds = new Float64Array(spots.length + Math.ceil(count / SEED_STRIDE) * BLOCK);
    seeds.set(spots);
    for (let at = 0, o = spots.length; at < 3 * count; at += 3 * SEED_STRIDE, o += BLOCK) {
        seeds[o] = (Math.max(points[at], loX) + Math.min(points[at], hiX)) / 2 - cx;
        seeds[o + 1] = (Math.max(points[at + 1], loY) + Math.min(points[at + 1], hiY)) / 2 - cy;
        seeds[o + 2] = (Math.max(points[at + 2], loZ) + Math.min(points[at + 2], hiZ)) / 2 - cz;
    }

    const depths = blockDepths(seeds, forward, distance);
    const across = seedPolygon(seeds, axes[0], forward, distance, depths);
    const upward = seedPolygon(seeds, axes[1], forward, distance, depths);
    if (across === null || upward === null) {
        return every();
    }

    const [fx, fy, fz] = [forward.x, forward.y, forward.z];
    const [rx, ry, rz] = [axes[0].x, axes[0].y, axes[0].z];
    const [ux, uy, uz] = [axes[1].x, axes[1].y, axes[1].z];
    const acrossBands = insideBands(across);
    const upwardBands = insideBands(upward);
    const kept: number[] = [];
    for (let at = 0; at < 3 * count; at += 3) {
        const bx = (Math.max(points[at], loX) + Math.min(points[at], hiX)) / 2 - cx;
        const by = (Math.max(points[at + 1], loY) + Math.min(points[at + 1], hiY)) / 2 - cy;
        const bz = (Math.max(points[at + 2], loZ) + Math.min(points[at + 2], hiZ)) / 2 - cz;
        const md = bx * fx + by * fy + bz * fz + distance;
        const ax = bx * rx + by * ry + bz * rz;
        const ux2 = bx * ux + by * uy + bz * uz;
        const fast = inBand(acrossBands, ax, md) && inBand(upwardBands, ux2, md);
        if (!fast) {
            centeringWork.searched++;
            if (!strictlyInside(across, ax, md) || !strictlyInside(upward, ux2, md)) {
                kept.push(at);
            }
        }
    }

    centeringWork.walked += points.length / 3;
    return kept;
}

/**
 * The polygon {@link pointsOnOutline} drops points inside, on one screen axis: the outermost corners of the seeds in
 * the fine round's directions, found among the seeds outside the coarse round's polygon (the outermost seed in any
 * direction is one of them), as {@link blocksOnOutline} finds it.
 * @param seeds - The spots' blocks and some of the points'.
 * @param axis - The screen axis in world space, a unit vector.
 * @param forward - The line of sight, a unit vector.
 * @param distance - How far behind the center the camera stands.
 * @param depths - The seeds' depths for that camera.
 * @returns The polygon's edges, or null when the seeds span nothing on this axis.
 */
function seedPolygon(
    seeds: Float64Array,
    axis: Vector3,
    forward: Vector3,
    distance: number,
    depths: Depths,
): Float64Array | null {
    const seen = seenAlong(seeds, axis, depths);
    if (seen === null) {
        return null;
    }

    const coarse = outermostCorners(seeds, null, axis, forward, distance, seen, PRUNE_ROUNDS[0]);
    const outside = coarse.length < 3 ? [] : outsidePolygon(null, coarse, seen);
    const fine = outermostCorners(seeds, outside, axis, forward, distance, seen, PRUNE_ROUNDS[1]);
    const ring = outside.length > 0 && fine.length >= 3 ? fine : coarse;
    return ring.length < 3 ? null : polygonEdges(ring, seen);
}

/** How many slices of its width {@link insideBands} cuts a polygon into. */
const BANDS = 256;

/**
 * A convex polygon ({@link polygonEdges}) cut into slices across the axis, each with the range of depths that lies
 * inside every edge by more than its rounding from one side of the slice to the other: a point in a slice's range is
 * {@link strictlyInside} for a comparison or two, with no search. Points near the outline are not in any range and
 * get the full test. A 10,000-node graph of curves tested its 1,300,000 points with the search, about 80 ms of a
 * layout switch (issue #11330).
 */
interface Bands {
    readonly x0: number;
    readonly scale: number;
    readonly lo: Float64Array;
    readonly hi: Float64Array;
}

/**
 * The slices of a polygon ({@link Bands}).
 * @param edges - The polygon's edges, from {@link polygonEdges}.
 * @returns The slices.
 */
function insideBands(edges: Float64Array): Bands {
    let [x0, x1, d0, d1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let e = 0; e < edges.length; e += 7) {
        x0 = Math.min(x0, edges[e]);
        x1 = Math.max(x1, edges[e]);
        d0 = Math.min(d0, edges[e + 1]);
        d1 = Math.max(d1, edges[e + 1]);
    }

    const lo = new Float64Array(BANDS).fill(Infinity);
    const hi = new Float64Array(BANDS).fill(-Infinity);
    const width = (x1 - x0) / BANDS;
    const span = x1 - x0 + d1 - d0;
    for (let b = 0; b < BANDS && width > 0; b++) {
        const [low, high] = bandRange(edges, x0 + b * width, x0 + (b + 1) * width, span);
        if (low < high) {
            lo[b] = low;
            hi[b] = high;
        }
    }

    return { x0, scale: width > 0 ? 1 / width : 0, lo, hi };
}

/**
 * The depths inside every edge of a polygon by more than its rounding, all the way across a slice from `xa` to `xb`:
 * each edge bounds the depth on one side by a line in the place along the axis, worst at one of the two sides.
 * @param edges - The polygon's edges, from {@link polygonEdges}.
 * @param xa - The slice's near side along the axis.
 * @param xb - Its far side.
 * @param span - How far the polygon spans along the axis and in depth, which the slack is scaled by.
 * @returns The lowest and highest depth; empty when the first is not below the second.
 */
function bandRange(edges: Float64Array, xa: number, xb: number, span: number): [number, number] {
    let [low, high] = [-Infinity, Infinity];
    for (let e = 0; e < edges.length && low < high; e += 7) {
        // inside: ex * (d - od) - ed * (x - ox) > allowed
        const [ox, od, ex, ed, , , allowed] = edges.subarray(e, e + 7);
        // far more than the rounding of one product of the test, so a point in range passes it however it rounds
        const slack = 1e-12 * span * (Math.abs(ex) + Math.abs(ed));
        if (ex === 0) {
            const outside = -ed * (xa - ox) <= allowed + slack || -ed * (xb - ox) <= allowed + slack;
            high = outside ? -Infinity : high;
            continue;
        }

        const margin = slack / Math.abs(ex);
        const at = (x: number): number => od + (allowed + slack + ed * (x - ox)) / ex;
        if (ex > 0) {
            low = Math.max(low, at(xa) + margin, at(xb) + margin);
        } else {
            high = Math.min(high, at(xa) - margin, at(xb) - margin);
        }
    }

    return [low, high];
}

/**
 * Whether a point lies in its slice's range of {@link Bands}, so strictly inside the polygon.
 * @param bands - The slices.
 * @param x - The point's place along the axis.
 * @param d - Its depth.
 * @returns True when it does; false says nothing.
 */
function inBand(bands: Bands, x: number, d: number): boolean {
    const b = Math.floor((x - bands.x0) * bands.scale);
    return b >= 0 && b < BANDS && d > bands.lo[b] && d < bands.hi[b];
}

/**
 * Whether a point lies inside a convex polygon (from {@link polygonEdges}, counterclockwise) by more than the rounding
 * allowed: then it is no corner of the outline and touches no edge of it. The fan of triangles from the first corner
 * is searched by halving for the one the point lies in, so only that triangle's outer edge, and the two edges at the
 * first corner, are tested against the rounding: a few products a point however many corners, where
 * {@link mayBeOnOutline} tests every edge. A fit tests every curve point with it (issue #11330).
 * @param edges - The polygon's edges, seven numbers each: start, run, their sizes, the rounding allowed.
 * @param x - The point's place along the axis.
 * @param d - Its depth.
 * @returns True when strictly inside.
 */
function strictlyInside(edges: Float64Array, x: number, d: number): boolean {
    const last = edges.length / 7 - 1;
    if (last < 2 || !insideEdge(edges, 0, x, d) || !insideEdge(edges, 7 * last, x, d)) {
        return false;
    }

    // the last corner k (1 to last - 1) the point is left of, seen from corner 0
    const [ox, od] = [edges[0], edges[1]];
    let lo = 1;
    let hi = last;
    while (hi - lo > 1) {
        const k = (lo + hi) >> 1;
        if ((edges[7 * k] - ox) * (d - od) - (edges[7 * k + 1] - od) * (x - ox) >= 0) {
            lo = k;
        } else {
            hi = k;
        }
    }

    return insideEdge(edges, 7 * lo, x, d);
}

/**
 * Whether a point is inside one edge of a polygon from {@link polygonEdges}: the edge's run turned left onto it, by more
 * than the edge's rounding.
 * @param edges - The edges.
 * @param e - Where the edge starts in them.
 * @param x - The point's place along the axis.
 * @param d - Its depth.
 * @returns True when inside.
 */
function insideEdge(edges: Float64Array, e: number, x: number, d: number): boolean {
    return edges[e + 2] * (d - edges[e + 1]) - edges[e + 3] * (x - edges[e]) > edges[e + 6];
}

/**
 * The nearest a perspective camera looking along `forward` can stand, on one screen axis, with
 * every spot drawn between two tangents of the line of sight, and how far sideways along `axis` it
 * then stands. A point `x` along the axis and `z` ahead of the center, seen from a camera `offset`
 * along the axis and `distance` behind the center, is drawn at the tangent
 * `(x - offset) / (z + distance)`; keeping that within `[lo, hi]` for every corner of every block is
 * two linear bounds on the camera, met together first at the distance returned. There both the
 * rightmost and the leftmost point touch the edges, so the drawing is centered.
 * @param points - The blocks, relative to the center.
 * @param axis - The screen axis in world space (right or up), a unit vector.
 * @param forward - The line of sight, a unit vector.
 * @param lo - The tangent of the area's near edge (left or bottom).
 * @param hi - The tangent of its far edge.
 * @returns The distance, and the bounds that give the offset at any distance.
 */
function axisFit(
    points: readonly Block[],
    axis: Vector3,
    forward: Vector3,
    lo: number,
    hi: number,
): { distance: number; offset: (distance: number) => number } {
    const toHi = axis.subtract(forward.scale(hi));
    const toLo = axis.subtract(forward.scale(lo));
    // How far a block reaches along a direction past its middle.
    const reach = (half: Vector3, v: Vector3): number =>
        Math.abs(half.x * v.x) + Math.abs(half.y * v.y) + Math.abs(half.z * v.z);
    let p = -Infinity;
    let q = Infinity;
    for (const { pos, half } of points) {
        p = Math.max(p, Vector3.Dot(pos, toHi) + reach(half, toHi));
        q = Math.min(q, Vector3.Dot(pos, toLo) - reach(half, toLo));
    }

    return { distance: (p - q) / (hi - lo), offset: (distance) => p - hi * distance };
}

/** How few blocks {@link seenCorners} writes the corners of without pruning any. */
const FEWEST_PRUNED = 16;

/**
 * Each direction's weights along the axis and in depth, before the drawing's spans scale them: evenly round.
 * @param count - How many directions.
 * @returns The weights.
 */
function pruneDirections(count: number): { cos: Float64Array; sin: Float64Array } {
    return {
        cos: Float64Array.from({ length: count }, (_, k) => Math.cos((2 * Math.PI * k) / count)),
        sin: Float64Array.from({ length: count }, (_, k) => Math.sin((2 * Math.PI * k) / count)),
    };
}

/**
 * How many directions {@link seenCorners} finds the outermost block in, round by round, to drop the blocks inside
 * them: a coarse polygon drops most blocks for little work on each, and a fine one, found from the blocks left alone
 * (the outermost block in any direction is never one inside the coarse polygon), drops all but a few in a hundred.
 * One round of 16 tested every block against 16 edges on both axes, every frame of a running layout, and left a
 * fifth of a round drawing for the outline to sort (issue #10154).
 */
const PRUNE_ROUNDS = [8, 64].map((count) => pruneDirections(count));

/**
 * Each block's middle in depth from a camera `distance` behind the center, how far its corners reach past it in
 * depth, and the nearest and furthest any corner is. The same for both screen axes, so a fit works it out once.
 */
interface Depths {
    md: Float64Array;
    rd: Float64Array;
    lo: number;
    hi: number;
}

/**
 * The blocks' depths ({@link Depths}).
 * @param blocks - The blocks, from {@link blocksIn}.
 * @param forward - The line of sight, a unit vector.
 * @param distance - How far behind the center the camera stands.
 * @returns The depths.
 */
function blockDepths(blocks: Float64Array, forward: Vector3, distance: number): Depths {
    const count = blocks.length / BLOCK;
    const md = new Float64Array(count);
    const rd = new Float64Array(count);
    const [fx, fy, fz] = [forward.x, forward.y, forward.z];
    let [lo, hi] = [Infinity, -Infinity];
    for (let b = 0; b < count; b++) {
        const o = b * BLOCK;
        md[b] = blocks[o] * fx + blocks[o + 1] * fy + blocks[o + 2] * fz + distance;
        rd[b] = Math.abs(blocks[o + 3] * fx) + Math.abs(blocks[o + 4] * fy) + Math.abs(blocks[o + 5] * fz);
        lo = Math.min(lo, md[b] - rd[b]);
        hi = Math.max(hi, md[b] + rd[b]);
    }

    centeringWork.walked += count;
    return { md, rd, lo, hi };
}

/**
 * The corners of every block that can be on the outline of them all ({@link outline}), as each one's place along a
 * screen axis and its depth from a camera `distance` behind the center: a tangent (x - offset) / depth is widest over
 * a block at one of its corners.
 *
 * A block lying wholly inside the polygon of the outermost corners in some directions ({@link PRUNE_ROUNDS}) has no corner
 * on the outline, so its corners are never written: on a moving 20,000-node graph every frame wrote all 160,000 on each
 * axis, and the outline sorted the tens of thousands left outside its four extremes (issue #9420). Each block is
 * tested once, by the box its corners span along the axis and in depth. The corners kept are worked out as before, so
 * the outline, and the fit, are the same to the last bit.
 * @param blocks - The blocks, from {@link blocksIn}.
 * @param axis - The screen axis in world space, a unit vector.
 * @param forward - The line of sight, a unit vector.
 * @param distance - How far behind the center the camera stands.
 * @param depths - The blocks' depths for that camera.
 * @returns The corners kept, eight a block: each one's place along the axis and its depth.
 */
function seenCorners(
    blocks: Float64Array,
    axis: Vector3,
    forward: Vector3,
    distance: number,
    depths: Depths,
): { xs: Float64Array; depths: Float64Array } {
    const keep = blocksOnOutline(blocks, axis, forward, distance, depths);
    const xs = new Float64Array(keep.length * 8);
    const ds = new Float64Array(keep.length * 8);
    let i = 0;
    for (const b of keep) {
        const o = b * BLOCK;
        for (let sx = -1; sx <= 1; sx += 2) {
            for (let sy = -1; sy <= 1; sy += 2) {
                for (let sz = -1; sz <= 1; sz += 2) {
                    const cx = blocks[o] + sx * blocks[o + 3];
                    const cy = blocks[o + 1] + sy * blocks[o + 4];
                    const cz = blocks[o + 2] + sz * blocks[o + 5];
                    xs[i] = cx * axis.x + cy * axis.y + cz * axis.z;
                    ds[i] = Math.max(cx * forward.x + cy * forward.y + cz * forward.z + distance, Number.EPSILON);
                    i++;
                }
            }
        }
    }

    centeringWork.outlined += i;
    return { xs, depths: ds };
}

/**
 * The blocks {@link seenCorners} writes: every one not wholly inside the polygon of the outermost corners, as seen
 * along the axis and in depth, in each round's directions ({@link PRUNE_ROUNDS}). Every block when there are too few to prune,
 * when one reaches behind the camera (its depth is clamped there), or when the blocks span nothing. Three walks over
 * every block (their places along the axis, the outermost in the coarse round's directions, the test against its
 * polygon), then two over the few the coarse round leaves.
 * @param blocks - The blocks, from {@link blocksIn}.
 * @param axis - The screen axis in world space, a unit vector.
 * @param forward - The line of sight, a unit vector.
 * @param distance - How far behind the center the camera stands.
 * @param depths - The blocks' depths for that camera.
 * @returns The blocks' indices, in order.
 */
function blocksOnOutline(
    blocks: Float64Array,
    axis: Vector3,
    forward: Vector3,
    distance: number,
    depths: Depths,
): number[] {
    const count = blocks.length / BLOCK;
    const all = (): number[] => Array.from({ length: count }, (_, b) => b);
    if (count <= FEWEST_PRUNED) {
        return all();
    }

    const seen = seenAlong(blocks, axis, depths);
    if (seen === null) {
        return all();
    }

    // each round keeps the blocks not wholly inside the polygon found from those the round before kept
    let keep: number[] | null = null;
    for (const directions of PRUNE_ROUNDS) {
        const ring = outermostCorners(blocks, keep, axis, forward, distance, seen, directions);
        if (ring.length < 3) {
            return keep ?? all();
        }

        keep = outsidePolygon(keep, ring, seen);
    }

    return keep ?? all();
}

/** Each block's middle and reach along a screen axis and in depth, and the spans of them all. */
interface Seen {
    mx: Float64Array;
    md: Float64Array;
    rx: Float64Array;
    rd: Float64Array;
    xSpan: number;
    dSpan: number;
}

/**
 * Each block's middle along the axis and how far its corners reach past it, with their depths: what
 * {@link blocksOnOutline} prunes by.
 * @param blocks - The blocks, from {@link blocksIn}.
 * @param axis - The screen axis in world space, a unit vector.
 * @param depths - The blocks' depths for the camera.
 * @returns The blocks as seen, or null when they span nothing or a corner reaches behind the camera.
 */
function seenAlong(blocks: Float64Array, axis: Vector3, depths: Depths): Seen | null {
    const count = blocks.length / BLOCK;
    const { md, rd } = depths;
    const mx = new Float64Array(count);
    const rx = new Float64Array(count);
    const [ax, ay, az] = [axis.x, axis.y, axis.z];
    let [xLo, xHi] = [Infinity, -Infinity];
    for (let b = 0; b < count; b++) {
        const o = b * BLOCK;
        mx[b] = blocks[o] * ax + blocks[o + 1] * ay + blocks[o + 2] * az;
        rx[b] = Math.abs(blocks[o + 3] * ax) + Math.abs(blocks[o + 4] * ay) + Math.abs(blocks[o + 5] * az);
        xLo = Math.min(xLo, mx[b] - rx[b]);
        xHi = Math.max(xHi, mx[b] + rx[b]);
    }

    centeringWork.walked += count;
    const xSpan = xHi - xLo;
    const dSpan = depths.hi - depths.lo;
    // a corner behind the camera is clamped to just in front of it, which no box below accounts for
    if (!(xSpan > 0 && dSpan > 0 && depths.lo > 2 * Number.EPSILON)) {
        return null;
    }

    return { mx, md, rx, rd, xSpan, dSpan };
}

/**
 * A convex polygon's edges (counterclockwise), seven numbers each, for {@link mayBeOnOutline}: each one's start, its
 * run, their sizes and the rounding allowed. A corner in line with its neighbors splits one edge in two, and a block
 * along that edge would touch both halves, which meet: the polygon is taken without it.
 * @param polygon - The polygon's corners.
 * @param seen - The blocks as seen, for the spans that scale the rounding.
 * @returns The edges.
 */
function polygonEdges(polygon: readonly [number, number][], seen: Seen): Float64Array {
    const { xSpan, dSpan } = seen;
    const straight = (p: readonly number[], o: readonly number[], q: readonly number[]): boolean =>
        (o[0] - p[0]) * (q[1] - p[1]) - (o[1] - p[1]) * (q[0] - p[0]) === 0;
    const bent = polygon.filter((o, e) => !straight(polygon.at(e - 1) ?? o, o, polygon[(e + 1) % polygon.length]));
    const ring = bent.length >= 3 ? bent : polygon;
    const edges = new Float64Array(ring.length * 7);
    for (let e = 0; e < ring.length; e++) {
        const [ox, od] = ring[e];
        const [tx, td] = ring[(e + 1) % ring.length];
        const ex = tx - ox;
        const ed = td - od;
        const allowed = 1e-9 * (Math.abs(ex) + Math.abs(ed)) * (xSpan + dSpan);
        edges.set([ox, od, ex, ed, Math.abs(ex), Math.abs(ed), allowed], e * 7);
    }

    return edges;
}

/**
 * The blocks not wholly inside a convex polygon (counterclockwise) by more than a rounding, seen along the axis and
 * in depth, except those whose corners can only lie along an edge ({@link mayBeOnOutline}).
 * @param among - The blocks' indices to test, in order, or null for all of them.
 * @param polygon - The polygon's corners.
 * @param seen - Each block's middle and reach along the axis and in depth, and the spans of them all.
 * @param seen.mx - Each block's middle along the axis.
 * @param seen.md - Its middle in depth.
 * @param seen.rx - How far its corners reach past the middle along the axis.
 * @param seen.rd - How far they reach in depth.
 * @param seen.xSpan - How far all the corners span along the axis.
 * @param seen.dSpan - How far they span in depth.
 * @returns The indices kept, in order.
 */
function outsidePolygon(
    among: readonly number[] | null,
    polygon: readonly [number, number][],
    seen: { mx: Float64Array; md: Float64Array; rx: Float64Array; rd: Float64Array; xSpan: number; dSpan: number },
): number[] {
    const { mx, md, rx, rd } = seen;
    const edges = polygonEdges(polygon, seen);

    const keep: number[] = [];
    const count = among === null ? mx.length : among.length;
    for (let i = 0; i < count; i++) {
        const b = among === null ? i : among[i];
        if (mayBeOnOutline(edges, mx[b], md[b], rx[b], rd[b])) {
            keep.push(b);
        }
    }

    centeringWork.walked += count;
    return keep;
}

/**
 * Whether a block can have a corner on the outline: it reaches outside an edge of the polygon, or it touches two
 * edges that meet (inside them by no more than the rounding), where one of its corners can be the polygon's own.
 * A block touching a single edge, or two that do not meet, has its corners along those edges between their ends,
 * where the widest tangent never is. A flat layout seen face on (a grid, a circle) puts every node on the polygon's
 * near and far edges, and keeping them all wrote, sorted and weighed every corner of every node: 300 ms a fit at
 * 100,000 nodes (issue #10638).
 * @param edges - The polygon's edges, seven numbers each, from {@link outsidePolygon}.
 * @param mx - The block's middle along the axis.
 * @param md - Its middle in depth.
 * @param rx - How far its corners reach past the middle along the axis.
 * @param rd - How far they reach in depth.
 * @returns True to keep the block.
 */
function mayBeOnOutline(edges: Float64Array, mx: number, md: number, rx: number, rd: number): boolean {
    const last = edges.length / 7 - 1;
    let first = -1;
    let previous = -1;
    for (let k = 0; k <= last; k++) {
        const e = k * 7;
        const least =
            edges[e + 2] * (md - edges[e + 1]) - edges[e + 3] * (mx - edges[e]) - edges[e + 4] * rd - edges[e + 5] * rx;
        if (least > edges[e + 6]) {
            continue;
        }

        if (least <= -edges[e + 6] || (previous !== -1 && (previous === k - 1 || (k === last && first === 0)))) {
            return true;
        }

        first = first === -1 ? k : first;
        previous = k;
    }

    return false;
}

/**
 * The outermost corner of the blocks in each of a number of directions, going round
 * counterclockwise, as its place along the axis and its depth, repeats dropped: a convex polygon whose corners are
 * corners of blocks, so nothing inside it is on the outline.
 * @param blocks - The blocks, from {@link blocksIn}.
 * @param among - The blocks' indices to look among, or null for all of them.
 * @param axis - The screen axis in world space, a unit vector.
 * @param forward - The line of sight, a unit vector.
 * @param distance - How far behind the center the camera stands.
 * @param seen - Each block's middle and reach along the axis and in depth, and the spans of them all.
 * @param seen.mx - Each block's middle along the axis.
 * @param seen.md - Its middle in depth.
 * @param seen.rx - How far its corners reach past the middle along the axis.
 * @param seen.rd - How far they reach in depth.
 * @param seen.xSpan - How far all the corners span along the axis.
 * @param seen.dSpan - How far they span in depth.
 * @param directions - The directions' weights, from {@link pruneDirections}.
 * @param directions.cos - Each one's weight along the axis.
 * @param directions.sin - Its weight in depth.
 * @returns The polygon's corners.
 */
function outermostCorners(
    blocks: Float64Array,
    among: readonly number[] | null,
    axis: Vector3,
    forward: Vector3,
    distance: number,
    seen: { mx: Float64Array; md: Float64Array; rx: Float64Array; rd: Float64Array; xSpan: number; dSpan: number },
    directions: { cos: Float64Array; sin: Float64Array },
): [number, number][] {
    // scaled by the spans, so the directions spread evenly round a drawing much wider than it is deep
    const a = directions.cos.map((w) => w / seen.xSpan);
    const c = directions.sin.map((w) => w / seen.dSpan);
    const best = outermostBlocks(seen, among, a, c);
    const ring: [number, number][] = [];
    const same = (p: readonly [number, number], q: readonly [number, number] | undefined): boolean =>
        p[0] === q?.[0] && p[1] === q[1];
    for (let k = 0; k < a.length; k++) {
        const corner = furthestCorner(blocks, best[k], axis, forward, distance, a[k], c[k]);
        if (!same(corner, ring.at(-1))) {
            ring.push(corner);
        }
    }

    if (ring.length > 1 && same(ring[0], ring.at(-1))) {
        ring.pop();
    }

    return ring;
}

/**
 * The block reaching furthest along `a[k] * x + c[k] * depth`, by the box its corners span, for every direction `k`
 * in one walk over the blocks; the first such block when several reach as far.
 * @param seen - Each block's middle and reach along the axis and in depth.
 * @param seen.mx - Each block's middle along the axis.
 * @param seen.md - Its middle in depth.
 * @param seen.rx - How far its corners reach past the middle along the axis.
 * @param seen.rd - How far they reach in depth.
 * @param among - The blocks' indices to look among, in order, or null for all of them.
 * @param a - Each direction's weight along the axis.
 * @param c - Its weight in depth.
 * @returns Each direction's block index.
 */
function outermostBlocks(
    seen: { mx: Float64Array; md: Float64Array; rx: Float64Array; rd: Float64Array },
    among: readonly number[] | null,
    a: Float64Array,
    c: Float64Array,
): Int32Array {
    const { mx, md, rx, rd } = seen;
    const absA = a.map((w) => Math.abs(w));
    const absC = c.map((w) => Math.abs(w));
    const best = new Int32Array(a.length);
    const reach = new Float64Array(a.length).fill(-Infinity);
    const count = among === null ? mx.length : among.length;
    for (let i = 0; i < count; i++) {
        const b = among === null ? i : among[i];
        for (let k = 0; k < a.length; k++) {
            const r = a[k] * mx[b] + c[k] * md[b] + absA[k] * rx[b] + absC[k] * rd[b];
            if (r > reach[k]) {
                reach[k] = r;
                best[k] = b;
            }
        }
    }

    centeringWork.walked += count;
    return best;
}

/**
 * A block's corner furthest along `a * x + c * depth`, worked out as {@link seenCorners} works it.
 * @param blocks - The blocks, from {@link blocksIn}.
 * @param b - The block's index.
 * @param axis - The screen axis in world space, a unit vector.
 * @param forward - The line of sight, a unit vector.
 * @param distance - How far behind the center the camera stands.
 * @param a - The direction's weight along the axis.
 * @param c - Its weight in depth.
 * @returns The corner's place along the axis and its depth.
 */
function furthestCorner(
    blocks: Float64Array,
    b: number,
    axis: Vector3,
    forward: Vector3,
    distance: number,
    a: number,
    c: number,
): [number, number] {
    const o = b * BLOCK;
    let corner: [number, number] = [0, 0];
    let far = -Infinity;
    for (let s = 0; s < 8; s++) {
        const cx = blocks[o] + ((s & 1) === 0 ? -blocks[o + 3] : blocks[o + 3]);
        const cy = blocks[o + 1] + ((s & 2) === 0 ? -blocks[o + 4] : blocks[o + 4]);
        const cz = blocks[o + 2] + ((s & 4) === 0 ? -blocks[o + 5] : blocks[o + 5]);
        const x = cx * axis.x + cy * axis.y + cz * axis.z;
        const d = cx * forward.x + cy * forward.y + cz * forward.z + distance;
        if (a * x + c * d > far) {
            far = a * x + c * d;
            corner = [x, d];
        }
    }

    return corner;
}

/**
 * How many corners a fit's centering has weighed over all its halvings, how many it handed to the outline, and how
 * many blocks (nodes, on a graph) it walked over in all, once a walk, and how many curve points were near enough the
 * outline to need the full polygon search ({@link insideBands}), so a test can count the work.
 */
export const centeringWork = { corners: 0, outlined: 0, walked: 0, searched: 0 };

/**
 * How far sideways along `axis` a camera `distance` behind the center stands to draw the spots
 * with equal room on both sides of the area's middle: the offset at which the spots' widest
 * tangents past that middle, one each way, are equal. Found by halving the offset itself, between
 * the spots' own extremes, down to adjacent numbers, so the answer depends on the spots, the
 * distance and the area's middle alone and not on how wide the area is. Halving the margin of the
 * area instead stopped at a step of the area's width: a canvas made shorter, which widens the
 * area across, moved the camera by about 5e-14 when nothing in the scene had moved.
 * @param blocks - The blocks, from {@link blocksIn}.
 * @param depths - Their depths for a camera `distance` behind the center.
 * @param axis - The screen axis in world space, a unit vector.
 * @param forward - The line of sight, a unit vector.
 * @param lo - The tangent of the area's near edge.
 * @param hi - The tangent of its far edge.
 * @param distance - How far behind the center the camera stands, at least the fit's own distance.
 * @returns The offset.
 */
function centeredOffset(
    blocks: Float64Array,
    depths: Depths,
    axis: Vector3,
    forward: Vector3,
    lo: number,
    hi: number,
    distance: number,
): number {
    const corners = outline(seenCorners(blocks, axis, forward, distance, depths));
    const middle = (lo + hi) / 2;
    let low = Infinity;
    let high = -Infinity;
    let deepest = 0;
    for (const { x, depth } of corners) {
        low = Math.min(low, x);
        high = Math.max(high, x);
        deepest = Math.max(deepest, depth);
    }
    if (!Number.isFinite(low)) {
        return 0;
    }

    // An area whose middle is off the line of sight puts the offset up to that far outside them.
    low -= Math.abs(middle) * deepest;
    high += Math.abs(middle) * deepest;
    // a pass over the outline's corners per halving, about 60 for doubles
    for (let step = 0; step < 200; step++) {
        const at = (low + high) / 2;
        if (at <= low || at >= high) {
            break;
        }

        let above = -Infinity;
        let below = -Infinity;
        centeringWork.corners += corners.length;
        for (const { x, depth } of corners) {
            above = Math.max(above, (x - at) / depth - middle);
            below = Math.max(below, middle - (x - at) / depth);
        }

        if (above > below) {
            low = at;
        } else {
            high = at;
        }
    }

    return (low + high) / 2;
}
