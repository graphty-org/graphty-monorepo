import { ArcRotateCamera, Buffer, Matrix, Mesh, NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { afterEach, assert, beforeEach, describe, test, vi } from "vitest";

import { CustomLineRenderer } from "../src/meshes/CustomLineRenderer";
import { JOIN_FLOATS_PER_PIECE, WIDENED_FLOATS_PER_PIECE } from "../src/meshes/edgeJoinShader";
import { EdgeLineBatch, segmentMatrixToRef } from "../src/meshes/EdgeLineBatch";
import { EdgeMesh } from "../src/meshes/EdgeMesh";
import { batchUploadFrames } from "../src/meshes/FrameRoster";
import { assertScalesLinearly } from "./helpers/cost";

describe("EdgeLineBatch", () => {
    let scene: Scene;

    beforeEach(() => {
        const engine = new NullEngine();
        scene = new Scene(engine);
        // A scene with no camera refuses to render, and rendering is what uploads.
        scene.activeCamera = new ArcRotateCamera("camera", 0, 0, 10, Vector3.Zero(), scene);
    });

    afterEach(() => {
        scene.getEngine().dispose();
    });

    function batch(): EdgeLineBatch {
        return new EdgeLineBatch(new Mesh("edge-style-test", scene), scene);
    }

    describe("slots", () => {
        test("hands out a fresh slot each time and counts them", () => {
            const drawn = batch();

            assert.equal(drawn.acquire(), 0);
            assert.equal(drawn.acquire(), 1);
            assert.equal(drawn.acquire(), 2);
            assert.equal(drawn.mesh.thinInstanceCount, 3);
        });

        test("hands a released slot out again rather than growing", () => {
            const drawn = batch();

            drawn.acquire();
            const second = drawn.acquire();
            drawn.release(second);

            assert.equal(drawn.acquire(), second, "the released slot comes back");
            assert.equal(drawn.mesh.thinInstanceCount, 2, "and no new slot was taken");
        });

        test("a released slot draws nothing", () => {
            const drawn = batch();
            const slot = drawn.acquire();

            drawn.place(slot, new Vector3(0, 0, 0), new Vector3(3, 0, 0));
            assert.isAbove(drawn.lengthOf(slot), 0);

            drawn.release(slot);
            assert.equal(drawn.lengthOf(slot), 0, "a zero matrix collapses the segment to a point");
        });

        test("hiding a slot draws nothing and leaves its neighbours alone", () => {
            const drawn = batch();
            const first = drawn.acquire();
            const second = drawn.acquire();

            drawn.place(first, new Vector3(0, 0, 0), new Vector3(2, 0, 0));
            drawn.place(second, new Vector3(0, 0, 0), new Vector3(5, 0, 0));
            drawn.setDrawn(first, false);

            assert.equal(drawn.lengthOf(first), 0);
            assert.equal(drawn.lengthOf(second), 5);
        });

        test("growing past the initial capacity keeps every slot where it was", () => {
            const drawn = batch();
            const slots: number[] = [];

            // Past 32, which is what a new batch starts with, so the buffer has to double.
            for (let i = 0; i < 40; i++) {
                const slot = drawn.acquire();
                slots.push(slot);
                drawn.place(slot, new Vector3(0, 0, 0), new Vector3(i + 1, 0, 0));
            }

            assert.equal(drawn.mesh.thinInstanceCount, 40);

            for (const [i, slot] of slots.entries()) {
                assert.approximately(drawn.lengthOf(slot), i + 1, 1e-4, `slot ${String(slot)} survived the doubling`);
            }
        });
    });

    describe("uploads", () => {
        /**
         * ONE UPLOAD A FRAME IS THE WHOLE POINT. `thinInstanceSetMatrixAt` uploads the entire
         * buffer per call, which is the O(n^2) that measured 42 seconds a frame at 20,000 edges
         * and got thin instances written off in this package for two years. This test fails if
         * anything ever puts an upload back on the per-edge path.
         */
        test("upload once for a frame however many slots moved", () => {
            const drawn = batch();
            let uploads = 0;
            const { mesh } = drawn;
            mesh.thinInstanceBufferUpdated = (): void => {
                uploads++;
            };

            for (let i = 0; i < 10; i++) {
                drawn.place(drawn.acquire(), new Vector3(0, 0, 0), new Vector3(i, 0, 0));
            }

            assert.equal(uploads, 0, "writing a slot uploads nothing");

            scene.render();
            assert.equal(uploads, 1, "the frame uploads once");

            scene.render();
            assert.equal(uploads, 1, "and a frame that moved nothing uploads nothing");
        });

        test("stops uploading once disposed", () => {
            const drawn = batch();
            const slot = drawn.acquire();
            drawn.place(slot, new Vector3(0, 0, 0), new Vector3(1, 0, 0));

            drawn.dispose();
            assert.isTrue(drawn.disposed);

            // Nothing below may throw: an edge that has not noticed its batch is gone keeps
            // calling these until the next repaint rebuilds it.
            drawn.place(slot, new Vector3(0, 0, 0), new Vector3(2, 0, 0));
            drawn.release(slot);
            scene.render();
        });
    });

    describe("segmentMatrixToRef", () => {
        /**
         * THE TWO SPELLINGS OF ONE PLACEMENT, held against each other. `EdgeMesh.transformMesh`
         * places a line by writing a position, a `lookAt` and a z scale on a mesh, and Babylon
         * composes those into a world matrix; a batched line composes the same matrix directly.
         * A basis that drifted would show up as a line that is the right length in the wrong
         * direction, or a width that no longer holds, and nothing else in the suite would see it.
         */
        test("composes the matrix Babylon composes from position, lookAt and scale", () => {
            const reference = new Mesh("reference", scene);
            const composed = new Matrix();

            // A fixed sequence rather than a random one, so a failure is the same failure twice.
            let seed = 12345;
            const next = (): number => {
                seed = (seed * 1103515245 + 12345) % 2147483648;
                return (seed / 2147483648) * 20 - 10;
            };

            const pairs: [Vector3, Vector3][] = [
                // Coincident: a zero-length line, which is what a self-loop hands in.
                [new Vector3(1, 2, 3), new Vector3(1, 2, 3)],
                // Straight up the axis `lookAt` derives its yaw from, where the flat length is 0.
                [new Vector3(0, 0, 0), new Vector3(0, 5, 0)],
                [new Vector3(0, 5, 0), new Vector3(0, 0, 0)],
                [new Vector3(0, 0, 0), new Vector3(0, 0, 4)],
            ];

            for (let i = 0; i < 200; i++) {
                pairs.push([new Vector3(next(), next(), next()), new Vector3(next(), next(), next())]);
            }

            for (const [src, dst] of pairs) {
                reference.rotationQuaternion = null;
                reference.scaling.set(1, 1, 1);
                EdgeMesh.transformMesh(reference, src, dst);
                reference.computeWorldMatrix(true);

                segmentMatrixToRef(src, dst, composed);

                const expected = reference.getWorldMatrix().m;
                const actual = composed.m;

                for (let element = 0; element < 16; element++) {
                    assert.approximately(
                        actual[element],
                        expected[element],
                        1e-4,
                        `element ${String(element)} of the matrix for ${src.toString()} -> ${dst.toString()}`,
                    );
                }
            }
        });
    });

    describe("joined lines", () => {
        afterEach(() => {
            vi.restoreAllMocks();
        });

        function joined(pattern?: { kind: "dash" | "dot"; elementLength: number; gap?: number }): EdgeLineBatch {
            const mesh = CustomLineRenderer.createJoinedLineMesh(
                { width: 0.2, color: "#336699", worldWidth: true, pattern },
                scene,
            );
            return new EdgeLineBatch(mesh, scene);
        }

        /**
         * One slot's first fourteen floats -- the piece, its neighbors and where it is along the
         * edge -- read back through the GPU buffer the batch uploads.
         */
        function slotOf(drawn: EdgeLineBatch, slot: number): number[] {
            const data = (drawn as unknown as { slots: Float32Array }).slots;
            return [...data.subarray(slot * JOIN_FLOATS_PER_PIECE, slot * JOIN_FLOATS_PER_PIECE + 14)];
        }

        /** The GPU buffer a batch's hidden flags go up in. */
        function hiddenBufferOf(drawn: EdgeLineBatch): Buffer | null {
            return (drawn as unknown as { hiddenBuffer: Buffer | null }).hiddenBuffer;
        }

        /** One slot's corners two pieces back and two ahead. */
        function twoAwayOf(drawn: EdgeLineBatch, slot: number): number[] {
            const data = (drawn as unknown as { slots: Float32Array }).slots;
            const at = slot * JOIN_FLOATS_PER_PIECE;
            return [...data.subarray(at + 14, at + 20)];
        }

        test("draws instances of the join template, not thin instances", () => {
            const drawn = joined();
            drawn.acquire();
            drawn.acquire();

            assert.strictEqual(drawn.mesh.forcedInstanceCount, 2);
            assert.strictEqual(drawn.mesh.thinInstanceCount, 0);
            assert.isNotNull(drawn.mesh.getVertexBuffer("pPrev"), "the previous corner is an instanced attribute");
            assert.isNotNull(drawn.mesh.getVertexBuffer("pNext"), "and so is the next");
        });

        test("a straight line is its own neighbours, so it draws square ends", () => {
            const drawn = joined();
            const slot = drawn.acquire();
            drawn.place(slot, new Vector3(1, 2, 0), new Vector3(4, 6, 0));

            assert.deepEqual(slotOf(drawn, slot), [1, 2, 0, 1, 2, 0, 4, 6, 0, 4, 6, 0, 0, 0]);
        });

        test("a run writes each piece with the corners either side and the distance along the edge", () => {
            const drawn = joined();
            const slots = [drawn.acquire(), drawn.acquire(), drawn.acquire()];
            // 3 + 4 + 5 long, turning at (3, 0) and (3, 4).
            drawn.placeRun(slots, [0, 0, 0, 3, 0, 0, 3, 4, 0, 6, 0, 0]);

            assert.deepEqual(slotOf(drawn, slots[0]), [0, 0, 0, 0, 0, 0, 3, 0, 0, 3, 4, 0, 0, 0]);
            assert.deepEqual(slotOf(drawn, slots[1]), [0, 0, 0, 3, 0, 0, 3, 4, 0, 6, 0, 0, 3, 0]);
            assert.deepEqual(slotOf(drawn, slots[2]), [3, 0, 0, 3, 4, 0, 6, 0, 0, 6, 0, 0, 7, 0]);
        });

        test("each piece of a run carries the corners two pieces away, or its neighbours' where there are none", () => {
            const drawn = joined();
            const slots = [drawn.acquire(), drawn.acquire(), drawn.acquire(), drawn.acquire()];
            // A U whose middle is shorter than the line is wide, with a tail: the pieces either
            // side of a short piece overlap, so each must know the other (issue #3096).
            drawn.placeRun(slots, [0, 5, 0, 0, 0, 0, 1, 0, 0, 1, 5, 0, 3, 5, 0]);

            assert.deepEqual(twoAwayOf(drawn, slots[0]), [0, 5, 0, 1, 5, 0], "none back; the far end of the third");
            assert.deepEqual(twoAwayOf(drawn, slots[1]), [0, 5, 0, 3, 5, 0], "none back; the end");
            assert.deepEqual(twoAwayOf(drawn, slots[2]), [0, 5, 0, 3, 5, 0]);
            assert.deepEqual(twoAwayOf(drawn, slots[3]), [0, 0, 0, 3, 5, 0], "none ahead");
            drawn.place(slots[0], new Vector3(1, 2, 0), new Vector3(4, 6, 0));
            assert.deepEqual(twoAwayOf(drawn, slots[0]), [1, 2, 0, 4, 6, 0], "a straight line is its own");
        });

        test("a run shorter than its slots hides the slots it does not use", () => {
            const drawn = joined();
            const slots = [drawn.acquire(), drawn.acquire()];
            drawn.placeRun(slots, [0, 0, 0, 1, 0, 0, 2, 1, 0]);
            drawn.placeRun(slots, [0, 0, 0, 5, 0, 0]);

            assert.strictEqual(drawn.lengthOf(slots[0]), 5);
            assert.strictEqual(drawn.lengthOf(slots[1]), 0, "a zero slot draws nothing");
        });

        test("a dashed run spaces its dashes over the whole edge, the same spacing on every piece", () => {
            const drawn = joined({ kind: "dash", elementLength: 0.6 });
            const slots = [drawn.acquire(), drawn.acquire()];
            drawn.placeRun(slots, [0, 0, 0, 3, 0, 0, 3, 4, 0]);

            const spacing = slotOf(drawn, slots[0])[13];
            assert.strictEqual(slotOf(drawn, slots[1])[13], spacing);
            // The first dash starts the edge and the last one ends it, as PatternedLineMesh lays
            // dashes along a straight line: centers from 0.3 to 6.7 in equal steps.
            const steps = (7 - 0.6) / spacing;
            assert.closeTo(steps, Math.round(steps), 1e-4);
            assert.isAbove(spacing, 0.6, "dashes are apart, not touching");
        });

        test("a dashed run with a gap of its own repeats a dash and that gap from its start, whatever its length", () => {
            // yEd's dashes: six widths on, two off, on a line 0.2 wide
            const drawn = joined({ kind: "dash", elementLength: 1.2, gap: 0.4 });
            const slots = [drawn.acquire(), drawn.acquire()];
            drawn.placeRun(slots, [0, 0, 0, 3, 0, 0, 3, 4, 0]);
            assert.closeTo(slotOf(drawn, slots[0])[13], 1.6, 1e-6);
            assert.closeTo(slotOf(drawn, slots[1])[13], 1.6, 1e-6);
        });

        /**
         * A straight piece meets no neighbor, so the join template's eight join triangles have no area. Drawn anyway, they
         * were most of what SwiftShader spent on a frame of the gephi-worldcup sample's 9,228 straight edges (issue
         * #10725): the batch draws the rectangle's two triangles while no piece meets one, and the whole template once
         * one does, by the count of indices its one sub-mesh draws, with no index uploaded.
         */
        test("draws two triangles a piece while no piece meets a neighbor, and the whole join template once one does", () => {
            const drawn = joined();
            const sub = drawn.mesh.subMeshes[0];
            const indexBuffers = vi.spyOn(scene.getEngine(), "createIndexBuffer");
            const slots = Array.from({ length: 3 }, () => drawn.acquire());
            for (const [i, slot] of slots.entries()) {
                drawn.place(slot, new Vector3(i, 0, 0), new Vector3(i, 4, 0));
            }
            scene.render();
            assert.strictEqual(sub.indexCount, 6, "straight edges: the rectangle's two triangles");

            drawn.placeRun([slots[0], slots[1]], [0, 0, 0, 3, 0, 0, 3, 4, 0]);
            scene.render();
            assert.strictEqual(sub.indexCount, 30, "a bent edge's pieces meet: the whole template, its joins drawn");

            drawn.placeRun([slots[0], slots[1]], [0, 0, 0, 3, 0, 0]);
            scene.render();
            assert.strictEqual(sub.indexCount, 6, "straight again");

            drawn.placeRun([slots[0], slots[1]], [0, 0, 0, 3, 0, 0, 3, 4, 0]);
            drawn.release(slots[0]);
            drawn.release(slots[1]);
            scene.render();
            assert.strictEqual(sub.indexCount, 6, "a released piece meets nothing");

            assert.strictEqual(drawn.mesh.subMeshes[0], sub, "the same sub-mesh, which a frozen draw list keeps");
            assert.strictEqual(indexBuffers.mock.calls.length, 0, "and no index buffer made");
        });

        test("upload once for a frame however many pieces moved", () => {
            const drawn = joined();
            const update = vi.spyOn(Buffer.prototype, "updateDirectly");
            for (let i = 0; i < 10; i++) {
                drawn.placeRun([drawn.acquire(), drawn.acquire()], [0, 0, 0, i, 0, 0, i, 1, 0]);
            }

            assert.strictEqual(update.mock.calls.length, 0, "writing a slot uploads nothing");
            scene.render();
            assert.strictEqual(update.mock.calls.length, 1, "the frame uploads once");
            scene.render();
            assert.strictEqual(update.mock.calls.length, 1, "and a frame that moved nothing uploads nothing");
        });

        test("hiding a slot writes one flag and keeps its placement, and showing it clears the flag", () => {
            const drawn = joined();
            const slot = drawn.acquire();
            drawn.place(slot, new Vector3(1, 2, 0), new Vector3(4, 6, 0));
            scene.render();
            const placed = slotOf(drawn, slot);
            const sent: { kind: string; count: number }[] = [];
            const upload = Buffer.prototype.updateDirectly;
            vi.spyOn(Buffer.prototype, "updateDirectly").mockImplementation(function (this: Buffer, ...args) {
                const [, , count] = args;
                sent.push({ kind: this === hiddenBufferOf(drawn) ? "hidden" : "other", count: count ?? 0 });
                upload.apply(this, args);
            });

            drawn.park(slot);
            assert.deepEqual(slotOf(drawn, slot), placed, "the placement stays where it is");
            assert.strictEqual(drawn.lengthOf(slot), 0, "read as drawing nothing");
            assert.isTrue(drawn.isParked(slot));
            scene.render();
            assert.deepEqual(sent, [{ kind: "hidden", count: 1 }], "only the slot's flag goes up");

            sent.length = 0;
            assert.isTrue(drawn.unpark(slot), "put back");
            assert.strictEqual(drawn.lengthOf(slot), 5);
            scene.render();
            assert.deepEqual(sent, [{ kind: "hidden", count: 1 }], "and only its flag again");
            assert.isFalse(drawn.unpark(slot), "a shown slot has nothing to put back");
        });

        /** The GPU buffer a batch's colors go up in. */
        function colorBufferOf(drawn: EdgeLineBatch): Buffer | null {
            return (drawn as unknown as { colorBuffer: Buffer | null }).colorBuffer;
        }

        test("a new slot draws in the batch's color, and taking it uploads no color", () => {
            const drawn = joined();
            scene.render();
            const update = vi.spyOn(Buffer.prototype, "updateDirectly");
            const slot = drawn.acquire();
            scene.render();

            const blue = [0x33, 0x66, 0x99].map((byte) => Math.fround(byte / 255));
            assert.deepStrictEqual(drawn.colorOf(slot), [...blue, 1]);
            assert.isFalse(
                update.mock.contexts.some((buffer) => buffer === colorBufferOf(drawn)),
                "the buffer was made holding the default",
            );
        });

        /**
         * A time window's Ghost row recolors every edge that crosses the window's edge, a frame at
         * a time. The work per edge is its color: four floats in place, no slot written or moved,
         * and one run of the color buffer uploaded (issue #6026).
         */
        test("recoloring n edges writes no slot and uploads n color rows", () => {
            // The scene's batches upload by runs of written slots, as the element turns on.
            batchUploadFrames.rangedUploads(scene).on = true;
            const drawn = joined();
            const slots = Array.from({ length: 50 }, () => drawn.acquire());
            for (const [i, slot] of slots.entries()) {
                drawn.place(slot, new Vector3(i, 0, 0), new Vector3(i, 1, 0));
            }
            scene.render();
            const placed = slots.map((slot) => slotOf(drawn, slot));
            const sent: { kind: string; count: number }[] = [];
            const upload = Buffer.prototype.updateDirectly;
            vi.spyOn(Buffer.prototype, "updateDirectly").mockImplementation(function (this: Buffer, ...args) {
                const [, , count] = args;
                sent.push({ kind: this === colorBufferOf(drawn) ? "color" : "other", count: count ?? 0 });
                upload.apply(this, args);
            });

            const recolored = slots.filter((_, i) => i % 5 === 0);
            for (const slot of recolored) {
                drawn.setColor(slot, 0.5, 0.5, 0.5, 0.2);
            }
            scene.render();

            assert.deepStrictEqual(
                slots.map((slot) => slotOf(drawn, slot)),
                placed,
                "every slot stays as placed",
            );
            assert.deepStrictEqual(
                sent,
                recolored.map(() => ({ kind: "color", count: 1 })),
                "one color row each",
            );
            assert.deepStrictEqual(drawn.colorOf(recolored[0]), [0.5, 0.5, 0.5, Math.fround(0.2)].map(Math.fround));

            sent.length = 0;
            for (const slot of recolored) {
                drawn.setColor(slot, 0.5, 0.5, 0.5, 0.2);
            }
            scene.render();
            assert.deepStrictEqual(sent, [], "the same color again writes nothing");
        });

        /**
         * Curved edges at 10,000 nodes held 1,147 MB where they held 996 before per-slot colors and hidden flags:
         * 20 bytes a slot for arrays that, with every edge in the batch's color and none hidden, hold nothing.
         */
        test("a batch keeps per-slot colors and hidden flags only once a slot needs them", () => {
            const drawn = joined();
            const held = (): { colors: number; hidden: number } => {
                const fields = drawn as unknown as { colors: Float32Array | null; hidden: Float32Array | null };
                return { colors: fields.colors?.length ?? 0, hidden: fields.hidden?.length ?? 0 };
            };
            const slots = Array.from({ length: 100 }, (_, i) => {
                const slot = drawn.acquire();
                drawn.place(slot, new Vector3(i, 0, 0), new Vector3(i, 1, 0));
                return slot;
            });
            const blue = [0x33, 0x66, 0x99].map((byte) => byte / 255);
            drawn.setColor(slots[0], blue[0], blue[1], blue[2], 1);
            drawn.copyColor(slots[1], slots[0]);
            drawn.release(slots[2]);
            assert.isFalse(drawn.unpark(slots[3]), "a shown slot has nothing to put back");
            scene.render();
            assert.deepEqual(held(), { colors: 0, hidden: 0 }, "every slot in the default and shown: nothing held");
            assert.deepStrictEqual(drawn.colorOf(slots[4]), [...blue.map(Math.fround), 1]);

            drawn.setColor(slots[5], 1, 0, 0, 1);
            drawn.park(slots[6]);
            const capacity = 128;
            assert.deepEqual(held(), { colors: capacity * 4, hidden: capacity }, "one row and one flag a slot");
            assert.deepStrictEqual(drawn.colorOf(slots[5]), [1, 0, 0, 1]);
            assert.deepStrictEqual(drawn.colorOf(slots[4]), [...blue.map(Math.fround), 1], "the rest keep the default");
            assert.isTrue(drawn.isParked(slots[6]));
            assert.isFalse(drawn.isParked(slots[7]));
        });

        test("a batch is drawn in the transparent pass exactly while a slot in it is translucent", () => {
            const drawn = joined();
            const first = drawn.acquire();
            const second = drawn.acquire();
            assert.strictEqual(drawn.mesh.visibility, 1, "opaque slots: the opaque pass");

            drawn.setColor(first, 1, 0, 0, 0.3);
            drawn.setColor(second, 1, 0, 0, 0.3);
            assert.isBelow(drawn.mesh.visibility, 1, "a translucent slot: the transparent pass");

            drawn.setColor(first, 1, 0, 0, 1);
            assert.isBelow(drawn.mesh.visibility, 1, "while one is left");
            drawn.release(second);
            assert.strictEqual(drawn.mesh.visibility, 1, "a released slot counts for nothing");
            assert.strictEqual(drawn.acquire(), second, "taken again");
            assert.strictEqual(drawn.mesh.visibility, 1, "in the batch's own color");
        });

        test("a slot placed while hidden is drawn again, and no longer parked", () => {
            const drawn = joined();
            const slot = drawn.acquire();
            drawn.place(slot, new Vector3(0, 0, 0), new Vector3(3, 4, 0));
            drawn.park(slot);
            drawn.place(slot, new Vector3(0, 0, 0), new Vector3(6, 8, 0));

            assert.isFalse(drawn.isParked(slot));
            assert.strictEqual(drawn.lengthOf(slot), 10);
            assert.isFalse(drawn.unpark(slot));
        });

        /**
         * A time window that jumps hides and shows tens of thousands of edges a frame. The work per
         * edge is one flag: no slot float written and one float uploaded (issue #6025).
         */
        test("hiding n edges writes no slot and uploads n flags", async () => {
            const collapses = vi.spyOn(EdgeLineBatch.prototype as unknown as { collapse: () => void }, "collapse");
            const sent: number[] = [];
            const upload = Buffer.prototype.updateDirectly;
            await assertScalesLinearly(
                (n) => {
                    const drawn = joined();
                    const slots = Array.from({ length: n }, (_, i) => {
                        const slot = drawn.acquire();
                        drawn.place(slot, new Vector3(i, 0, 0), new Vector3(i + 1, 0, 0));
                        return slot;
                    });
                    scene.render();
                    collapses.mockClear();
                    sent.length = 0;
                    const spy = vi.spyOn(Buffer.prototype, "updateDirectly").mockImplementation(function (
                        this: Buffer,
                        ...args
                    ) {
                        sent.push((args[2] ?? 0) * this.byteStride);
                        upload.apply(this, args);
                    });
                    for (const slot of slots) {
                        drawn.park(slot);
                    }

                    scene.render();
                    spy.mockRestore();
                    assert.strictEqual(collapses.mock.calls.length, 0, "no slot is zeroed");
                    const bytes = sent.reduce((sum, b) => sum + b, 0);
                    assert.strictEqual(bytes, n * 4, "one float a slot");
                    return bytes;
                },
                { sizes: [250, 1000], counter: "bytes uploaded" },
            );
        });

        /**
         * Placing every bent edge of a settling layout is the hot path. The work is one slot write
         * per piece; a cost per edge that grew with the batch (an upload per edge, a search of the
         * slots) shows up as the square.
         */
        test("placing n bent edges writes n runs of slots and uploads once", async () => {
            const writes = vi.spyOn(EdgeLineBatch.prototype as unknown as { writeFlat: () => void }, "writeFlat");
            const update = vi.spyOn(Buffer.prototype, "updateDirectly");
            await assertScalesLinearly(
                (n) => {
                    writes.mockClear();
                    update.mockClear();
                    const drawn = joined();
                    const runs = Array.from({ length: n }, () => [drawn.acquire(), drawn.acquire(), drawn.acquire()]);
                    for (const [i, run] of runs.entries()) {
                        drawn.placeRun(run, [i, 0, 0, i + 1, 0, 0, i + 1, 1, 0, i + 2, 1, 0]);
                    }

                    scene.render();
                    assert.strictEqual(update.mock.calls.length, 1, "one upload for the frame");
                    return writes.mock.calls.length + update.mock.calls.length;
                },
                { sizes: [250, 1000], counter: "slot writes and uploads" },
            );
        });
    });

    describe("widened lines (a shader or a taper)", () => {
        afterEach(() => {
            vi.restoreAllMocks();
        });

        function widened(): EdgeLineBatch {
            const mesh = CustomLineRenderer.createJoinedLineMesh(
                { width: 0.2, color: "#336699", worldWidth: true, widened: true },
                scene,
            );
            return new EdgeLineBatch(mesh, scene);
        }

        test("a widened slot carries the whole edge's length beside the plain slot's floats", () => {
            const drawn = widened();
            const slots = [drawn.acquire(), drawn.acquire()];
            drawn.placeRun(slots, [0, 0, 0, 3, 0, 0, 3, 4, 0]);
            const data = (drawn as unknown as { slots: Float32Array }).slots;

            assert.isTrue(drawn.widened);
            const total = JOIN_FLOATS_PER_PIECE;
            assert.strictEqual(data[total], 7, "the first piece knows the edge is 7 long");
            assert.strictEqual(data[WIDENED_FLOATS_PER_PIECE + total], 7, "and so does the second");
            assert.isNotNull(drawn.mesh.getVertexBuffer("runTotal"));
            assert.isNotNull(drawn.mesh.getVertexBuffer("edgeMeta"), "the static values are instanced attributes");
        });

        test("static values upload with the next frame and not again when the edge only moves", () => {
            const drawn = widened();
            const slot = drawn.acquire();
            drawn.place(slot, new Vector3(0, 0, 0), new Vector3(1, 0, 0));
            const values = Float32Array.from({ length: 20 }, (_, i) => i);
            drawn.writeStatic(slot, values);
            const uploaded: number[] = [];
            vi.spyOn(Buffer.prototype, "updateDirectly").mockImplementation(function (this: Buffer, data) {
                uploaded.push((data as Float32Array).length);
            });

            scene.render();
            assert.lengthOf(uploaded, 2, "the frame uploads the positions and the static values");
            assert.deepEqual([...(drawn.staticOf(slot) ?? [])], [...values]);

            uploaded.length = 0;
            drawn.place(slot, new Vector3(0, 0, 0), new Vector3(5, 0, 0));
            scene.render();
            assert.lengthOf(uploaded, 1, "a moved edge uploads its positions only");
        });

        /**
         * 10,000 PLAIN EDGES UPLOAD THE SAME BYTES PER FRAME AS BEFORE (design/rendering/
         * shader-styles.md, package E5). A plain line batch must not grow a float or a buffer for
         * the shaders other batches draw: its slot stays fourteen floats and a frame uploads one
         * buffer of them.
         */
        test("10,000 plain edges upload fourteen floats a slot in one buffer, as before", () => {
            const drawn = joined();
            const uploaded: number[] = [];
            vi.spyOn(Buffer.prototype, "updateDirectly").mockImplementation(function (this: Buffer, _data, _at, count) {
                uploaded.push((count ?? 0) * this.byteStride);
            });
            for (let i = 0; i < 10_000; i++) {
                drawn.place(drawn.acquire(), new Vector3(i, 0, 0), new Vector3(i, 1, 0));
            }

            drawn.writeStatic(0, new Float32Array(20));
            scene.render();
            assert.isFalse(drawn.widened);
            assert.isNull(drawn.staticOf(0), "a plain batch keeps no static values");
            assert.notExists(drawn.mesh.getVertexBuffer("runTotal"));
            assert.lengthOf(uploaded, 1, "one buffer a frame");
            // The slots double from 32, so 10,000 edges sit in 16,384 slots; only the 10,000 go up.
            assert.strictEqual(uploaded[0], 10_000 * JOIN_FLOATS_PER_PIECE * 4);
        });

        function joined(): EdgeLineBatch {
            return new EdgeLineBatch(
                CustomLineRenderer.createJoinedLineMesh({ width: 0.2, color: "#336699", worldWidth: true }, scene),
                scene,
            );
        }
    });
});
