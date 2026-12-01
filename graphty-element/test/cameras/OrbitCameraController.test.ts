import { MeshBuilder, NullEngine, Quaternion, Scene, Vector3 } from "@babylonjs/core";
import { afterEach, assert, beforeEach, describe, test, vi } from "vitest";

import {
    centeringWork,
    type FramingSpot,
    OrbitCameraController,
    type OrbitConfig,
    turningFitDistance,
} from "../../src/cameras/OrbitCameraController";
import { assertScalesLinearly } from "../helpers/cost";

/**
 * Mock canvas element for NullEngine testing.
 * This is a minimal mock that provides the required properties.
 */
function createMockCanvas(): Element {
    return {
        addEventListener: () => {
            // Mock for NullEngine testing
        },
        removeEventListener: () => {
            // Mock for NullEngine testing
        },
        style: {},
        getAttribute: () => null,
        setAttribute: () => {
            // Mock for NullEngine testing
        },
        getBoundingClientRect: () => ({ top: 0, left: 0, width: 800, height: 600 }),
        focus: () => {
            // Mock for NullEngine testing
        },
    } as unknown as Element;
}

/**
 * Default configuration for tests
 */
function getDefaultConfig(): OrbitConfig {
    return {
        trackballRotationSpeed: 0.01,
        keyboardRotationSpeed: 0.02,
        keyboardZoomSpeed: 0.015,
        keyboardYawSpeed: 0.03,
        twistYawSensitivity: 1.0,
        minZoomDistance: 1,
        maxZoomDistance: 100,
        inertiaDamping: 0.95,
    };
}

describe("OrbitCameraController", () => {
    let engine: NullEngine;
    let scene: Scene;
    let canvas: Element;
    let controller: OrbitCameraController;
    let config: OrbitConfig;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        canvas = createMockCanvas();
        config = getDefaultConfig();
        controller = new OrbitCameraController(canvas, scene, config);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    describe("constructor", () => {
        test("should create camera at initial distance", () => {
            assert.isDefined(controller.camera);
            assert.equal(controller.cameraDistance, 10);
        });

        test("should create pivot TransformNode", () => {
            assert.isDefined(controller.pivot);
            // The pivot should exist in the scene
            assert.isTrue(controller.pivot.getScene() === scene);
        });

        test("should set camera as active camera", () => {
            assert.equal(scene.activeCamera, controller.camera);
        });

        test("should parent camera to pivot", () => {
            assert.equal(controller.camera.parent, controller.pivot);
        });

        test("should store config reference", () => {
            assert.equal(controller.config, config);
        });
    });

    describe("rotate", () => {
        test("should delegate rotation to PivotController", () => {
            // The pivotController is private but we can test its effect through the pivot
            const initialRotation = controller.pivot.rotationQuaternion;
            assert.isNotNull(initialRotation, "Initial rotation should exist");

            const initialClone = initialRotation.clone();

            controller.rotate(10, 5); // dx=10, dy=5

            // After rotation, the pivot should have a different rotation
            const finalRotation = controller.pivot.rotationQuaternion;
            assert.isNotNull(finalRotation);

            // Quaternion should have changed
            const hasChanged =
                Math.abs(initialClone.x - finalRotation.x) > 0.001 ||
                Math.abs(initialClone.y - finalRotation.y) > 0.001;
            assert.isTrue(hasChanged, "Rotation should have changed the pivot quaternion");
        });

        test("should apply trackballRotationSpeed to rotation", () => {
            // With trackballRotationSpeed = 0.01, a dx of 100 should give yaw = 1 radian
            const dx = 100;

            controller.rotate(dx, 0);

            // The pivot should be rotated by dx * speed around Y axis (matching XR convention)
            const rot = controller.pivot.rotationQuaternion;
            assert.isNotNull(rot, "Rotation quaternion should exist");
            // For a pure Y rotation of angle theta, quat.y = sin(theta/2)
            // Expected yaw = 100 * 0.01 = 1 radian
            // sin(0.5) ≈ 0.479
            assert.isAbove(Math.abs(rot.y), 0.1, "Y component should reflect rotation");
        });

        test("should update camera position after rotation", () => {
            const updateSpy = vi.spyOn(controller, "updateCameraPosition");

            controller.rotate(10, 5);

            assert.isTrue(updateSpy.mock.calls.length >= 1, "updateCameraPosition should be called");
        });
    });

    describe("spin", () => {
        test("should delegate spin to PivotController", () => {
            const initialRotation = controller.pivot.rotationQuaternion;
            assert.isNotNull(initialRotation, "Initial rotation should exist");

            const initialClone = initialRotation.clone();

            controller.spin(Math.PI / 4); // 45 degrees

            const finalRotation = controller.pivot.rotationQuaternion;
            assert.isNotNull(finalRotation);

            // Z rotation should have changed
            assert.isAbove(Math.abs(finalRotation.z - initialClone.z), 0.1);
        });

        test("a glide to a point off a map's plane ends, at the same distance from the map", () => {
            controller.surfacePlane = { floor: 0.01 };
            controller.updateCameraPosition();
            const distance = controller.cameraDistance;
            let frames = 0;
            while (controller.followPoint(new Vector3(3, 2, -0.5)) && frames < 200) {
                frames++;
            }

            assert.isBelow(frames, 200, "the glide came to rest");
            assert.closeTo(controller.cameraDistance, distance, 1e-3);
            assert.closeTo(controller.pivot.position.z, 0, 1e-6);
        });

        test("a glide to a point off a map's plane ends in a tilted view too", () => {
            controller.surfacePlane = { floor: 0.01 };
            for (let turn = 1; turn <= 40; turn++) {
                controller.rotate(3 * turn, 2 * turn);
                controller.updateCameraPosition();
                const point = new Vector3(turn * 0.37, -turn * 0.11, -0.1 - turn * 0.13);
                let frames = 0;
                while (controller.followPoint(point) && frames < 200) {
                    frames++;
                }

                assert.isBelow(frames, 200, `the glide of turn ${String(turn)} came to rest`);
            }
        });

        test("should update camera position after spin", () => {
            const updateSpy = vi.spyOn(controller, "updateCameraPosition");

            controller.spin(0.1);

            assert.isTrue(updateSpy.mock.calls.length >= 1, "updateCameraPosition should be called");
        });
    });

    describe("zoom", () => {
        test("should adjust camera distance", () => {
            const initial = controller.cameraDistance;

            controller.zoom(5); // Zoom out by 5

            assert.equal(controller.cameraDistance, initial + 5);
        });

        test("should clamp to minimum zoom distance", () => {
            controller.zoom(-100); // Try to zoom in past minimum

            assert.equal(controller.cameraDistance, config.minZoomDistance);
        });

        test("should clamp to maximum zoom distance", () => {
            controller.zoom(200); // Try to zoom out past maximum

            assert.equal(controller.cameraDistance, config.maxZoomDistance);
        });

        test("should use camera distance (not scale-based zoom)", () => {
            // Verify that zoom uses camera distance, not pivot scaling
            const initialScale = controller.pivot.scaling.clone();

            controller.zoom(5);

            // Pivot scale should remain unchanged (this is different from XR's scale-based zoom)
            assert.approximately(controller.pivot.scaling.x, initialScale.x, 0.0001);
            assert.approximately(controller.pivot.scaling.y, initialScale.y, 0.0001);
            assert.approximately(controller.pivot.scaling.z, initialScale.z, 0.0001);
        });
    });

    describe("clampDistance", () => {
        test("floors a distance below the minimum, so the next zoom in cannot jump outward", () => {
            controller.cameraDistance = controller.clampDistance(0.1);
            assert.equal(controller.cameraDistance, config.minZoomDistance);

            controller.zoom(-0.5);
            assert.equal(controller.cameraDistance, config.minZoomDistance);
        });

        test("keeps a distance beyond the zoom-out ceiling as given", () => {
            assert.equal(controller.clampDistance(1e6), 1e6);
        });
    });

    describe("updateCameraPosition", () => {
        test("should parent camera to pivot", () => {
            controller.updateCameraPosition();

            assert.equal(controller.camera.parent, controller.pivot);
        });

        test("should position camera at negative z distance", () => {
            controller.cameraDistance = 15;
            controller.updateCameraPosition();

            assert.approximately(controller.camera.position.z, -15, 0.0001);
            assert.approximately(controller.camera.position.x, 0, 0.0001);
            assert.approximately(controller.camera.position.y, 0, 0.0001);
        });

        test("should reset camera rotation to zero", () => {
            controller.updateCameraPosition();

            assert.approximately(controller.camera.rotation.x, 0, 0.0001);
            assert.approximately(controller.camera.rotation.y, 0, 0.0001);
            assert.approximately(controller.camera.rotation.z, 0, 0.0001);
        });
    });

    describe("fitBounds turning", () => {
        // A graph shaped like most: a few nodes spread out sideways, the top and bottom near the
        // vertical axis. The box around it has eight empty corners.
        const spots: FramingSpot[] = [
            { pos: new Vector3(10, 0, 0), half: 0.5 },
            { pos: new Vector3(-10, 0, 0), half: 0.5 },
            { pos: new Vector3(0, 0, 10), half: 0.5 },
            { pos: new Vector3(0, 0, -10), half: 0.5 },
            { pos: new Vector3(0, 8, 0), half: 0.5 },
            { pos: new Vector3(0, -8, 0), half: 0.5 },
        ];
        const min = new Vector3(-10.5, -8.5, -10.5);
        const max = new Vector3(10.5, 8.5, 10.5);

        test("stands closer than the box fit, so the graph is drawn bigger", () => {
            controller.zoomToBoundingBox(min, max, spots);
            const boxFit = controller.cameraDistance;

            controller.fitBounds = "turning";
            controller.zoomToBoundingBox(min, max, spots);

            assert.isBelow(controller.cameraDistance, boxFit * 0.85);
        });

        test("keeps every node in view at every angle the view turns to", () => {
            controller.fitBounds = "turning";
            controller.zoomToBoundingBox(min, max, spots);
            const markers = spots.map(({ pos }, index) => {
                const marker = MeshBuilder.CreateSphere(`spot-${String(index)}`, { diameter: 1 }, scene);
                marker.position.copyFrom(pos);
                return marker;
            });

            for (let step = 0; step < 24; step++) {
                controller.pivot.rotation.y = (step / 24) * Math.PI * 2;
                controller.pivot.computeWorldMatrix(true);
                controller.camera.computeWorldMatrix();
                controller.camera.getViewMatrix(true);
                controller.camera.getProjectionMatrix(true);
                for (const marker of markers) {
                    marker.computeWorldMatrix(true);
                    assert.isTrue(
                        controller.camera.isCompletelyInFrustum(marker),
                        `${marker.name} left the frame at step ${String(step)}`,
                    );
                }
            }
        });

        test("without the nodes, falls back to the box", () => {
            controller.zoomToBoundingBox(min, max);
            const boxFit = controller.cameraDistance;
            controller.fitBounds = "turning";
            controller.zoomToBoundingBox(min, max);

            assert.approximately(controller.cameraDistance, boxFit, 1e-9);
        });

        test("a spot on the axis asks only for its height; one off it, for its reach at every turn", () => {
            const center = Vector3.Zero();
            const tan = Math.tan(0.4);
            assert.approximately(
                turningFitDistance(center, [{ pos: new Vector3(0, 4, 0), half: 0 }], tan, tan),
                4 / tan,
                1e-9,
            );
            assert.approximately(
                turningFitDistance(center, [{ pos: new Vector3(3, 0, 4), half: 0 }], tan, tan),
                5 * Math.sqrt(1 + 1 / (tan * tan)),
                1e-9,
            );
        });
    });

    describe("zoomToBoundingBox", () => {
        test("should position pivot at center of bounding box", () => {
            const min = new Vector3(-5, -5, -5);
            const max = new Vector3(5, 5, 5);

            controller.zoomToBoundingBox(min, max);

            // Center should be (0, 0, 0)
            assert.approximately(controller.pivot.position.x, 0, 0.0001);
            assert.approximately(controller.pivot.position.y, 0, 0.0001);
            assert.approximately(controller.pivot.position.z, 0, 0.0001);
        });

        test("should position pivot at offset center", () => {
            const min = new Vector3(0, 0, 0);
            const max = new Vector3(10, 10, 10);

            controller.zoomToBoundingBox(min, max);

            // Center should be (5, 5, 5)
            assert.approximately(controller.pivot.position.x, 5, 0.0001);
            assert.approximately(controller.pivot.position.y, 5, 0.0001);
            assert.approximately(controller.pivot.position.z, 5, 0.0001);
        });

        test("a canvas made shorter, with the fit still set by its height, leaves the camera where it was", () => {
            // Deeper on the right, so the centered pivot sits off the box's center; taller than
            // wide, so the height decides the distance either way.
            const spots: FramingSpot[] = [
                { pos: new Vector3(-3, 9, 0), half: 0.5 },
                { pos: new Vector3(3.7, -9, 6), half: 0.5 },
                { pos: new Vector3(1.3, 2, -4.2), half: 0.5 },
            ];
            const min = new Vector3(-3.5, -9.5, -4.7);
            const max = new Vector3(4.2, 9.5, 6.5);
            const height = vi.spyOn(engine, "getRenderHeight").mockReturnValue(600);
            vi.spyOn(engine, "getRenderWidth").mockReturnValue(800);
            controller.zoomToBoundingBox(min, max, spots);
            const pivot = controller.pivot.position.clone();
            const distance = controller.cameraDistance;
            assert.notEqual(pivot.x, (min.x + max.x) / 2, "the drawing was centered off the box's center");

            for (const shorter of [581, 523, 497]) {
                height.mockReturnValue(shorter);
                controller.zoomToBoundingBox(min, max, spots);

                assert.strictEqual(controller.cameraDistance, distance);
                assert.deepEqual(controller.pivot.position.asArray(), pivot.asArray(), `at ${String(shorter)} px`);
            }
        });

        describe("centering a fit of many nodes (issue #9420)", () => {
            /**
             * Spots scattered through a ball of radius 50 by a seeded generator, with the box around them.
             * @param count - How many spots.
             * @returns The spots and the box.
             */
            function ball(count: number): { spots: FramingSpot[]; min: Vector3; max: Vector3 } {
                let seed = 9420;
                const random = (): number => {
                    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
                    return seed / 2_147_483_648;
                };
                const spots: FramingSpot[] = [];
                const min = new Vector3(Infinity, Infinity, Infinity);
                const max = new Vector3(-Infinity, -Infinity, -Infinity);
                while (spots.length < count) {
                    const pos = new Vector3(random() * 100 - 50, random() * 100 - 50, random() * 100 - 50);
                    if (pos.length() <= 50) {
                        spots.push({ pos, half: 0.5 });
                        min.minimizeInPlace(pos.subtractFromFloats(0.5, 0.5, 0.5));
                        max.maximizeInPlace(pos.add(new Vector3(0.5, 0.5, 0.5)));
                    }
                }

                return { spots, min, max };
            }

            /**
             * Spots in one of several shapes, by a seeded generator, with the box around them.
             * @param shape - How they lie: through a ball, on its shell, on a flat disk, along a line, in blobs.
             * @param count - How many spots.
             * @param seed - The generator's seed.
             * @returns The spots and the box.
             */
            function shaped(
                shape: "ball" | "shell" | "disk" | "line" | "blobs",
                count: number,
                seed: number,
            ): { spots: FramingSpot[]; min: Vector3; max: Vector3 } {
                let state = seed;
                const random = (): number => {
                    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
                    return state / 2_147_483_648;
                };
                const spots: FramingSpot[] = [];
                const min = new Vector3(Infinity, Infinity, Infinity);
                const max = new Vector3(-Infinity, -Infinity, -Infinity);
                for (let i = 0; i < count; i++) {
                    const around = new Vector3(random() * 2 - 1, random() * 2 - 1, random() * 2 - 1).normalize();
                    const place = {
                        ball: () => around.scale(40 * Math.cbrt(random())),
                        shell: () => around.scale(40),
                        disk: () => new Vector3(around.x * 60, around.y * 25, 0),
                        line: () => new Vector3(random() * 90, random(), random() * 2),
                        blobs: () =>
                            new Vector3((i % 3) * 30 + random() * 8, random() * 8, (i % 2) * 20 + random() * 8),
                    };
                    const pos = place[shape]().addInPlaceFromFloats(7, -3, 11);
                    const half = i % 3 === 0 ? 0 : random() * 2;
                    spots.push({ pos, half });
                    min.minimizeInPlace(pos.subtractFromFloats(half, half, half));
                    max.maximizeInPlace(pos.add(new Vector3(half, half, half)));
                }

                return { spots, min, max };
            }

            /**
             * Each shape, the camera's turn, and the fit the centering framed it with before it walked every node in
             * plain numbers and pruned in two rounds (issue #10154): the pivot's x, y and z, then the distance.
             */
            const FITS = [
                {
                    shape: "ball",
                    count: 3_000,
                    seed: 1,
                    turn: [0.3, 0.8, 0],
                    fit: [7.091783123635539, -3.782067213317573, 10.382702109664685, 150.29996343084753],
                },
                {
                    shape: "shell",
                    count: 3_000,
                    seed: 2,
                    turn: [0.5, -0.4, 0.2],
                    fit: [7.120423927919578, -3.439389441012167, 10.54480244109925, 163.2667077469572],
                },
                {
                    shape: "disk",
                    count: 2_000,
                    seed: 3,
                    turn: [1.1, 0.2, 0],
                    fit: [4.001682325308984, -1.7793052439906343, 13.746510564749176, 100.11794846960116],
                },
                {
                    shape: "line",
                    count: 1_000,
                    seed: 4,
                    turn: [0, 0.7, 0.3],
                    fit: [33.62459601543908, -1.443154723000803, 27.140603168450816, 45.0550329573386],
                },
                {
                    shape: "blobs",
                    count: 1_500,
                    seed: 5,
                    turn: [-0.6, 2.4, 0],
                    fit: [34.53759191125225, 7.920852366719475, 24.756841442199047, 61.31430103796188],
                },
                {
                    shape: "ball",
                    count: 40,
                    seed: 6,
                    turn: [0.2, 0.1, 0],
                    fit: [4.331587759700685, -2.103111291294739, 10.978488798051682, 117.98628253450264],
                },
            ] as const;

            test("frames every shape exactly as before, to the last bit", () => {
                for (const { shape, count, seed, turn, fit } of FITS) {
                    const { spots, min, max } = shaped(shape, count, seed);
                    controller.pivot.position.setAll(0);
                    controller.pivot.rotationQuaternion = Quaternion.FromEulerAngles(turn[0], turn[1], turn[2]);
                    controller.zoomToBoundingBox(min, max, spots);

                    assert.deepEqual(
                        [...controller.pivot.position.asArray(), controller.cameraDistance],
                        [...fit],
                        `${shape} of ${String(count)}`,
                    );
                }
            });

            test("walks every node at most nine times a fit, not once per direction and edge", () => {
                // before: once to cut the spots, then on each axis once to place them, 16 times to find the outermost
                // in each direction and once against the polygon -- 37 walks; now 8, and two more over the few left
                for (const shape of ["ball", "shell", "disk"] as const) {
                    const count = 8_000;
                    const { spots, min, max } = shaped(shape, count, 10154);
                    centeringWork.walked = 0;
                    controller.zoomToBoundingBox(min, max, spots);
                    assert.isAtLeast(centeringWork.walked, 8 * count, shape);
                    assert.isAtMost(centeringWork.walked, 9 * count, shape);
                }
            });

            test("weighs about as many corners whatever the node count, not all of them every halving", async () => {
                await assertScalesLinearly(
                    (count) => {
                        const { spots, min, max } = ball(count);
                        centeringWork.corners = 0;
                        controller.zoomToBoundingBox(min, max, spots);
                        return centeringWork.corners;
                    },
                    { sizes: [2_000, 8_000], growth: "constant", counter: "corners weighed while centering" },
                );
            });

            test("works out the corners of the outermost nodes only, not all eight of every node", () => {
                const count = 8_000;
                const { spots, min, max } = ball(count);
                centeringWork.outlined = 0;
                controller.zoomToBoundingBox(min, max, spots);
                // two axes, eight corners a node: all of them was 128,000; about 1,800 are left
                assert.isAbove(centeringWork.outlined, 0);
                assert.isBelow(centeringWork.outlined, (count * 8 * 2) / 20);
            });

            test("a moving graph's fit does the same work whatever the node count (issue #10154)", async () => {
                await assertScalesLinearly(
                    (count) => {
                        const { spots, min, max } = ball(count);
                        centeringWork.walked = 0;
                        centeringWork.outlined = 0;
                        centeringWork.corners = 0;
                        controller.zoomToBoundingBox(min, max, spots, true);
                        return centeringWork.walked + centeringWork.outlined + centeringWork.corners;
                    },
                    { sizes: [2_000, 8_000], growth: "constant", counter: "nodes and corners walked" },
                );
            });

            test("the fit a moving graph settles on is the one it gets without moving first", () => {
                const { spots, min, max } = shaped("blobs", 3_000, 10154);
                controller.zoomToBoundingBox(min, max, spots);
                const settled = [...controller.pivot.position.asArray(), controller.cameraDistance];

                controller.zoomToBoundingBox(min, max, spots, true);
                // the same distance while moving; the drawing is centered on its box instead
                assert.strictEqual(controller.cameraDistance, settled[3]);
                controller.zoomToBoundingBox(min, max, spots);
                assert.deepEqual([...controller.pivot.position.asArray(), controller.cameraDistance], settled);
            });

            test("a flat layout seen face on outlines its rim only, and frames as before (issue #10638)", () => {
                // Every node of a grid or a circle seen face on lies on the near and far edges of the polygon the
                // prune finds, and keeping them all outlined every corner of every node: 1,600,000 at 100,000 nodes.
                // The fits are the ones framed before, when every corner was outlined.
                const count = 100_000;
                const side = Math.ceil(Math.sqrt(count));
                const flats = {
                    grid: {
                        at: (i: number) => new Vector3((i % side) * 2, Math.floor(i / side) * 2, 0),
                        fit: [316, 315, 0, 784.0640571984563],
                    },
                    ring: {
                        at: (i: number) =>
                            new Vector3(
                                Math.cos((i / count) * 2 * Math.PI) * 500,
                                Math.sin((i / count) * 2 * Math.PI) * 500,
                                0,
                            ),
                        fit: [-2.842170943040401e-14, -2.842170943040401e-14, 0, 1243.5085122910536],
                    },
                };
                for (const [name, { at, fit }] of Object.entries(flats)) {
                    const spots: FramingSpot[] = [];
                    const min = new Vector3(Infinity, Infinity, Infinity);
                    const max = new Vector3(-Infinity, -Infinity, -Infinity);
                    for (let i = 0; i < count; i++) {
                        const pos = at(i);
                        spots.push({ pos, half: 0.5 });
                        min.minimizeInPlace(pos.subtractFromFloats(0.5, 0.5, 0.5));
                        max.maximizeInPlace(pos.add(new Vector3(0.5, 0.5, 0.5)));
                    }

                    centeringWork.outlined = 0;
                    controller.zoomToBoundingBox(min, max, spots);
                    assert.deepEqual([...controller.pivot.position.asArray(), controller.cameraDistance], fit, name);
                    // the rim: the grid's two outer columns on each axis, the circle's few extremes
                    assert.isBelow(centeringWork.outlined, 16 * 4 * side, name);
                }
            });

            test("nodes well inside the others change the fit not at all", () => {
                const { spots, min, max } = ball(500);
                controller.zoomToBoundingBox(min, max, spots);
                const pivot = controller.pivot.position.asArray();
                const distance = controller.cameraDistance;

                const inner = ball(2_000).spots.map(({ pos, half }) => ({ pos: pos.scale(0.2), half }));
                controller.zoomToBoundingBox(min, max, [...spots, ...inner]);

                assert.strictEqual(controller.cameraDistance, distance);
                assert.deepEqual(controller.pivot.position.asArray(), pivot);
            });
        });

        test("should adjust camera distance based on bounding box size", () => {
            const initialDistance = controller.cameraDistance;
            const min = new Vector3(-50, -50, -50);
            const max = new Vector3(50, 50, 50);

            controller.zoomToBoundingBox(min, max);

            // For a large bounding box, camera should be further away
            assert.isAbove(controller.cameraDistance, initialDistance);
        });

        test("should frame a box far larger than the configured zoom ceiling", () => {
            // A ForceAtlas2 simulation settles tens of thousands of units across. The fit
            // must not be cut down to config.maxZoomDistance, which would leave the camera
            // inside the graph with everything else beyond the far plane.
            const min = new Vector3(-12000, -12000, -12000);
            const max = new Vector3(12000, 12000, 12000);

            controller.zoomToBoundingBox(min, max);

            assert.isAbove(
                controller.cameraDistance,
                config.maxZoomDistance,
                "The fit must be allowed past the configured zoom-out ceiling",
            );

            const box = MeshBuilder.CreateBox(
                "bounds",
                { width: max.x - min.x, height: max.y - min.y, depth: max.z - min.z },
                scene,
            );
            box.position.copyFrom(min.add(max).scale(0.5));
            box.computeWorldMatrix(true);

            controller.camera.getViewMatrix(true);
            controller.camera.getProjectionMatrix(true);

            assert.isTrue(
                controller.camera.isCompletelyInFrustum(box),
                "The whole bounding box must be inside the frustum after the fit",
            );
        });
    });

    describe("PivotController integration", () => {
        test("pivot should use quaternion for rotation", () => {
            // After refactor, pivot uses PivotController which uses quaternion
            assert.isNotNull(controller.pivot.rotationQuaternion);
        });

        test("multiple rotations should accumulate", () => {
            controller.rotate(50, 0); // First rotation
            const afterFirst = controller.pivot.rotationQuaternion?.y ?? 0;

            controller.rotate(50, 0); // Second rotation
            const afterSecond = controller.pivot.rotationQuaternion?.y ?? 0;

            // Second rotation should have accumulated
            assert.isAbove(Math.abs(afterSecond), Math.abs(afterFirst));
        });

        test("rotation and spin should combine correctly", () => {
            controller.rotate(50, 25); // Yaw and pitch
            controller.spin(0.5); // Roll

            const rot = controller.pivot.rotationQuaternion;
            assert.isNotNull(rot, "Rotation quaternion should exist");

            // All three components should be affected
            assert.isAbove(Math.abs(rot.x), 0.01, "X should be affected by pitch");
            assert.isAbove(Math.abs(rot.y), 0.1, "Y should be affected by yaw");
            assert.isAbove(Math.abs(rot.z), 0.1, "Z should be affected by spin");
        });
    });
});
