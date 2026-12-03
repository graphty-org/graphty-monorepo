/**
 * The drawn ring (design/rendering/row-renderer.md 4.5; `GpuLayoutSimulation.setDrawn`): a renderer on the same
 * device reads the layout's positions from here instead of uploading them. Every batch ends with `to-drawn`, which
 * writes `(scene - center) * scale + target` (z = 0 in 2D) into the batch's own slot of the ring, a stride-4 buffer
 * per batch in flight, so the slot of a landed batch is not written again until `slots` more batches were submitted.
 * Rows in the skip mask and the w lane are the owner's: `to-drawn` never writes them, the owner does.
 */

import { type DispatchPlan, plan1d, planGridStride } from "../kernel/dispatch.js";
import { type BoundKernel, type Kernel } from "../kernel/kernel.js";
import { type WgslModuleSpec } from "../kernel/wgsl.js";
import { DRAWN_PARAMS, ENVELOPE_PARAMS, kernelSpec } from "../kernels.js";
import { type DrawnTransform } from "../types/layout.js";
import { type Binding } from "../types/memory.js";
import { type ModelResources } from "./force-simulation.js";
import { type LeaseBox, leaseOf } from "./repulsion-grid.js";

/** One batch's slot: its buffer and its bind group. */
interface Slot {
    readonly binding: Binding;
    readonly bound: BoundKernel;
    /** This slot's own transform and skip mask, written when a batch is recorded into it. */
    readonly params: Binding;
    readonly skip: Binding;
    /** Rows the owner wrote since this slot's last batch, written again before its next one. */
    readonly pending: Set<number>;
}

/** What one batch's slot holds once it lands: the buffer and the transform it was sent with (a fitted one resolves at landing). */
export interface DrawnRecord {
    readonly buffer: GPUBuffer;
    readonly transform: DrawnTransform;
    /** The batch's envelope, {@link ENVELOPE_BYTES} bytes: the buffer the owner reads back with the slot. */
    readonly envelope: GPUBuffer;
}

/**
 * Bytes of the envelope a batch writes, one vec4f each: sum and count, min, max, the furthest squared distance, then
 * the mean and furthest distance `to-drawn` fits with, and the center and scale it drew with when fitting.
 */
export const ENVELOPE_BYTES = 96;

/** The `envelope` kernel's four dispatches (see its body), each with its own params and plan. */
interface EnvelopeStep {
    readonly bound: BoundKernel;
    readonly plan: DispatchPlan;
}

/** The compiled `to-drawn` kernel and one slot per batch in flight. */
export class DrawnStage {
    private readonly kernel: Kernel;
    private readonly envelopeKernel: Kernel;
    private readonly envelopeSteps: EnvelopeStep[];
    private readonly envelopeBuffer: GPUBuffer;
    private readonly box: LeaseBox;
    private readonly slots: Slot[];
    private skipWords: Uint32Array<ArrayBuffer>;
    private paramsBytes = new ArrayBuffer(DRAWN_PARAMS.byteLength);
    private current: DrawnTransform = { center: [0, 0, 0], scale: 1, target: [0, 0, 0] };
    private readonly plan: ReturnType<typeof plan1d>;
    private readonly device: GPUDevice;
    private readonly n: number;
    private readonly dim: 2 | 3;
    private next = 0;

    /**
     * Leases the skip mask, the params and the slots, and binds one group per slot.
     * @param resources - the simulation's resources
     * @param box - the lease
     * @param kernel - the compiled kernel
     * @param envelope - the compiled `envelope` kernel
     * @param count - how many slots
     */
    private constructor(resources: ModelResources, box: LeaseBox, kernel: Kernel, envelope: Kernel, count: number) {
        const { n, dim, device, caps } = resources;
        const lease = leaseOf(box);
        const storage = (bytes: number, label: string): Binding => ({
            buffer: lease.storage(bytes, label),
            offset: 0,
            size: bytes,
            window: null,
        });
        this.kernel = kernel;
        this.box = box;
        this.device = device;
        this.n = n;
        this.dim = dim;
        this.plan = plan1d(n, kernel.workgroupSize, caps);
        const skipBytes = 4 * Math.max(1, Math.ceil(n / 32));
        this.skipWords = new Uint32Array(skipBytes / 4);
        const scene = resources.buffer("scenePositions");
        const env = storage(ENVELOPE_BYTES, "drawn/envelope");
        this.envelopeBuffer = env.buffer;
        this.slots = [];
        for (let i = 0; i < count; i++) {
            const binding = storage(16 * Math.max(1, n), `drawn/slot${i}`);
            // A batch's commands are recorded across awaits, so a transform or a mask set before its submit
            // would reach a shared uniform the batch already chose against: each slot has its own.
            const skip = storage(skipBytes, `drawn/skip${i}`);
            const params: Binding = {
                buffer: lease.uniform(DRAWN_PARAMS.byteLength, `drawn/params${i}`),
                offset: 0,
                size: DRAWN_PARAMS.byteLength,
                window: null,
            };
            this.slots.push({
                binding,
                bound: kernel.bind({ scene, skip, drawn: binding, env, P: params }),
                params,
                skip,
                pending: new Set(),
            });
        }
        this.transform(this.current);
        // ONE ENVELOPE A BATCH, measured after its last iteration: the owner fits the next transform from these bytes
        // instead of walking every row (issue #8801), and a fitted batch draws with it (issue #9665). Its buffer is read
        // back before the next batch writes it.
        this.envelopeKernel = envelope;
        const stride = planGridStride(n, envelope.workgroupSize, caps);
        const one: DispatchPlan = { x: 1, y: 1, z: 1, items: envelope.workgroupSize, stride: null };
        const partials = storage(48 * stride.x, "drawn/envelope-partials");
        this.envelopeSteps = [stride, one, stride, one].map((plan, mode) => {
            const params: Binding = {
                buffer: lease.uniform(ENVELOPE_PARAMS.byteLength, `drawn/envelope-params${mode}`),
                offset: 0,
                size: ENVELOPE_PARAMS.byteLength,
                window: null,
            };
            const bytes = new ArrayBuffer(ENVELOPE_PARAMS.byteLength);
            ENVELOPE_PARAMS.write(new DataView(bytes), { n, mode, groups: stride.x, pad0: 0 });
            device.queue.writeBuffer(params.buffer, 0, bytes);
            return { bound: envelope.bind({ scene, partials, env, P: params }), plan };
        });
    }

    /**
     * The stage's two specs, to-drawn then envelope (for warm()).
     * @returns the specs
     */
    static specs(): readonly [WgslModuleSpec, WgslModuleSpec] {
        return [kernelSpec("to-drawn"), kernelSpec("envelope")];
    }

    /**
     * Compiles the kernel and leases the ring.
     * @param resources - the simulation's resources (n > 0)
     * @param count - how many slots
     * @returns the stage
     */
    static async create(resources: ModelResources, count: number): Promise<DrawnStage> {
        const box: LeaseBox = { lease: resources.pool.lease() };
        try {
            const [drawnSpec, envelopeSpec] = DrawnStage.specs();
            const kernel = await resources.pipelines.kernel(drawnSpec);
            const envelope = await resources.pipelines.kernel(envelopeSpec);
            return new DrawnStage(resources, box, kernel, envelope, count);
        } catch (error) {
            leaseOf(box).release();
            throw error;
        }
    }

    /**
     * Writes the transform the next batches apply; a queue write, so it lands before the next submit.
     * @param t - the transform
     */
    transform(t: DrawnTransform): void {
        this.current = t;
        const bytes = new ArrayBuffer(DRAWN_PARAMS.byteLength);
        DRAWN_PARAMS.write(new DataView(bytes), {
            n: this.n,
            dim: this.dim,
            scale: t.scale,
            fit: t.fit !== undefined && t.fit > 0 ? t.fit : 0,
            cx: t.center[0],
            cy: t.center[1],
            cz: t.center[2],
            pad1: 0,
            tx: t.target[0],
            ty: t.target[1],
            tz: t.target[2],
            pad2: 0,
        });
        this.paramsBytes = bytes;
    }

    /**
     * Uploads the rows `to-drawn` leaves alone.
     * @param mask - one bit per row
     */
    setSkip(mask: Uint32Array): void {
        const copy = new Uint32Array(this.skipWords.length);
        copy.set(mask.subarray(0, Math.min(mask.length, copy.length)));
        this.skipWords = copy;
    }

    /**
     * Writes stride-4 rows into every slot, starting at `row`: one queue write a slot, however many rows.
     * @param row - the first row
     * @param values - x, y, z and w per row
     * @param owner - true for rows the owner wrote, which each slot writes again before its next batch; false for
     * the seed of a ring no batch has run in
     */
    write(row: number, values: Float32Array<ArrayBuffer>, owner = true): void {
        const count = values.length / 4;
        for (const slot of this.slots) {
            this.device.queue.writeBuffer(slot.binding.buffer, 16 * row, values);
            for (let i = 0; owner && i < count; i++) {
                slot.pending.add(row + i);
            }
        }
    }

    /**
     * Records `to-drawn` into the next slot, in a pass of its own.
     * @param encoder - a pass opened for it
     * @param rows - the owner's stride-4 rows, for the rows written since this slot's last batch
     * @returns the slot's buffer and the transform the batch draws with
     */
    record(encoder: GPUComputePassEncoder, rows: Float32Array<ArrayBuffer>): DrawnRecord {
        const slot = this.slots[this.next];
        this.next = (this.next + 1) % this.slots.length;
        const { queue } = this.device;
        queue.writeBuffer(slot.params.buffer, 0, this.paramsBytes);
        queue.writeBuffer(slot.skip.buffer, 0, this.skipWords);
        // a row the owner wrote while an earlier batch in this slot was still to run, which drew over it: one queue
        // write a run of consecutive rows (a layer shown at 10,000 rows was 10,000 writes a slot, issue #10323)
        const pending = Array.from(slot.pending).sort((a, b) => a - b);
        slot.pending.clear();
        for (let i = 0; i < pending.length;) {
            const first = pending[i];
            let end = i + 1;
            while (end < pending.length && pending[end] === first + (end - i)) {
                end++;
            }
            queue.writeBuffer(slot.binding.buffer, 16 * first, rows, 4 * first, 4 * (end - i));
            i = end;
        }
        // measured first, so a fitted batch draws about its own rows
        for (const step of this.envelopeSteps) {
            this.envelopeKernel.dispatch(encoder, step.bound, step.plan, [0]);
        }
        this.kernel.dispatch(encoder, slot.bound, this.plan, [0]);
        return { buffer: slot.binding.buffer, transform: this.current, envelope: this.envelopeBuffer };
    }

    /** Releases the lease and drops the bind groups; idempotent. */
    dispose(): void {
        if (this.box.lease !== null) {
            this.box.lease.release();
            this.box.lease = null;
        }
        this.kernel.invalidate();
        this.envelopeKernel.invalidate();
    }
}
