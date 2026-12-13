/**
 * The shared layout state machine: the buffers every model shares (positions, scenePositions, fixed,
 * partials, state + trace), the in-flight batches and their readbacks, the settle window, the fixed mask and the
 * setPosition override list, the trace and the batch driver; consumes a ForceModel by composition (the
 * per-model kernel sequence, buffers, overrides, per-iteration params, controller hooks and stats decoding).
 * Positions are layout units on the device and scene units in the owner's array: load() repacks
 * (scene - center) / scale into vec4f with the mass in .w; the model's toScene stage, recorded once per batch
 * on the last iteration, writes p * scale + center back into scenePositions.
 */

import { type F32, type GraphSnapshot, makeMask, maskTest, type NodeMask, type U32 } from "@graphty/graph-format";

import {
    FA2_DEFAULTS,
    FA2_FLAG_FIRST,
    MAX_1D_ITEMS,
    MAX_ITERATIONS_PER_STEP,
    NO_CLUSTER,
    PARTIAL_BYTES,
    STATE_HEADER_BYTES,
    UNIFORM_SLOT_BYTES,
} from "../constants.js";
import { type GpuContext } from "../context.js";
import { BufferUsage } from "../device/webgpu-constants.js";
import { hasErrorCode, WebGpuGraphError } from "../errors.js";
import { CommandBatch, type ReadbackRequest, type SubmittedBatch } from "../kernel/batch.js";
import { type PipelineCache } from "../kernel/pipeline-cache.js";
import { type PassTiming } from "../kernel/profiler.js";
import { type UniformBlock, type UniformFieldType, type UniformValues } from "../kernel/struct-block.js";
import { UniformRing } from "../kernel/uniform-ring.js";
import { type WgslModuleSpec } from "../kernel/wgsl.js";
import { graphOverrides } from "../kernels.js";
import { type BufferPool } from "../memory/buffer-pool.js";
import { type ArrayBinding, type CoreBinding } from "../memory/residency.js";
import { type DegreeTiers, degreeTiersOf } from "../primitives/core-shape.js";
import { assertDeviceComputes } from "../primitives/verify.js";
import { type PlanCaps } from "../types/context.js";
import {
    type DrawnOutput,
    type DrawnTransform,
    type GpuLayoutSimulation,
    type LandedEnvelope,
    type LayoutStatsBase,
    type ResolvedLayoutTuning,
    type RunOptions,
} from "../types/layout.js";
import { type Binding } from "../types/memory.js";
import {
    type ClusterOptions,
    type CollisionOptions,
    type CommonLayoutOptions,
    type SimulationOptions,
} from "../types/options.js";
import { ClusterStage } from "./clusters.js";
import { CollisionStage, type CollisionUpdate } from "./collision.js";
import { type DrawnRecord, DrawnStage, ENVELOPE_BYTES } from "./drawn.js";
import { type ResolvedWeights } from "./inputs.js";
import { attractionTierSpecs } from "./model-common.js";
import { seedPositions } from "./seed.js";

// ============================================================ the model hook interface

/** A model-owned buffer beyond the shared set (oldForce, velocity, the grid tier's). */
export interface BufferSpec {
    readonly name: string;
    readonly byteLength: number;
    readonly usage: number;
    readonly zero: boolean;
}

/** Host writes into the state header collected between submits (onLoad / onReheat / onSetParams). */
export interface StateWriter {
    /** Queues a field write (flushed by one writeBuffer before the next submit; also applied to the host shadow immediately). */
    set(field: string, value: number | readonly number[]): void;
    /** The host shadow of a field (last known value). */
    get(field: string): number | readonly number[];
}

/** What a model gets at bind time (after load() / a resize): the graph, the shared and model buffers, the ring, the cache. */
export interface ModelResources {
    readonly device: GPUDevice;
    readonly caps: PlanCaps;
    readonly pipelines: PipelineCache;
    readonly core: CoreBinding;
    /**
     * The degree tiers of the snapshot's degreeOrder view (the perm binding and the CPU-side segment offsets
     * [0, hiEnd, midEnd, lowEnd, n]), or null when no row has degree >= 32 -- then every K2 dispatch is the
     * thread-per-row TIER 0 over node indices, and the rowPtr dummy is bound with USE_PERM false.
     * `tiers?.perm ?? null` is the one source of the permutation binding.
     */
    readonly tiers: DegreeTiers | null;
    /**
     * The RESOLVED weights binding (model.inputs(): source "arcs" -> core.weights (null on an unweighted snapshot),
     * "column" -> the registered ArrayBinding's binding, "none" -> null); group 0 is built as
     * graphBindings(core, tiers?.perm ?? null, weights) (3.10).
     */
    readonly weights: Binding | null;
    readonly n: number;
    readonly dim: 2 | 3;
    readonly tier: "exact" | "grid";
    readonly ring: UniformRing;
    /** The context's buffer pool (the grid stage's lease of sort scratch draws on it). */
    readonly pool: BufferPool;
    /** A shared or model-owned buffer by name: "positions", "scenePositions", "fixed", "partials", "state", "trace", plus every BufferSpec name. */
    buffer(name: string): Binding;
}

/** The per-load inputs a model resolves from the snapshot and its options (mass into the `.w` lane; weights into the group-0 slot). */
export interface ModelInputs {
    readonly mass: F32;
    readonly weights: ResolvedWeights;
    /** A mask to apply at load (the FR `fixed` option); validated against `ceil(n / 32)` words; absent / null leaves the words as they are (kept on a same-size reload, cleared on a resize). */
    readonly fixed?: NodeMask | null | undefined;
}

/**
 * What one force model supplies to the shared simulation: kind, buffers, overrides, paramsFor, recordIteration,
 * onLoad, onReheat, onSetParams and readStats, plus `stages` (the kernel stage names for
 * debugRunStages / inspect); `params` (the model's uniform block, which must declare the shared
 * field names n, dim, flags, iterationIndex, seed, scale, center, settleThreshold, so the simulation can write
 * them); `state` and `trace` (the model's generated Fa2State / Fa2Trace blocks, so the simulation allocates,
 * initializes and decodes the state buffer through the model's own layouts); `specs` (the module specs of an
 * override set, for warm() and the compile matrix); `bind` (the model compiles and binds after load(), when the
 * buffers exist); `inputs` (mass and weight resolution need the model's option names -- nodeMass / weight are
 * ForceAtlas2Options, not CommonLayoutOptions -- so the simulation calls it at load() and derives USE_PERM /
 * HAS_WEIGHTS from ModelResources); and the optional `upTo` argument of `recordIteration` (truncates the
 * sequence after a stage, for debugRunStages / inspect). The state block must declare centroid,
 * min, max (vec4f), rmsRadius, radius, meanDisplacement (f32), iteration, settledCount (u32) and fit in
 * STATE_HEADER_BYTES; the params block must declare the eight shared names with center a vec4f and fit in
 * UNIFORM_SLOT_BYTES. paramsFor receives the GLOBAL iteration index; the shared fields win.
 * recordIteration with `upTo` undefined records EVERY stage (toScene included); `upTo = <stage>`
 * stops after that stage.
 */
export interface ForceModel<Options, Stats extends LayoutStatsBase> {
    readonly kind: "forceatlas2" | "fruchtermanReingold" | "springElectrical";
    readonly stages: readonly string[];
    /** Recorded after every attraction, in its pass, on either tier: the cluster force, or null. */
    afterAttraction?: ((pass: GPUComputePassEncoder, offset: number) => void) | null;
    /** Recorded after every integrate, in its pass, on either tier: the collision force, or null. */
    afterIntegrate?: ((pass: GPUComputePassEncoder) => void) | null;
    readonly params: UniformBlock;
    readonly state: UniformBlock;
    readonly trace: UniformBlock;
    buffers(n: number, dim: 2 | 3): readonly BufferSpec[];
    /** Called at load() before the upload: FA2 = { mass: resolveNodeMass(s, nodeMass), weights: resolveWeights(s, weight) }. */
    inputs(s: GraphSnapshot, options: Options): ModelInputs;
    /** The model's OWN override set; the simulation merges USE_PERM / HAS_WEIGHTS from graphOverrides(core, perm, resources.weights) before specs() / bind(). */
    overrides(options: Options): Readonly<Record<string, number | boolean>>;
    specs(overrides: Readonly<Record<string, number | boolean>>, subgroups: boolean): readonly WgslModuleSpec[];
    bind(resources: ModelResources, overrides: Readonly<Record<string, number | boolean>>): Promise<void>;
    /** `live` is n less the inert rows (setInert): what a model that sizes a constant by the node count reads. */
    paramsFor(iteration: number, options: Options, live?: number): UniformValues;
    recordIteration(batch: CommandBatch, slot: number, tier: "exact" | "grid", upTo?: string): void;
    onLoad(state: StateWriter): void;
    onReheat(state: StateWriter): void;
    onSetParams(patch: Partial<Options>, state: StateWriter): void;
    readStats(state: DataView, trace: DataView): Stats;
    /** Releases what the model holds outside the simulation's buffers (the grid stage's lease); called by dispose() once every in-flight batch has settled. */
    dispose?(): void;
}

// ============================================================ module-private helpers

/** The shared params fields (name, width) every model params block must declare. */
const SHARED_PARAM_FIELDS: readonly (readonly [string, number])[] = [
    ["n", 1],
    ["dim", 1],
    ["flags", 1],
    ["iterationIndex", 1],
    ["seed", 1],
    ["scale", 1],
    ["center", 4],
    ["settleThreshold", 1],
];

/** The state fields (name, width) the simulation writes at load() and reads after every batch. */
const SHARED_STATE_FIELDS: readonly (readonly [string, number])[] = [
    ["centroid", 4],
    ["min", 4],
    ["max", 4],
    ["rmsRadius", 1],
    ["radius", 1],
    ["meanDisplacement", 1],
    ["iteration", 1],
    ["settledCount", 1],
];

/** The names of the shared buffers a BufferSpec may not reuse. */
const SHARED_BUFFER_NAMES: ReadonlySet<string> = new Set([
    "positions",
    "scenePositions",
    "fixed",
    "partials",
    "state",
    "trace",
]);

/** The buffers inspect() returns as Uint32Array: the mask, the trace records and the grid tier's index / count arrays. */
const U32_BUFFER_NAMES: ReadonlySet<string> = new Set([
    "fixed",
    "trace",
    "cellKey",
    "cellVal",
    "sortedKey",
    "sortedIdx",
    "cellHist",
    "cellStart",
    "hubList",
    "hubCounters",
]);

/** The per-batch epilogue stage: iterations 0..k-2 stop after the stage that precedes it. */
const EPILOGUE_STAGE = "toScene";

let simulationCounter = 0;

/**
 * An E_INVALID_ARGUMENT with the documented details shape.
 * @param argument - the argument name
 * @param value - the offending value
 * @param expected - what was expected
 * @param message - the message
 * @returns the error
 */
function invalidArgument(argument: string, value: unknown, expected: unknown, message: string): WebGpuGraphError {
    return new WebGpuGraphError("E_INVALID_ARGUMENT", message, { argument, value, expected });
}

/**
 * The E_DISPOSED of a simulation.
 * @param label - the simulation label
 * @returns the error
 */
function disposedError(label: string): WebGpuGraphError {
    return new WebGpuGraphError("E_DISPOSED", `${label} is disposed`, { label });
}

/**
 * Coerces a caught value to an Error for Promise rejections.
 * @param err - the caught value
 * @returns the value when it is an Error, else a wrapping Error
 */
function asError(err: unknown): Error {
    if (err instanceof Error) {
        return err;
    }
    return new Error(typeof err === "string" ? err : "unknown error");
}

/**
 * Reads a field of an option record the generic type does not name (maxIter, iterations, nodeSize).
 * @param record - the options or patch
 * @param key - the field name
 * @returns the value, or undefined
 */
function optionField(record: object, key: string): unknown {
    return (record as Record<string, unknown>)[key];
}

/**
 * The number of scalars of a uniform field type.
 * @param type - the field type
 * @returns 1, 2 or 4
 */
function fieldWidth(type: UniformFieldType): number {
    switch (type) {
        case "u32":
        case "i32":
        case "f32":
            return 1;
        case "vec2f":
        case "vec2u":
            return 2;
        case "vec4f":
        case "vec4u":
            return 4;
        default:
            throw invalidArgument("type", type, "a UniformFieldType", "unknown uniform field type");
    }
}

/**
 * The type of a block field, or null when the block does not declare it.
 * @param block - the block
 * @param field - the field name
 * @returns the type or null
 */
function fieldTypeOrNull(block: UniformBlock, field: string): UniformFieldType | null {
    for (const [name, type] of block.fields) {
        if (name === field) {
            return type;
        }
    }
    return null;
}

/**
 * The type of a block field.
 * @param block - the block
 * @param field - the field name
 * @returns the type; E_INVALID_ARGUMENT when the block does not declare the field
 */
function fieldTypeOf(block: UniformBlock, field: string): UniformFieldType {
    const type = fieldTypeOrNull(block, field);
    if (type === null) {
        throw invalidArgument(
            "field",
            field,
            block.fields.map((f) => f[0]),
            `block ${block.name} has no field ${field}`,
        );
    }
    return type;
}

/**
 * Asserts a block declares every (name, width) pair.
 * @param block - the block
 * @param required - the required fields
 * @param what - "model.params" or "model.state", for the error
 */
function requireFields(block: UniformBlock, required: readonly (readonly [string, number])[], what: string): void {
    for (const [field, width] of required) {
        const type = fieldTypeOrNull(block, field);
        if (type === null) {
            throw invalidArgument(
                what,
                field,
                required.map((r) => r[0]),
                `${what} block ${block.name} must declare ${field}`,
            );
        }
        if (fieldWidth(type) !== width) {
            throw invalidArgument(
                what,
                field,
                `a field of width ${width}`,
                `${what}.${field} must have width ${width}`,
            );
        }
    }
}

/**
 * A stable string of an override record, for the law-change comparison of setParams.
 * @param record - the overrides
 * @returns the JSON of the sorted entries
 */
function stableKey(record: Readonly<Record<string, number | boolean>>): string {
    return JSON.stringify(
        Object.keys(record)
            .sort()
            .map((k) => [k, record[k]]),
    );
}

/**
 * The stats record with msPerIteration filled by the simulation.
 * @param stats - the model's record
 * @param msPerIteration - the measured value
 * @returns the record
 */
function withMs<S extends LayoutStatsBase>(stats: S, msPerIteration: number | null): S {
    return { ...stats, msPerIteration };
}

/**
 * True for a SharedArrayBuffer (the package never writes into one).
 * @param buffer - the backing buffer
 * @returns true when shared
 */
function isSharedBuffer(buffer: ArrayBufferLike): boolean {
    return typeof SharedArrayBuffer !== "undefined" && buffer instanceof SharedArrayBuffer;
}

/**
 * The validated scale of an option record (FA2_DEFAULTS.scale when absent).
 * @param options - the options
 * @returns the scale
 */
function scaleOf(options: CommonLayoutOptions): number {
    const scale = options.scale ?? FA2_DEFAULTS.scale;
    if (!Number.isFinite(scale) || scale <= 0) {
        throw invalidArgument("scale", scale, "a finite number > 0", `scale must be a finite number > 0, got ${scale}`);
    }
    return scale;
}

/**
 * The validated center of an option record (missing components are 0).
 * @param options - the options
 * @returns [x, y, z]
 */
function centerOf(options: CommonLayoutOptions): [number, number, number] {
    const out: [number, number, number] = [0, 0, 0];
    const { center } = options;
    if (center === undefined) {
        return out;
    }
    for (let axis = 0; axis < 3 && axis < center.length; axis++) {
        const v = center[axis];
        if (!Number.isFinite(v)) {
            throw invalidArgument("center", v, "finite components", `center[${axis}] is not finite`);
        }
        out[axis] = v;
    }
    return out;
}

/**
 * The repulsion tier of a node count under a tuning (`"auto"` decides by `n` alone). Exported
 * so a model's `buffers(n, dim)` decides the tier by the same rule `load()` applies.
 * @param tuning - the resolved tuning
 * @param n - the node count
 * @returns "exact" or "grid"
 */
export function tierFor(tuning: ResolvedLayoutTuning, n: number): "exact" | "grid" {
    if (tuning.repulsion === "exact") {
        return "exact";
    }
    if (tuning.repulsion === "grid") {
        return "grid";
    }
    return n <= tuning.exactMaxNodes ? "exact" : "grid";
}

/**
 * A whole-buffer binding.
 * @param buffer - the buffer
 * @param size - its byte length
 * @returns the binding
 */
function wholeBinding(buffer: GPUBuffer, size: number): Binding {
    return { buffer, offset: 0, size, window: null };
}

/**
 * The host side of the state header: a shadow of every field, a queue of the fields set since
 * the last flush, and the byte image the queued fields are copied from.
 */
class HeaderWriter implements StateWriter {
    private readonly block: UniformBlock;
    private readonly shadow = new Map<string, number | readonly number[]>();
    private readonly queued = new Map<string, number | readonly number[]>();

    /**
     * Creates a writer over a model's state block with every field 0.
     * @param block - the model's state block
     */
    constructor(block: UniformBlock) {
        this.block = block;
        this.reset();
    }

    /**
     * Queues a field write and applies it to the shadow.
     * @param field - the field name (E_INVALID_ARGUMENT when the block lacks it or the width differs)
     * @param value - a number for a scalar field, an array of the vector's width otherwise
     */
    set(field: string, value: number | readonly number[]): void {
        const width = fieldWidth(fieldTypeOf(this.block, field));
        const ok = width === 1 ? typeof value === "number" : typeof value !== "number" && value.length === width;
        if (!ok) {
            throw invalidArgument(
                "value",
                value,
                `a value of width ${width}`,
                `state field ${field} takes a value of width ${width}`,
            );
        }
        this.shadow.set(field, value);
        this.queued.set(field, value);
    }

    /**
     * The host shadow of a field: the last value set, or the last landed header's value.
     * @param field - the field name
     * @returns the value
     */
    get(field: string): number | readonly number[] {
        const value = this.shadow.get(field);
        if (value === undefined) {
            throw invalidArgument(
                "field",
                field,
                this.block.fields.map((f) => f[0]),
                `state block has no field ${field}`,
            );
        }
        return value;
    }

    /** Every field back to 0 and the queue cleared (load()). */
    reset(): void {
        this.shadow.clear();
        this.queued.clear();
        const zero = this.block.read(new DataView(new ArrayBuffer(this.block.byteLength)));
        for (const [name, value] of Object.entries(zero)) {
            this.shadow.set(name, value);
        }
    }

    /**
     * The byte image of the shadow (the block's own writer).
     * @returns block.byteLength bytes
     */
    headerBytes(): ArrayBuffer {
        const bytes = new ArrayBuffer(this.block.byteLength);
        this.block.write(new DataView(bytes), Object.fromEntries(this.shadow));
        return bytes;
    }

    /**
     * Refreshes the shadow from a landed header; a field set since the last flush keeps its queued value.
     * @param view - the landed header
     */
    absorb(view: DataView): void {
        for (const [name, value] of Object.entries(this.block.read(view))) {
            if (!this.queued.has(name)) {
                this.shadow.set(name, value);
            }
        }
    }

    /**
     * The fields set since the last flush; clears the queue.
     * @returns the field names
     */
    takeQueued(): string[] {
        const fields = [...this.queued.keys()];
        this.queued.clear();
        return fields;
    }

    /** Drops the queue (after load() wrote the whole header). */
    clearQueued(): void {
        this.queued.clear();
    }
}

/** One batch from the step() call that created it until its readback settled. */
interface PendingBatch {
    readonly k: number;
    readonly generation: number;
    readonly promise: Promise<void>;
    readonly resolve: () => void;
    readonly reject: (error: Error) => void;
    id: number;
    submitted: SubmittedBatch | null;
    stale: boolean;
    startedAt: number;
    sceneOffset: number;
    stateOffset: number;
    /** Where the drawn slot's rows sit in the readback, or -1 when the batch reads none back. */
    drawnOffset: number;
    /** Where the batch's envelope sits in the readback, or -1 without a drawn ring. */
    envelopeOffset: number;
    /** The spare buffer the readback is copied into, or null before the submit. */
    into: ArrayBuffer | null;
    profile: ReadbackRequest | null;
    /** Whether this batch carried the collision's settling sweeps. */
    sweptCollision: boolean;
    /** The drawn ring slot this batch wrote and the transform it drew with, or null. */
    drawn: DrawnRecord | null;
}

/** How many unused readback buffers a simulation keeps: one per batch in flight at the depth a frame loop reaches. */
const SPARE_READBACKS = 3;

/**
 * The envelope a batch's `envelope` dispatches wrote, decoded from its readback.
 * @param bytes - the batch's readback
 * @param offset - where the envelope sits in it
 * @returns the envelope
 */
function envelopeOf(bytes: ArrayBuffer, offset: number): LandedEnvelope {
    const f = new Float32Array(bytes, offset, ENVELOPE_BYTES / 4);
    return {
        placed: f[3],
        sum: [f[0], f[1], f[2]],
        box: [f[4], f[5], f[6], f[8], f[9], f[10]],
        furthestSquared: f[12],
    };
}

/**
 * The transform a batch drew with: the one it was sent with, or for a fitted one the center and scale `to-drawn`
 * took from the batch's own envelope, as the device wrote them.
 * @param sent - the transform the batch was sent with
 * @param bytes - the batch's readback
 * @param offset - where the envelope sits in it
 * @returns the transform
 */
function drewWith(sent: DrawnTransform, bytes: ArrayBuffer, offset: number): DrawnTransform {
    if (sent.fit === undefined || sent.fit <= 0) {
        return sent;
    }
    const f = new Float32Array(bytes, offset + 80, 4);
    return { center: [f[0], f[1], f[2]], scale: f[3], target: sent.target };
}

/**
 * A pending record whose promise the simulation settles.
 * @param k - iterations of the batch
 * @param generation - the generation at the step() call
 * @returns the record
 */
function createPending(k: number, generation: number): PendingBatch {
    let resolveFn: () => void = () => undefined;
    let rejectFn: (error: Error) => void = () => undefined;
    const promise = new Promise<void>((resolve, reject) => {
        resolveFn = resolve;
        rejectFn = reject;
    });
    return {
        k,
        generation,
        promise,
        resolve: () => {
            resolveFn();
        },
        reject: (error: Error) => {
            rejectFn(error);
        },
        id: 0,
        submitted: null,
        stale: false,
        startedAt: 0,
        sceneOffset: 0,
        drawnOffset: -1,
        envelopeOffset: -1,
        into: null,
        stateOffset: 0,
        profile: null,
        sweptCollision: false,
        drawn: null,
    };
}

/** The simulation's buffers of one load() plus the name -> Binding map the model and inspect() read. */
interface SimulationBuffers {
    readonly positions: GPUBuffer;
    readonly scene: GPUBuffer;
    readonly fixed: GPUBuffer;
    readonly partials: GPUBuffer;
    readonly state: GPUBuffer;
    readonly model: ReadonlyMap<string, { readonly buffer: GPUBuffer; readonly spec: BufferSpec }>;
    readonly bindings: ReadonlyMap<string, Binding>;
    readonly traceRegionBytes: number;
}

/** The registered expanded weight column of the current load (re-expanded only when column.version changed). */
interface WeightsUpload {
    readonly serial: number;
    readonly column: object;
    readonly version: number;
    readonly data: F32;
    readonly upload: ArrayBinding;
}

// ============================================================ the simulation

/**
 * The load checks on the snapshot and the owner's array, in this order: E_SNAPSHOT (directed),
 * E_TOO_LARGE (nodeCount), then the positions array (length, then a SharedArrayBuffer).
 * @param snapshot - the snapshot
 * @param positions - the owner's stride-3 array
 * @param kind - the model's kind (for the error)
 */
function assertLoadable(snapshot: GraphSnapshot, positions: F32, kind: string): void {
    if (snapshot.directed) {
        throw new WebGpuGraphError(
            "E_SNAPSHOT",
            "a layout needs an undirected snapshot: pass toUndirected().snapshot",
            {
                reason: "directed",
                serial: snapshot.serial,
            },
        );
    }
    const n = snapshot.nodeCount;
    if (n > MAX_1D_ITEMS) {
        throw new WebGpuGraphError(
            "E_TOO_LARGE",
            `${n} nodes exceed ${MAX_1D_ITEMS} (the layout kernels have no third partials level)`,
            {
                needed: n,
                limit: MAX_1D_ITEMS,
                path: "partials",
                algorithm: kind,
            },
        );
    }
    if (positions.length !== 3 * n) {
        throw invalidArgument(
            "positions",
            positions.length,
            3 * n,
            `positions has ${positions.length} entries, expected ${3 * n}`,
        );
    }
    if (isSharedBuffer(positions.buffer)) {
        throw invalidArgument(
            "positions",
            "SharedArrayBuffer",
            "an ArrayBuffer-backed Float32Array",
            "positions must not be backed by a SharedArrayBuffer",
        );
    }
}

/**
 * The model's resolved inputs must cover the nodes: one mass per node and, when present, a fixed mask of
 * ceil(n / 32) words or more.
 * @param inputs - the model's inputs
 * @param n - the node count
 */
function assertModelInputs(inputs: ModelInputs, n: number): void {
    if (inputs.mass.length !== n) {
        throw invalidArgument(
            "nodeMass",
            inputs.mass.length,
            n,
            `the model resolved ${inputs.mass.length} masses for ${n} nodes`,
        );
    }
    const fixedWords = Math.ceil(n / 32);
    if (inputs.fixed !== undefined && inputs.fixed !== null && inputs.fixed.length < fixedWords) {
        throw invalidArgument(
            "fixed",
            inputs.fixed.length,
            fixedWords,
            `the model resolved a fixed mask of ${inputs.fixed.length} words, ${fixedWords} needed for ${n} nodes`,
        );
    }
}

/** Each model's law of attraction, the `LAW` the cluster force compiles with. */
const CLUSTER_LAW = { forceatlas2: 0, fruchtermanReingold: 1, springElectrical: 2 } as const;

/**
 * The shared layout state machine: buffers, in-flight batches, readback, settle window, fixed mask,
 * setPosition overrides, trace, batch driver; consumes a ForceModel by composition.
 */
export class ForceSimulation<
    Options extends CommonLayoutOptions & SimulationOptions,
    Stats extends LayoutStatsBase,
> implements GpuLayoutSimulation<Options, Stats> {
    readonly ctx: GpuContext;
    readonly model: ForceModel<Options, Stats>;
    readonly tuning: ResolvedLayoutTuning;
    /**
     * The uniform ring, sized (maxInFlight + 1) x MAX_ITERATIONS_PER_STEP slots at construction (reserve() wraps to 0 when the tail is short, so maxInFlight batches of up to MAX_ITERATIONS_PER_STEP slots
     * plus one wasted tail always fit without a slot being rewritten while a submitted batch still reads it; hence
     * setParams cannot change maxInFlight).
     * @internal
     */
    readonly ring: UniformRing;
    /**
     * Present when ctx.debug.inspect is true: reads back any named buffer (a shared name, a BufferSpec name,
     * "force", "state", "trace") after the last submitted kernel; resolves a Float32Array except for "fixed",
     * "trace" (raw words) which resolve Uint32Array.
     */
    inspect?: (name: string) => Promise<Float32Array | Uint32Array>;
    /**
     * Present when ctx.debug.inspect is true: records ONE iteration truncated after stage `upTo` (a model stage
     * name), submits, awaits it (no readback into positions, no stats update).
     * @internal
     */
    debugRunStages?: (upTo: string) => Promise<void>;

    private readonly resolveOptions: (patch: Partial<Options>, current: Options) => Options;
    private readonly maxInFlight: number;
    private readonly label: string;
    private readonly traceBytes: number;
    private readonly writer: HeaderWriter;
    private readonly overrideList = new Map<number, number>();
    private readonly pending: PendingBatch[] = [];
    private readonly unregisterLost: () => void;
    private optionsValue: Options;
    private stateValue: "created" | "loaded" | "disposed" = "created";
    private generationValue = 0;
    private tierValue: "exact" | "grid";
    private readonly dimValue: 2 | 3;
    private snapshot: GraphSnapshot | null = null;
    private serial: number | null = null;
    private owner: F32 | null = null;
    private n = 0;
    private scale = 1;
    private center: [number, number, number] = [0, 0, 0];
    private buffers: SimulationBuffers | null = null;
    private core: CoreBinding | null = null;
    private resources: ModelResources | null = null;
    private weightsUpload: WeightsUpload | null = null;
    private ready: Promise<void> = Promise.resolve();
    private submitChain: Promise<void> = Promise.resolve();
    private fixedWords: U32 = new Uint32Array(0);
    private fixedDirty = false;
    /** The rows setInert took out of the forces (mass 0 on the device, held still), or null for none. */
    private inertWords: U32 | null = null;
    /** The masses the model resolved at the last load, which a row made live again gets back. */
    private massValues: F32 = new Float32Array(0);
    /** n less the inert rows: the `live` count K1 and K4 divide by. */
    private liveValue = 0;
    /** What setClusters() set, the stage running it once compiled, and whether the upload is behind. */
    private clusters: { readonly communities: Uint32Array<ArrayBuffer>; readonly strength: number } | null = null;
    private clusterStage: ClusterStage | null = null;
    private clustersDirty = false;

    /** What setCollision() set, the stage running it once compiled, and whether the upload is behind. */
    private collision: CollisionUpdate | null = null;
    private collisionStage: CollisionStage | null = null;
    /** What setDrawn() asked for (the owner's stride-4 rows), the stage writing the ring, its transform and skip mask. */
    private drawnRows: {
        readonly slots: number;
        readonly rows: Float32Array<ArrayBuffer>;
        readonly readBack: boolean;
    } | null = null;
    private drawnStage: DrawnStage | null = null;
    private drawnTransform: DrawnTransform | null = null;
    private drawnSkip: Uint32Array | null = null;
    private landedDrawnValue: GPUBuffer | null = null;
    private landedDrawnTransformValue: DrawnTransform | null = null;
    private landedDrawnRowsValue: Float32Array<ArrayBuffer> | null = null;
    private landedEnvelopeValue: LandedEnvelope | null = null;
    /**
     * Readback buffers no batch or landing holds, reused so a landing copies its bytes into warm memory instead of a
     * new buffer every batch (issue #8801: 28 MB a landing at a million rows). At most {@link SPARE_READBACKS}.
     */
    private readonly spareBytes: ArrayBuffer[] = [];
    /** The readback `landedDrawnRows` views, held until a later landing replaces it. */
    private landedBytes: ArrayBuffer | null = null;
    private collisionDirty = false;
    private collisionRadiiDirty = false;
    /** The run is over and its settling sweeps are owed, so it does not read settled yet. */
    private collisionOwed = false;
    /** The settling sweeps have landed since the last load or reheat. */
    private collisionSwept = false;
    private iterationsSubmitted = 0;
    private iterationsDoneValue = 0;
    private settledCountValue = 0;
    private settledValue = false;
    private firstPending = true;
    private statsValue: Stats | null = null;
    private lastPassTimingsValue: readonly PassTiming[] | null = null;
    private lastSubmittedBatchIdValue = 0;
    /** The id of the last batch submitted BEFORE the most recent reheat(); 0 = none. */
    private reheatedAfterBatchId = 0;
    private coalescedValue = 0;
    private torndown = false;

    /**
     * Creates a simulation over a context and a model (state "created"; load() makes it "loaded").
     * @param ctx - the context (ready)
     * @param model - the force model
     * @param options - the option record (defaults applied by the caller's factory)
     * @param tuning - the resolved GPU tuning
     * @param resolve - how setParams merges a patch into the current record
     */
    constructor(
        ctx: GpuContext,
        model: ForceModel<Options, Stats>,
        options: Options,
        tuning: ResolvedLayoutTuning,
        resolve: (patch: Partial<Options>, current: Options) => Options,
    ) {
        ctx.assertReady();
        requireFields(model.params, SHARED_PARAM_FIELDS, "model.params");
        requireFields(model.state, SHARED_STATE_FIELDS, "model.state");
        if (model.params.byteLength > UNIFORM_SLOT_BYTES) {
            throw invalidArgument(
                "model.params",
                model.params.byteLength,
                `<= ${UNIFORM_SLOT_BYTES} bytes`,
                "the params block must fit one ring slot",
            );
        }
        if (model.state.byteLength > STATE_HEADER_BYTES) {
            throw invalidArgument(
                "model.state",
                model.state.byteLength,
                `<= ${STATE_HEADER_BYTES} bytes`,
                "the state block must fit the state header",
            );
        }
        if (model.stages.length === 0) {
            throw invalidArgument(
                "model.stages",
                model.stages,
                "at least one stage name",
                "a model declares its stages",
            );
        }
        const maxInFlight = options.maxInFlight ?? FA2_DEFAULTS.maxInFlight;
        if (!Number.isInteger(maxInFlight) || maxInFlight < 1) {
            throw invalidArgument(
                "maxInFlight",
                maxInFlight,
                "an integer >= 1",
                `maxInFlight must be an integer >= 1, got ${maxInFlight}`,
            );
        }
        // checked as a number: a JavaScript caller can pass anything
        const dim: number = options.dim ?? FA2_DEFAULTS.dim;
        if (dim !== 2 && dim !== 3) {
            throw invalidArgument("dim", dim, "2 or 3", `dim must be 2 or 3, got ${String(dim)}`);
        }
        // scale and center are validated now so a bad option never reaches load()
        scaleOf(options);
        centerOf(options);
        simulationCounter++;
        this.ctx = ctx;
        this.model = model;
        this.tuning = tuning;
        this.resolveOptions = resolve;
        this.optionsValue = options;
        this.maxInFlight = maxInFlight;
        this.dimValue = dim;
        this.tierValue = tuning.repulsion === "grid" ? "grid" : "exact";
        this.label = `${model.kind}#${simulationCounter}`;
        this.traceBytes = model.trace.byteLength;
        this.writer = new HeaderWriter(model.state);
        this.ring = new UniformRing(
            ctx.device,
            ctx.allocator,
            (maxInFlight + 1) * MAX_ITERATIONS_PER_STEP,
            `${this.label}/ring`,
        );
        this.unregisterLost = ctx.onLost((info) => {
            this.onDeviceLost(info);
        });
        if (ctx.debug.inspect) {
            this.inspect = (name: string): Promise<Float32Array | Uint32Array> => this.inspectBuffer(name);
            this.debugRunStages = (upTo: string): Promise<void> => this.runStages(upTo);
        }
    }

    // ---------------------------------------------------------------- read-only state

    /**
     * "created" | "loaded" | "disposed".
     * @returns the state
     */
    get state(): "created" | "loaded" | "disposed" {
        return this.stateValue;
    }

    /**
     * The current options record (defaults applied).
     * @returns the record
     */
    get options(): Options {
        return this.optionsValue;
    }

    /**
     * The repulsion tier of the current load.
     * @returns the tier
     */
    get tier(): "exact" | "grid" {
        return this.tierValue;
    }

    /**
     * The profiler's per-pass timings of the last landed batch (pass order; the grid tier's `fa2-k1` /
     * `fa2-attraction` / `fa2-grid` / `fa2-to-scene` rows give the attraction pass's own time), or null before a
     * batch landed or without `timestamp-query`.
     * @internal
     * @returns the timings
     */
    get lastPassTimings(): readonly PassTiming[] | null {
        return this.lastPassTimingsValue;
    }

    /**
     * The generation counter bumped by every load() (stale readbacks are discarded).
     * @internal
     * @returns the generation
     */
    get generation(): number {
        return this.generationValue;
    }

    /**
     * Nodes of the current load (0 before load()).
     * @returns the node count
     */
    get nodeCount(): number {
        return this.n;
    }

    /**
     * 2 or 3, fixed at construction (setParams({ dim }) is rejected).
     * @returns the dimension
     */
    get dim(): 2 | 3 {
        return this.dimValue;
    }

    /**
     * iterationsDone >= the budget OR settledCount >= settleWindow of the last completed batch; true for an empty graph.
     * @returns whether the layout is settled
     */
    get settled(): boolean {
        return this.settledValue;
    }

    /**
     * Batches created by step() and not yet landed, counted from the step() call.
     * @returns the count
     */
    get inFlight(): number {
        return this.pending.length;
    }

    /**
     * Iterations landed since load() or the last reheat().
     * @returns the count
     */
    get iterationsDone(): number {
        return this.iterationsDoneValue;
    }

    /**
     * The stats of the last completed batch; before one lands, the host-written header decoded through the model
     * with an empty trace and msPerIteration null.
     * @returns the stats
     */
    get stats(): Stats {
        if (this.statsValue !== null) {
            return this.statsValue;
        }
        const header = new DataView(this.writer.headerBytes());
        const trace = new DataView(new ArrayBuffer(0));
        return withMs(this.model.readStats(header, trace), null);
    }

    /**
     * The override list: rows whose readback is skipped while a batch older than the write is in flight.
     * @internal
     * @returns row -> lastSubmittedBatchId at the write
     */
    get overrides(): ReadonlyMap<number, number> {
        return this.overrideList;
    }

    /**
     * The last submitted batch id.
     * @internal
     * @returns the id (0 before any submit)
     */
    get lastSubmittedBatchId(): number {
        return this.lastSubmittedBatchIdValue;
    }

    /**
     * Number of step() calls that returned an existing batch's promise instead of submitting (coalesced;
     * read by test/helpers/frame-loop.ts).
     * @internal
     * @returns the count
     */
    get coalesced(): number {
        return this.coalescedValue;
    }

    // ---------------------------------------------------------------- load

    /**
     * Uploads the snapshot's core, seeds the NaN rows of `positions`, repacks it into layout-unit vec4f with the
     * mass in .w, writes the initial state, starts the model's compile + bind and enters "loaded" (a
     * load() during flight bumps the generation and discards the in-flight batches). Order of the checks: E_DISPOSED, the context's assertReady, E_SNAPSHOT (directed), E_TOO_LARGE (nodeCount), the
     * positions array, the tuning, then the core upload and model.inputs() BEFORE any state is touched.
     * nodeCount 0 loads with no GPU work at all. The repulsion tier is resolved here. A same-size load() keeps the buffers and re-zeroes
     * partials, the trace region and every `zero: true` model buffer.
     * @param snapshot - an undirected snapshot
     * @param positions - the owner's stride-3 scene-unit array (NaN rows are seeded in place)
     */
    load(snapshot: GraphSnapshot, positions: F32): void {
        this.assertNotDisposed();
        this.ctx.assertReady();
        assertLoadable(snapshot, positions, this.model.kind);
        const n = snapshot.nodeCount;
        const scale = scaleOf(this.optionsValue);
        const center = centerOf(this.optionsValue);
        const tier = tierFor(this.tuning, n);
        const positionsBytes = 16 * n;
        if (positionsBytes > this.ctx.caps.limits.maxBufferSize) {
            throw new WebGpuGraphError("E_TOO_LARGE", `${positionsBytes} bytes of positions exceed maxBufferSize`, {
                needed: positionsBytes,
                limit: this.ctx.caps.limits.maxBufferSize,
                path: "positions",
                algorithm: this.model.kind,
            });
        }
        let core: CoreBinding | null = null;
        let tiers: DegreeTiers | null = null;
        let inputs: ModelInputs | null = null;
        if (n > 0) {
            core = this.ctx.residency.core(snapshot);
            if (core.plan === "windowed") {
                throw new WebGpuGraphError("E_TOO_LARGE", "a windowed core cannot be walked by the layout kernels", {
                    needed: snapshot.arcCount,
                    limit: this.ctx.caps.limits.maxStorageBufferBindingSize,
                    path: "windowed",
                    algorithm: this.model.kind,
                });
            }
            // the permutation is bound iff a row of degree >= 32 exists; the view is uploaded only then, so a
            // low-degree snapshot compiles and runs the thread-per-row pipelines alone
            if (snapshot.degreeOrder().segmentOffsets[2] > 0) {
                tiers = degreeTiersOf(this.ctx.residency.view(snapshot, "degreeOrder"));
            }
            inputs = this.model.inputs(snapshot, this.optionsValue);
            assertModelInputs(inputs, n);
        }

        // ---- every check passed: mutate
        this.generationValue++;
        this.landedDrawnValue = null;
        this.landedDrawnTransformValue = null;
        this.landedDrawnRowsValue = null;
        this.spare(this.landedBytes);
        this.landedBytes = null;
        this.landedEnvelopeValue = null;
        this.discardPending();
        const resized = this.buffers === null || n !== this.n || snapshot.serial !== this.serial;
        this.snapshot = snapshot;
        this.serial = snapshot.serial;
        this.owner = positions;
        this.n = n;
        this.tierValue = tier;
        this.scale = scale;
        this.center = center;
        this.core = core;
        this.iterationsSubmitted = 0;
        this.iterationsDoneValue = 0;
        this.settledCountValue = 0;
        this.firstPending = true;
        this.statsValue = null;
        this.writer.reset();
        if (resized) {
            this.destroyBuffers();
            this.overrideList.clear();
            this.fixedWords = makeMask(n);
            this.fixedDirty = false;
            this.inertWords = null;
            this.clusters = null;
            this.collision = null;
            this.drawnRows = null;
            this.drawnSkip = null;
        }
        this.collisionOwed = false;
        this.collisionSwept = false;
        this.liveValue = n - this.inertCount();
        if (inputs?.fixed !== undefined && inputs.fixed !== null) {
            this.fixedWords.set(inputs.fixed.subarray(0, Math.ceil(n / 32)));
            this.fixedDirty = true;
        }
        if (n === 0 || core === null || inputs === null) {
            // an empty graph loads with no GPU work
            this.weightsUpload = null;
            this.resources = null;
            // keep the chain: a bind of the previous load may still be running and the next
            // non-empty load() must start its bind after it; its outcome is irrelevant here
            this.ready = this.ready.catch(() => undefined);
            this.settledValue = true;
            this.stateValue = "loaded";
            return;
        }
        const buffers = resized ? this.allocate(n) : this.requireBuffers();
        if (!resized) {
            this.clearKept(buffers);
        }
        this.buffers = buffers;
        const range = this.model.kind === "fruchtermanReingold" ? "fr" : "fa2";
        seedPositions(snapshot, positions, this.optionsValue.seed ?? null, this.dimValue, scale, center, range);
        this.massValues = inputs.mass;
        this.uploadPositions(buffers, positions, inputs.mass);
        const weights = this.resolveWeightsBinding(snapshot, core, inputs.weights);
        const overrides = {
            ...this.model.overrides(this.optionsValue),
            ...graphOverrides(core, tiers?.perm ?? null, weights),
        };
        const resources = this.makeResources(core, tiers, weights, buffers);
        this.resources = resources;
        this.startBind(resources, overrides);
        this.settledValue = false;
        this.stateValue = "loaded";
    }

    // ---------------------------------------------------------------- step and the batch driver

    /**
     * Submits k iterations: "created" -> E_NOT_LOADED; "disposed" -> E_DISPOSED; a released
     * snapshot -> E_RELEASED; k outside [1, MAX_ITERATIONS_PER_STEP] -> E_INVALID_ARGUMENT; settled -> resolves at
     * once; inFlight >= maxInFlight -> the OLDEST pending batch's promise (coalesced); else the batch is queued on
     * the submit chain (after the bind promise and allocator.check()) and its promise resolves when its readback
     * landed in the owner's array. The same promise object is returned for every coalesced call.
     * The batch counts in `inFlight` from this call, not from its submission.
     * @param iterations - k (default options.iterationsPerStep, default 1)
     * @returns resolves when the batch landed (or was discarded); rejects E_VALIDATION / E_DEVICE_LOST / E_OUT_OF_MEMORY / E_SHADER_COMPILE
     */
    step(iterations?: number): Promise<void> {
        if (this.stateValue === "created") {
            return Promise.reject(
                new WebGpuGraphError("E_NOT_LOADED", `${this.label}: load() first`, { state: "created" }),
            );
        }
        if (this.stateValue === "disposed") {
            return Promise.reject(disposedError(this.label));
        }
        try {
            this.ctx.assertReady();
        } catch (err) {
            return Promise.reject(asError(err));
        }
        const { snapshot } = this;
        if (snapshot !== null && this.ctx.residency.isReleased(snapshot.serial)) {
            return Promise.reject(
                new WebGpuGraphError(
                    "E_RELEASED",
                    `snapshot ${snapshot.serial} was released while ${this.label} used it`,
                    {
                        serial: snapshot.serial,
                    },
                ),
            );
        }
        const k = iterations ?? this.optionsValue.iterationsPerStep ?? FA2_DEFAULTS.iterationsPerStep;
        if (!Number.isInteger(k) || k < 1 || k > MAX_ITERATIONS_PER_STEP) {
            return Promise.reject(
                invalidArgument(
                    "iterations",
                    k,
                    `an integer in [1, ${MAX_ITERATIONS_PER_STEP}]`,
                    `step(${k}): iterations must be an integer in [1, ${MAX_ITERATIONS_PER_STEP}]`,
                ),
            );
        }
        if (this.settledValue || this.n === 0) {
            return Promise.resolve();
        }
        if (this.pending.length >= this.maxInFlight) {
            this.coalescedValue++;
            return this.pending[0].promise;
        }
        const record = createPending(k, this.generationValue);
        this.pending.push(record);
        this.submitChain = this.submitChain.then(() => this.submitBatch(record));
        return record.promise;
    }

    /**
     * Resolves when nothing is in flight (every pending batch landed or was discarded).
     * @returns the promise
     */
    async flush(): Promise<void> {
        while (this.pending.length > 0) {
            await Promise.allSettled(this.pending.map((r) => r.promise));
        }
    }

    /**
     * Node batch driver: loops step(batch) until settled, the budget (`maxIter ?? options.maxIter`) is
     * reached or the signal aborts (E_ABORTED; the batch in flight at the abort is discarded).
     * @param options - maxIter, batch (default 8), signal
     * @returns the stats of the last completed batch
     */
    async run(options?: RunOptions): Promise<Stats> {
        this.assertNotDisposed();
        const batch = options?.batch ?? 8;
        if (!Number.isInteger(batch) || batch < 1 || batch > MAX_ITERATIONS_PER_STEP) {
            throw invalidArgument(
                "batch",
                batch,
                `an integer in [1, ${MAX_ITERATIONS_PER_STEP}]`,
                "run(): batch must be an integer in [1, MAX_ITERATIONS_PER_STEP]",
            );
        }
        const budget = options?.maxIter ?? this.iterationBudget();
        if (Number.isNaN(budget) || budget < 0) {
            throw invalidArgument("maxIter", budget, "a number >= 0", "run(): maxIter must be >= 0");
        }
        const signal = options?.signal;
        const onAbort = (): void => {
            this.discardPending();
        };
        if (signal !== undefined) {
            if (signal.aborted) {
                throw this.abortedError();
            }
            signal.addEventListener("abort", onAbort, { once: true });
        }
        try {
            while (!this.settled && this.iterationsDoneValue < budget) {
                if (signal?.aborted === true) {
                    throw this.abortedError();
                }
                const k = Math.min(batch, budget - this.iterationsDoneValue);
                await this.step(k);
            }
            if (signal?.aborted === true) {
                throw this.abortedError();
            }
            return this.stats;
        } finally {
            signal?.removeEventListener("abort", onAbort);
        }
    }

    // ---------------------------------------------------------------- pins, drags, reheat, params

    /**
     * Copies the mask words: E_INVALID_ARGUMENT when shorter than ceil(n / 32); the buffer is marked
     * dirty and re-uploaded before the next submit; reheat() iff some bit went 1 -> 0 (an unpin). The
     * comparison is bit by bit below n (bits at or above n never count as an unpin).
     * @param mask - the NodeMask (LSB-first words)
     */
    setFixed(mask: NodeMask): void {
        this.assertLoaded();
        const { n } = this;
        const words = Math.ceil(n / 32);
        if (mask.length < words) {
            throw invalidArgument(
                "mask",
                mask.length,
                words,
                `setFixed: the mask has ${mask.length} words, ${words} needed for ${n} nodes`,
            );
        }
        let unpinned = false;
        for (let w = 0; w < words && !unpinned; w++) {
            if (this.fixedWords[w] === mask[w]) {
                continue;
            }
            const last = Math.min(n, w * 32 + 32);
            for (let i = w * 32; i < last; i++) {
                if (maskTest(this.fixedWords, i) && !maskTest(mask, i)) {
                    unpinned = true;
                    break;
                }
            }
        }
        this.fixedWords.set(mask.subarray(0, words));
        this.fixedDirty = true;
        if (unpinned) {
            this.reheat();
        }
    }

    /**
     * Takes rows out of the forces (LayoutSimulation.setInert, issue #3075): an inert row weighs 0 in the `.w` lane, so
     * every repulsion kernel skips it as it skips the pad, K2 skips its arcs and K5 leaves it out of partials A; it is
     * held still with the fixed rows, and `live` (n less the inert rows) is what K1 and K4 divide by. The mask needs
     * ceil(n / 32) words and is copied; only the rows whose state changed are written. Before the first batch the
     * load statistics are written again over the live rows. Never reheats.
     * @param mask - the NodeMask (LSB-first words)
     */
    setInert(mask: NodeMask): void {
        this.assertLoaded();
        const { n } = this;
        const words = Math.ceil(n / 32);
        if (mask.length < words) {
            throw invalidArgument(
                "mask",
                mask.length,
                words,
                `setInert: the mask has ${mask.length} words, ${words} needed for ${n} nodes`,
            );
        }
        const previous = this.inertWords;
        const next = new Uint32Array(mask.subarray(0, words));
        this.inertWords = next;
        this.liveValue = n - this.inertCount();
        this.fixedDirty = true;
        const { buffers, owner } = this;
        if (buffers === null || owner === null) {
            return;
        }
        for (let i = 0; i < n; i++) {
            const now = maskTest(next, i);
            if ((previous !== null && maskTest(previous, i)) !== now) {
                const w = new Float32Array([now ? 0 : this.massValues[i]]);
                this.ctx.device.queue.writeBuffer(buffers.positions, 16 * i + 12, w);
            }
        }
        if (this.firstPending) {
            this.writeLoadStatistics(this.packLayout(owner), false);
        }
    }

    /**
     * Pulls communities together (LayoutSimulation.setClusters): the communities are copied and uploaded before the
     * next batch, which waits for the stage's compile the first time. Never reheats.
     * @param clusters - the communities and the strength, or null to stop
     */
    setClusters(clusters: ClusterOptions | null): void {
        this.assertLoaded();
        if (clusters === null) {
            this.clusters = null;
            this.dropClusterStage();
            return;
        }
        const { communities, strength = 1 } = clusters;
        if (communities.length !== this.n) {
            throw invalidArgument("communities", communities.length, this.n, "setClusters: one community per node");
        }
        if (!Number.isFinite(strength) || strength < 0) {
            throw invalidArgument("strength", strength, "finite and >= 0", "setClusters: strength must be >= 0");
        }
        if (communities.some((community) => community !== NO_CLUSTER && community >= this.n)) {
            throw invalidArgument(
                "communities",
                "a community too large",
                `below ${this.n}, or NO_CLUSTER`,
                "setClusters: every community must be below the node count",
            );
        }
        this.clusters = { communities: new Uint32Array(communities), strength };
        this.clustersDirty = true;
        const { resources } = this;
        if (this.clusterStage === null && resources !== null) {
            const generation = this.generationValue;
            this.chainStageBind(() => this.bindClusters(resources, generation));
        }
    }

    /**
     * Keeps nodes from overlapping (LayoutSimulation.setCollision): the radii are copied and uploaded before the next
     * batch, which waits for the stage's compile the first time. Never reheats.
     * @param collision - the radii and how to read them, or null to stop
     */
    setCollision(collision: CollisionOptions | null): void {
        this.assertLoaded();
        if (collision === null) {
            this.collision = null;
            this.dropCollisionStage();
            this.settledValue = this.computeSettled();
            return;
        }
        const { radii, scale = 1, flat = false } = collision;
        if (radii.length !== this.n) {
            throw invalidArgument("radii", radii.length, this.n, "setCollision: one radius per node");
        }
        if (!Number.isFinite(scale) || scale <= 0) {
            throw invalidArgument("scale", scale, "a finite number > 0", "setCollision: scale must be finite and > 0");
        }
        if (radii.some((radius) => !Number.isFinite(radius) || radius < 0)) {
            throw invalidArgument(
                "radii",
                "a bad radius",
                "finite and >= 0",
                "setCollision: every radius must be finite and >= 0",
            );
        }
        const same = this.collision?.radii.every((radius, i) => radius === radii[i]) === true;
        this.collision = { radii: new Float32Array(radii), radiusScale: scale / this.scale, flat };
        this.collisionDirty = true;
        this.collisionRadiiDirty ||= !same;
        const { resources } = this;
        if (this.collisionStage === null && resources !== null) {
            const generation = this.generationValue;
            this.chainStageBind(() => this.bindCollision(resources, generation));
        }
    }

    /**
     * Writes a scene-unit position: into the owner's array at once, into the device (layout units, z 0
     * in 2D, 12 bytes at 16 i, queue-ordered before the next submit), into the override list keyed by the last
     * submitted batch id, then reheat(). Non-finite coordinates are E_INVALID_ARGUMENT.
     * @param index - the node index (< n)
     * @param x - scene x
     * @param y - scene y
     * @param z - scene z (ignored on the device in 2D)
     */
    setPosition(index: number, x: number, y: number, z: number): void {
        this.assertLoaded();
        const { n } = this;
        if (!Number.isInteger(index) || index < 0 || index >= n) {
            throw invalidArgument(
                "index",
                index,
                `an integer in [0, ${n})`,
                `setPosition(${index}): index out of range`,
            );
        }
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
            throw invalidArgument(
                "position",
                [x, y, z],
                "finite coordinates",
                "setPosition: coordinates must be finite",
            );
        }
        const { owner, buffers } = this;
        if (owner === null || buffers === null) {
            throw new WebGpuGraphError("E_NOT_LOADED", `${this.label}: load() first`, { state: this.stateValue });
        }
        owner[3 * index] = x;
        owner[3 * index + 1] = y;
        owner[3 * index + 2] = z;
        const [cx, cy, cz] = this.center;
        const layout = new Float32Array([
            (x - cx) / this.scale,
            (y - cy) / this.scale,
            this.dimValue === 2 ? 0 : (z - cz) / this.scale,
        ]);
        this.ctx.device.queue.writeBuffer(buffers.positions, 16 * index, layout);
        this.overrideList.set(index, this.lastSubmittedBatchIdValue);
        this.landedEnvelopeValue = null;
        this.reheat();
    }

    /**
     * iterationsDone = 0, settledCount = 0 (a queued state write), model.onReheat(writer); nothing else (the
     * speed controller keeps its state). `settled` is recomputed at once. Allowed before load().
     * The id of the last batch submitted so far is remembered; a batch with that id or an older
     * one was computed from the pre-reheat counter, so its landed settledCount is taken as 0 (see onLanded) and a
     * drag or unpin can never leave the simulation settled through a batch that was already in flight.
     */
    reheat(): void {
        this.assertNotDisposed();
        this.iterationsDoneValue = 0;
        this.settledCountValue = 0;
        this.reheatedAfterBatchId = this.lastSubmittedBatchIdValue;
        this.collisionOwed = false;
        this.collisionSwept = false;
        this.writer.set("settledCount", 0);
        this.model.onReheat(this.writer);
        this.settledValue = this.computeSettled();
    }

    /**
     * Live tuning: `dim` differing from the current -> E_INVALID_ARGUMENT; `maxInFlight` differing
     * -> E_INVALID_ARGUMENT (the ring is sized by it); a non-null `nodeSize` -> E_UNSUPPORTED; the record is
     * replaced through `resolve(patch, current)`; a change of the model's override set (a force LAW) recompiles
     * and re-binds; scale / center changes reach the next batch through the shared params of every slot (the
     * model's toScene reads them); then model.onSetParams(patch, writer) and reheat().
     * @param patch - the fields to change
     */
    setParams(patch: Partial<Options>): void {
        this.assertNotDisposed();
        const current = this.optionsValue;
        const { dim, maxInFlight } = patch;
        if (dim !== undefined && dim !== this.dimValue) {
            throw invalidArgument(
                "dim",
                dim,
                this.dimValue,
                "dim is fixed at construction; graphty-element re-creates the engine on a view-mode switch",
            );
        }
        if (maxInFlight !== undefined && maxInFlight !== this.maxInFlight) {
            throw invalidArgument(
                "maxInFlight",
                maxInFlight,
                this.maxInFlight,
                "maxInFlight is fixed at construction (the uniform ring is sized by it)",
            );
        }
        const nodeSize = optionField(patch, "nodeSize");
        if (nodeSize !== undefined && nodeSize !== null) {
            throw new WebGpuGraphError("E_UNSUPPORTED", "nodeSize (adjustSizes) is deferred", {
                option: "nodeSize",
                hint: "leave nodeSize null; the size correction ships in a later slice",
            });
        }
        const next = this.resolveOptions(patch, current);
        const scale = scaleOf(next);
        const center = centerOf(next);
        const before = stableKey(this.model.overrides(current));
        const after = stableKey(this.model.overrides(next));
        this.optionsValue = next;
        this.scale = scale;
        this.center = center;
        const { resources, core } = this;
        if (this.stateValue === "loaded" && resources !== null && core !== null && before !== after) {
            const overrides = {
                ...this.model.overrides(next),
                ...graphOverrides(core, resources.tiers?.perm ?? null, resources.weights),
            };
            this.startBind(resources, overrides);
        }
        this.model.onSetParams(patch, this.writer);
        this.reheat();
    }

    // ---------------------------------------------------------------- the drawn ring

    /**
     * The drawn ring slot of the last batch that landed (design/rendering/row-renderer.md 4.5): stride-4 drawn
     * positions, 16 bytes a row, written on this simulation's device. Null with no drawn ring, before a batch landed
     * with one, and after a load(): a batch in flight across a load never lands here. It stays unwritten until
     * `slots` more batches were submitted, so a renderer copies it before submitting that many.
     * @returns the buffer, or null
     */
    get landedDrawn(): GPUBuffer | null {
        return this.landedDrawnValue;
    }

    /**
     * The transform the batch of {@link landedDrawn} drew with, or null with it: what the owner publishes
     * that landing with, so its own copy holds the same rows.
     * @returns the transform, or null
     */
    get landedDrawnTransform(): DrawnTransform | null {
        return this.landedDrawnTransformValue;
    }

    /**
     * The rows of {@link landedDrawn} as the batch's own readback brought them to the host (stride 4, x, y, z, w
     * per node), when {@link setDrawn} asked for `readBack`; else null. For a renderer on another device, which
     * sends them to its texture as they are instead of copying the slot on the card. Valid until the next landing,
     * {@link setDrawn} or {@link load}: the buffer behind them is reused for a later batch's readback, so a caller
     * that keeps the rows past that copies them first.
     * @returns the rows, or null
     */
    get landedDrawnRows(): Float32Array<ArrayBuffer> | null {
        return this.landedDrawnRowsValue;
    }

    /**
     * The scene rows of the last batch that landed, measured on the device (count, sums, box and the furthest squared
     * distance from their mean), when a drawn ring is set ({@link setDrawn}) and no {@link setPosition} overrode a row of
     * that landing or came after it; else null. Holds while the owner's array holds that landing.
     * @returns the envelope, or null
     */
    get landedEnvelope(): LandedEnvelope | null {
        return this.landedEnvelopeValue;
    }

    /**
     * Makes every batch also write the renderer's drawn positions into a ring of `slots` device buffers (see
     * {@link landedDrawn}). `rows` is the owner's stride-4 copy (x, y, z, w per node): it seeds every slot, and
     * the w lane and the rows set by {@link setDrawnSkip} are only ever what the owner wrote. Null stops it.
     * @param output - the slot count and the owner's rows, or null
     */
    setDrawn(output: DrawnOutput | null): void {
        this.assertLoaded();
        this.dropDrawnStage();
        if (output === null) {
            this.drawnRows = null;
            return;
        }
        const { slots, rows, readBack = false } = output;
        if (!Number.isInteger(slots) || slots < 1) {
            throw invalidArgument("slots", slots, "an integer >= 1", "setDrawn: slots must be an integer >= 1");
        }
        if (rows.length !== 4 * this.n) {
            throw invalidArgument("rows", rows.length, 4 * this.n, "setDrawn: four floats per node");
        }
        this.drawnRows = { slots, rows: new Float32Array(rows), readBack };
        const { resources } = this;
        if (resources !== null) {
            const generation = this.generationValue;
            this.chainStageBind(() => this.bindDrawn(resources, generation));
        }
    }

    /**
     * Sets the transform the next batches draw with: drawn = (scene - center) * scale + target, z = 0 in 2D.
     * @param transform - the transform
     */
    setDrawnTransform(transform: DrawnTransform): void {
        if (!Number.isFinite(transform.scale)) {
            throw invalidArgument("scale", transform.scale, "a finite number", "setDrawnTransform: scale");
        }
        if (transform.fit !== undefined && !Number.isFinite(transform.fit)) {
            throw invalidArgument("fit", transform.fit, "a finite number", "setDrawnTransform: fit");
        }
        this.drawnTransform = {
            center: [...transform.center],
            scale: transform.scale,
            target: [...transform.target],
            ...(transform.fit === undefined ? {} : { fit: transform.fit }),
        };
        this.drawnStage?.transform(this.drawnTransform);
    }

    /**
     * Sets the rows the next batches leave as the owner wrote them (held rows, followers).
     * @param mask - one bit per node
     */
    setDrawnSkip(mask: NodeMask): void {
        this.drawnSkip = new Uint32Array(mask);
        this.drawnStage?.setSkip(this.drawnSkip);
    }

    /**
     * Writes one node's drawn row into every slot of the ring (queue-ordered before the next submit).
     * @param index - the node index (< n)
     * @param x - drawn x
     * @param y - drawn y
     * @param z - drawn z
     * @param w - the w lane
     */
    writeDrawn(index: number, x: number, y: number, z: number, w: number): void {
        const output = this.drawnRows;
        if (output === null || !Number.isInteger(index) || index < 0 || index >= this.n) {
            throw invalidArgument("index", index, `an integer in [0, ${this.n}) with a drawn ring`, "writeDrawn");
        }
        output.rows.set([x, y, z, w], 4 * index);
        this.drawnStage?.write(index, output.rows.subarray(4 * index, 4 * index + 4));
    }

    /**
     * Writes consecutive nodes' drawn rows into every slot of the ring, one queue write a slot (queue-ordered before
     * the next submit): what {@link ForceSimulation.writeDrawn} does a row, for many rows at once.
     * @param first - the first node index
     * @param rows - x, y, z and w per node, for nodes `first` onward (`first + rows.length / 4 <= n`)
     */
    writeDrawnRows(first: number, rows: Float32Array): void {
        const output = this.drawnRows;
        const count = rows.length / 4;
        if (
            output === null ||
            !Number.isInteger(first) ||
            first < 0 ||
            !Number.isInteger(count) ||
            first + count > this.n
        ) {
            throw invalidArgument(
                "first",
                first,
                `rows of four floats within [0, ${this.n}) with a drawn ring`,
                "writeDrawnRows",
            );
        }
        output.rows.set(rows, 4 * first);
        this.drawnStage?.write(first, output.rows.subarray(4 * first, 4 * (first + count)));
    }

    // ---------------------------------------------------------------- dispose and device loss

    /**
     * Discards in-flight batches (their promises resolve), destroys every simulation buffer and the ring, trims
     * the pool, unregisters the loss listener; state "disposed"; idempotent.
     */
    dispose(): void {
        if (this.stateValue === "disposed") {
            return;
        }
        this.stateValue = "disposed";
        this.teardown();
    }

    // ---------------------------------------------------------------- private: the batch driver

    /**
     * The serialized submission of one pending batch: awaits the bind / warm promise and allocator.check(), then
     * records and submits unless the record went stale meanwhile; wires the readback handlers. A record that went
     * stale while waiting (a load() or dispose() superseded it) RESOLVES even when the wait rejected (the
     * rejection belongs to the superseded generation -- a bind that failed E_SHADER_COMPILE, or
     * the ring's E_DISPOSED after dispose() tore it down under a running bind).
     * @param record - the pending batch
     */
    private async submitBatch(record: PendingBatch): Promise<void> {
        try {
            await this.ready;
            await this.ctx.allocator.check();
        } catch (err) {
            this.finish(record);
            if (this.isStale(record)) {
                record.resolve();
                return;
            }
            if (hasErrorCode(err, "E_OUT_OF_MEMORY")) {
                this.outOfMemory();
            }
            record.reject(asError(err));
            return;
        }
        if (this.isStale(record)) {
            this.finish(record);
            record.resolve();
            return;
        }
        let submitted: SubmittedBatch;
        try {
            submitted = this.recordAndSubmit(record);
        } catch (err) {
            this.finish(record);
            record.reject(asError(err));
            return;
        }
        submitted.readback.then(
            (bytes) => {
                this.onLanded(record, bytes);
            },
            (err: unknown) => {
                this.onFailed(record, err);
            },
        );
    }

    /**
     * Flushes the host writes, fills k ring slots, records k iterations (only the last one runs the model's toScene
     * epilogue) + the two readbacks into one CommandBatch and submits it.
     * @param record - the pending batch
     * @returns the submitted batch
     */
    private recordAndSubmit(record: PendingBatch): SubmittedBatch {
        const buffers = this.requireBuffers();
        const { k } = record;
        const { device } = this.ctx;
        if (this.fixedDirty) {
            device.queue.writeBuffer(buffers.fixed, 0, this.heldWords());
            this.fixedDirty = false;
        }
        this.flushStateWrites(buffers.state);
        this.flushClusters();
        const stage = this.flushCollision();
        const sweeping = stage !== null && this.collisionOwed;
        const first = this.ring.reserve(k);
        for (let i = 0; i < k; i++) {
            const flags = i === 0 && this.firstPending ? FA2_FLAG_FIRST : 0;
            this.ring.write(first + i, this.model.params, this.paramsForSlot(this.iterationsSubmitted + i, i, flags));
        }
        this.ring.flush();
        const batch = new CommandBatch(this.ctx, `${this.label}/batch`, this.generationValue);
        const beforeEpilogue = this.lastIterationStage();
        for (let i = 0; i < k; i++) {
            // the last iteration records every stage (toScene included); the others stop before the epilogue
            stage?.settling(sweeping && i === k - 1);
            this.model.recordIteration(batch, first + i, this.tierValue, i === k - 1 ? undefined : beforeEpilogue);
        }
        batch.endPass();
        const drawn = this.drawnStage;
        const drawnRows = this.drawnRows?.rows ?? null;
        record.drawn =
            drawn === null || drawnRows === null ? null : drawn.record(batch.pass(`${this.label}/drawn`), drawnRows);
        batch.endPass();
        const scene = batch.readback(buffers.scene, 0, 12 * this.n);
        const state = batch.readback(buffers.state, 0, STATE_HEADER_BYTES + k * this.traceBytes);
        // In the same mapped readback as the scene rows: one map a batch, however many the owner reads.
        record.drawnOffset =
            record.drawn !== null && this.drawnRows?.readBack === true
                ? batch.readback(record.drawn.buffer, 0, 16 * this.n).offset
                : -1;
        record.envelopeOffset =
            record.drawn === null ? -1 : batch.readback(record.drawn.envelope, 0, ENVELOPE_BYTES).offset;
        const { profiler } = this.ctx;
        const profile = profiler === null ? null : profiler.resolveInto(batch);
        record.into = this.takeSpare(batch.readbackBytes);
        const submitted = batch.submit(record.into);
        record.submitted = submitted;
        record.id = submitted.id;
        record.sceneOffset = scene.offset;
        record.stateOffset = state.offset;
        record.profile = profile;
        record.sweptCollision = sweeping;
        record.startedAt = performance.now();
        this.lastSubmittedBatchIdValue = submitted.id;
        this.iterationsSubmitted += k;
        this.firstPending = false;
        return submitted;
    }

    /**
     * A landed readback: stale -> discard; else the scene bytes go into the owner's array row by
     * row (skipping overridden rows, clearing overrides older than this batch), the header refreshes the shadow,
     * the stats are decoded through the model (msPerIteration from the profiler or the wall time),
     * iterationsDone += k and settled is recomputed -- with the landed settledCount taken as 0 when the batch was
     * submitted before the last reheat() (the header is still absorbed and the stats decoded).
     * @param record - the pending batch
     * @param bytes - the batch's readback bytes
     */
    private onLanded(record: PendingBatch, bytes: ArrayBuffer): void {
        this.finish(record);
        const { owner } = this;
        if (this.isStale(record) || owner === null) {
            this.spare(record.into);
            record.resolve();
            return;
        }
        try {
            const { k } = record;
            const { n } = this;
            const needed = Math.max(
                record.sceneOffset + 12 * n,
                record.stateOffset + STATE_HEADER_BYTES + k * this.traceBytes,
            );
            if (bytes.byteLength < needed) {
                // a discarded readback resolves with an empty buffer
                this.spare(record.into);
                record.resolve();
                return;
            }
            // The device measured the scene rows, which are the owner's only when no write overrode one of them.
            const measured = record.envelopeOffset >= 0 && !this.overridden(record);
            this.copyScene(owner, bytes, record);
            this.landedEnvelopeValue = measured ? envelopeOf(bytes, record.envelopeOffset) : null;
            this.landedDrawnValue = record.drawn?.buffer ?? null;
            this.landedDrawnTransformValue =
                record.drawn === null ? null : drewWith(record.drawn.transform, bytes, record.envelopeOffset);
            this.landedDrawnRowsValue =
                record.drawnOffset < 0 ? null : new Float32Array(bytes, record.drawnOffset, 4 * n);
            const keep = this.landedDrawnRowsValue === null ? null : bytes;
            const header = new DataView(bytes, record.stateOffset, STATE_HEADER_BYTES);
            const trace = new DataView(bytes, record.stateOffset + STATE_HEADER_BYTES, k * this.traceBytes);
            this.writer.absorb(header);
            const settledCount = this.model.state.readField(header, "settledCount");
            if (typeof settledCount !== "number") {
                throw invalidArgument("settledCount", settledCount, "a scalar", "settledCount must be a scalar field");
            }
            const ms = this.batchMilliseconds(record, bytes);
            this.statsValue = withMs(this.model.readStats(header, trace), ms / k);
            this.iterationsDoneValue += k;
            // a batch in flight at reheat() carries the pre-reheat settle counter
            this.settledCountValue = record.id <= this.reheatedAfterBatchId ? 0 : settledCount;
            this.collisionSwept ||= record.sweptCollision && record.id > this.reheatedAfterBatchId;
            this.settledValue = this.computeSettled();
            // Every view into the bytes was read above but the landed rows, which the bytes back until replaced.
            if (keep !== this.landedBytes) {
                this.spare(this.landedBytes);
            }
            this.landedBytes = keep;
            if (keep === null) {
                this.spare(bytes);
            }
            record.resolve();
        } catch (err) {
            record.reject(asError(err));
        }
    }

    /**
     * A readback buffer of at least `byteLength` bytes from the spares, or a new one.
     * @param byteLength - what the batch reads back
     * @returns the buffer
     */
    private takeSpare(byteLength: number): ArrayBuffer {
        // A spare too small for this batch is too small for every later one until the graph shrinks: drop it, so a
        // load with more rows does not leave the pool full of buffers no batch can use.
        for (let at = this.spareBytes.length - 1; at >= 0; at--) {
            if (this.spareBytes[at].byteLength < byteLength) {
                this.spareBytes.splice(at, 1);
            }
        }
        return this.spareBytes.pop() ?? new ArrayBuffer(byteLength);
    }

    /**
     * Hands a readback buffer nothing views any longer back to the spares.
     * @param bytes - the buffer, or null
     */
    private spare(bytes: ArrayBuffer | null): void {
        if (bytes !== null && bytes.byteLength > 0 && this.spareBytes.length < SPARE_READBACKS) {
            this.spareBytes.push(bytes);
        }
    }

    /**
     * A failed readback: a discarded batch's E_ABORTED resolves; a lost device rejects
     * E_DEVICE_LOST; everything else (E_VALIDATION, E_DISPOSED) rejects as is.
     * @param record - the pending batch
     * @param err - the rejection
     */
    private onFailed(record: PendingBatch, err: unknown): void {
        this.finish(record);
        this.spare(record.into);
        if (hasErrorCode(err, "E_ABORTED") && this.isStale(record)) {
            record.resolve();
            return;
        }
        if (this.ctx.state === "lost" && !hasErrorCode(err, "E_DEVICE_LOST")) {
            record.reject(
                new WebGpuGraphError("E_DEVICE_LOST", "the device was lost while the batch was in flight", {
                    reason: "unknown",
                    message: asError(err).message,
                }),
            );
            return;
        }
        record.reject(asError(err));
    }

    /**
     * Whether a write overrides a row of this batch's landing, so the owner keeps a row the batch did not compute.
     * @param record - the batch
     * @returns true when one does
     */
    private overridden(record: PendingBatch): boolean {
        for (const after of this.overrideList.values()) {
            if (after >= record.id) {
                return true;
            }
        }
        return false;
    }

    /**
     * Copies the scene bytes of a landed batch into the owner's array, honoring the override list.
     * @param owner - the owner's array
     * @param bytes - the readback
     * @param record - the batch
     */
    private copyScene(owner: F32, bytes: ArrayBuffer, record: PendingBatch): void {
        const { n } = this;
        const scene = new Float32Array(bytes, record.sceneOffset, 3 * n);
        if (this.overrideList.size === 0) {
            owner.set(scene);
            return;
        }
        for (let i = 0; i < n; i++) {
            const after = this.overrideList.get(i);
            if (after !== undefined && after >= record.id) {
                continue;
            }
            owner[3 * i] = scene[3 * i];
            owner[3 * i + 1] = scene[3 * i + 1];
            owner[3 * i + 2] = scene[3 * i + 2];
        }
        for (const [i, after] of this.overrideList) {
            if (after < record.id) {
                this.overrideList.delete(i);
            }
        }
    }

    /**
     * The batch's duration in milliseconds: the profiler's pass timings summed when present and complete, else wall
     * time. The profiler budgets PROFILER_QUERY_SLOTS / 2 passes per batch; the grid tier records three passes per
     * iteration, so a grid batch above (PROFILER_QUERY_SLOTS / 2 - 1) / 3 iterations is timed partially:
     * its rows stay in `lastPassTimings` but the duration is the wall time, never the sum of a prefix.
     * @param record - the batch
     * @param bytes - its readback (the profiler's resolve lands in it)
     * @returns milliseconds
     */
    private batchMilliseconds(record: PendingBatch, bytes: ArrayBuffer): number {
        const { profiler } = this.ctx;
        if (profiler !== null && record.profile !== null) {
            const timings = profiler.timings(bytes, record.profile);
            this.lastPassTimingsValue = timings;
            if (timings.length > 0 && !profiler.partial(record.profile)) {
                let ns = 0;
                for (const timing of timings) {
                    ns += timing.ns;
                }
                return ns / 1e6;
            }
        }
        return performance.now() - record.startedAt;
    }

    /**
     * Whether a record belongs to an earlier generation, was discarded, or the simulation left "loaded".
     * @param record - the batch
     * @returns true when its readback must be ignored
     */
    private isStale(record: PendingBatch): boolean {
        return record.stale || this.stateValue !== "loaded" || record.generation !== this.generationValue;
    }

    /**
     * Removes a record from the pending list (idempotent).
     * @param record - the batch
     */
    private finish(record: PendingBatch): void {
        const at = this.pending.indexOf(record);
        if (at >= 0) {
            this.pending.splice(at, 1);
        }
    }

    /** Marks every pending batch stale and discards the submitted ones (their readbacks resolve empty or E_ABORTED). */
    private discardPending(): void {
        for (const record of this.pending) {
            record.stale = true;
            record.submitted?.discard();
        }
    }

    /** An OOM surfaced by allocator.check(): every simulation buffer is destroyed and the state returns to "created". */
    private outOfMemory(): void {
        this.discardPending();
        this.destroyBuffers();
        this.ctx.allocator.reset();
        this.settledValue = false;
        this.stateValue = "created";
    }

    /**
     * The E_ABORTED of run().
     * @returns the error
     */
    private abortedError(): WebGpuGraphError {
        return new WebGpuGraphError("E_ABORTED", `${this.label}: run() aborted by the signal`, {
            batchId: this.lastSubmittedBatchIdValue,
        });
    }

    // ---------------------------------------------------------------- private: params, state writes, toScene

    /**
     * The uniform values of one iteration slot: the model's values with the shared fields on top.
     * @param global - the global iteration index (iterationsSubmitted + i)
     * @param index - the slot index within the batch (the trace slot)
     * @param flags - FA2_FLAG_FIRST for the first iteration after load(), else 0; the model's own flag bits are OR-ed in
     * @returns the values
     */
    private paramsForSlot(global: number, index: number, flags: number): UniformValues {
        const [cx, cy, cz] = this.center;
        const model = this.model.paramsFor(global, this.optionsValue, this.liveValue);
        const modelFlags = typeof model.flags === "number" ? model.flags : 0;
        const shared: UniformValues = {
            n: this.n,
            dim: this.dimValue,
            flags: flags | modelFlags,
            iterationIndex: index,
            seed: this.seedU32(),
            scale: this.scale,
            center: [cx, cy, cz, 0],
            settleThreshold: this.settleThreshold(),
            clusterStrength: this.clusters?.strength ?? 0,
            clusterCount: this.clusterStage?.count ?? 0,
        };
        return { ...model, ...shared };
    }

    /**
     * The option seed as a u32 (0 when unseeded), the near-field hash seed of the grid tier.
     * @returns the seed
     */
    private seedU32(): number {
        const { seed } = this.optionsValue;
        if (seed === null || seed === undefined || !Number.isFinite(seed)) {
            return 0;
        }
        return Math.floor(Math.abs(seed)) % 4294967296;
    }

    /**
     * Writes the queued state fields, each as one writeBuffer of its own byte range.
     * @param state - the state buffer
     */
    private flushStateWrites(state: GPUBuffer): void {
        const fields = this.writer.takeQueued();
        if (fields.length === 0) {
            return;
        }
        const bytes = this.writer.headerBytes();
        const block = this.model.state;
        for (const field of fields) {
            const offset = block.offsetOf(field);
            const size = 4 * fieldWidth(fieldTypeOf(block, field));
            this.ctx.device.queue.writeBuffer(state, offset, bytes, offset, size);
        }
    }

    /**
     * The stage that precedes the toScene epilogue in model.stages (the `upTo` of every iteration but the last), or
     * undefined when the model has no epilogue or lists it first (every iteration then records every stage).
     * @returns the stage name or undefined
     */
    private lastIterationStage(): string | undefined {
        const at = this.model.stages.indexOf(EPILOGUE_STAGE);
        if (at <= 0) {
            return undefined;
        }
        return this.model.stages[at - 1];
    }

    /**
     * The settle threshold of the current options (FA2_DEFAULTS when absent).
     * @returns the threshold
     */
    private settleThreshold(): number {
        return this.optionsValue.settleThreshold ?? FA2_DEFAULTS.settleThreshold;
    }

    /**
     * The settle window of the current options (FA2_DEFAULTS when absent).
     * @returns the window
     */
    private settleWindow(): number {
        return this.optionsValue.settleWindow ?? FA2_DEFAULTS.settleWindow;
    }

    /**
     * The iteration budget: options.maxIter, else options.iterations, else no budget.
     * @returns the budget
     */
    private iterationBudget(): number {
        const maxIter = optionField(this.optionsValue, "maxIter");
        if (typeof maxIter === "number") {
            return maxIter;
        }
        const iterations = optionField(this.optionsValue, "iterations");
        if (typeof iterations === "number") {
            return iterations;
        }
        return Number.POSITIVE_INFINITY;
    }

    /**
     * The settle rule (SETTLE_FLOOR_FRACTION) over the counters of the last completed batch.
     * @returns whether the layout is settled
     */
    private computeSettled(): boolean {
        if (this.stateValue !== "loaded") {
            return false;
        }
        const done =
            this.n === 0 ||
            this.iterationsDoneValue >= this.iterationBudget() ||
            this.settledCountValue >= this.settleWindow();
        // the run is over, but the forces may have left pairs overlapping: one more batch carries the settling sweeps
        this.collisionOwed = done && this.n > 0 && this.collision !== null && !this.collisionSwept;
        return done && !this.collisionOwed;
    }

    // ---------------------------------------------------------------- private: buffers, upload, bind

    /**
     * Allocates the shared buffers (sizes) and the model's BufferSpecs through the allocator (every buffer
     * labeled); a `zero: true` spec must carry COPY_DST so it can be re-zeroed when kept across loads. The state buffer is STATE_HEADER_BYTES + MAX_ITERATIONS_PER_STEP x model.trace.byteLength:
     * the model's trace block (32 bytes, TRACE_RECORD_BYTES, for FA2) is what the simulation decodes the trace
     * with, so it is the general rule and the constant is not imported here.
     * @param n - the node count (> 0)
     * @returns the buffers and the name -> Binding map
     */
    private allocate(n: number): SimulationBuffers {
        const { allocator } = this.ctx;
        const { label } = this;
        const groups = Math.ceil(n / this.ctx.workgroupSize);
        const traceRegionBytes = MAX_ITERATIONS_PER_STEP * this.traceBytes;
        const storageRw = BufferUsage.STORAGE | BufferUsage.COPY_SRC | BufferUsage.COPY_DST;
        const positions = allocator.createBuffer({ label: `${label}/positions`, size: 16 * n, usage: storageRw });
        const scene = allocator.createBuffer({
            label: `${label}/scenePositions`,
            size: 12 * n,
            usage: BufferUsage.STORAGE | BufferUsage.COPY_SRC,
        });
        const fixed = allocator.createBuffer({
            label: `${label}/fixed`,
            size: 4 * Math.ceil(n / 32),
            usage: storageRw,
        });
        const partials = allocator.createBuffer({
            label: `${label}/partials`,
            size: PARTIAL_BYTES * groups,
            usage: storageRw,
        });
        const state = allocator.createBuffer({
            label: `${label}/state`,
            size: STATE_HEADER_BYTES + traceRegionBytes,
            usage: storageRw,
        });
        const bindings = new Map<string, Binding>();
        bindings.set("positions", wholeBinding(positions, 16 * n));
        bindings.set("scenePositions", wholeBinding(scene, 12 * n));
        bindings.set("fixed", wholeBinding(fixed, 4 * Math.ceil(n / 32)));
        bindings.set("partials", wholeBinding(partials, PARTIAL_BYTES * groups));
        bindings.set("state", { buffer: state, offset: 0, size: STATE_HEADER_BYTES, window: null });
        bindings.set("trace", { buffer: state, offset: STATE_HEADER_BYTES, size: traceRegionBytes, window: null });
        const model = new Map<string, { readonly buffer: GPUBuffer; readonly spec: BufferSpec }>();
        for (const spec of this.model.buffers(n, this.dimValue)) {
            if (SHARED_BUFFER_NAMES.has(spec.name) || bindings.has(spec.name)) {
                throw invalidArgument(
                    "BufferSpec.name",
                    spec.name,
                    "a name no other buffer uses",
                    `BufferSpec "${spec.name}" reuses a buffer name`,
                );
            }
            if (!Number.isInteger(spec.byteLength) || spec.byteLength <= 0 || spec.byteLength % 4 !== 0) {
                throw invalidArgument(
                    "BufferSpec.byteLength",
                    spec.byteLength,
                    "a positive multiple of 4",
                    `BufferSpec "${spec.name}" has byteLength ${spec.byteLength}`,
                );
            }
            if (spec.zero && (spec.usage & BufferUsage.COPY_DST) === 0) {
                throw invalidArgument(
                    "BufferSpec.usage",
                    spec.usage,
                    "COPY_DST on a zero: true spec",
                    `BufferSpec "${spec.name}" is zero: true but lacks COPY_DST`,
                );
            }
            const buffer = allocator.createBuffer({
                label: `${label}/${spec.name}`,
                size: spec.byteLength,
                usage: spec.usage,
            });
            model.set(spec.name, { buffer, spec });
            bindings.set(spec.name, wholeBinding(buffer, spec.byteLength));
        }
        return { positions, scene, fixed, partials, state, model, bindings, traceRegionBytes };
    }

    /**
     * Re-zeroes the buffers a same-size load() keeps: partials, the trace region and every `zero: true` model buffer.
     * @param buffers - the kept buffers
     */
    private clearKept(buffers: SimulationBuffers): void {
        const { device } = this.ctx;
        const encoder = device.createCommandEncoder({ label: `${this.label}/clear` });
        encoder.clearBuffer(buffers.partials);
        encoder.clearBuffer(buffers.state, STATE_HEADER_BYTES, buffers.traceRegionBytes);
        for (const { buffer, spec } of buffers.model.values()) {
            if (spec.zero) {
                encoder.clearBuffer(buffer);
            }
        }
        device.queue.submit([encoder.finish()]);
    }

    /**
     * Destroys every simulation buffer through the allocator (the ring lives on until dispose()). While batches are
     * still in flight the destruction is DEFERRED until their readbacks have settled: the GPU may still be copying
     * out of `scene` / `state` and Dawn's Metal backend (dawn-node 0.4.0 on macOS) has taken the worker process
     * down when a buffer with pending work was destroyed (the Vulkan backends defer internally). The simulation
     * drops its references at once either way, so nothing here is reachable afterwards.
     */
    private destroyBuffers(): void {
        const { buffers } = this;
        if (buffers === null) {
            return;
        }
        this.buffers = null;
        this.resources = null;
        this.dropClusterStage();
        this.dropCollisionStage();
        this.dropDrawnStage();
        const doomed = [buffers.positions, buffers.scene, buffers.fixed, buffers.partials, buffers.state];
        for (const { buffer } of buffers.model.values()) {
            doomed.push(buffer);
        }
        this.afterInFlight(() => {
            const { allocator } = this.ctx;
            for (const buffer of doomed) {
                allocator.destroy(buffer);
            }
        });
    }

    /**
     * Runs `action` now when no submitted batch is in flight, otherwise once every in-flight readback has settled
     * (resolved, discarded or rejected -- the staging slot is returned and the GPU work is done either way).
     * @param action - the destruction to run
     */
    private afterInFlight(action: () => void): void {
        const waits: Promise<unknown>[] = [];
        for (const record of this.pending) {
            if (record.submitted !== null) {
                waits.push(record.submitted.readback.catch(() => undefined));
            }
        }
        if (waits.length === 0) {
            action();
            return;
        }
        void Promise.all(waits).then(action, action);
    }

    /**
     * The buffers of the current load.
     * @returns the buffers; E_NOT_LOADED when there are none
     */
    private requireBuffers(): SimulationBuffers {
        const { buffers } = this;
        if (buffers === null) {
            throw new WebGpuGraphError("E_NOT_LOADED", `${this.label}: load() first`, { state: this.stateValue });
        }
        return buffers;
    }

    /**
     * Repacks the seeded scene array into layout-unit vec4f (mass in .w, z = 0 in 2D), uploads it, and writes the
     * initial centroid / bbox / rmsRadius / radius (f64 over the f32 values uploaded) with iteration 0,
     * settledCount 0, meanDisplacement 0 into the state header, then model.onLoad(writer) and one whole-header
     * writeBuffer.
     * @param buffers - the buffers
     * @param positions - the seeded owner array
     * @param mass - the resolved masses
     */
    private uploadPositions(buffers: SimulationBuffers, positions: F32, mass: F32): void {
        const packed = this.packLayout(positions);
        for (let i = 0; i < this.n; i++) {
            packed[4 * i + 3] = this.isInert(i) ? 0 : mass[i]; // an inert row weighs 0 (setInert)
        }
        this.ctx.device.queue.writeBuffer(buffers.positions, 0, packed);
        this.writeLoadStatistics(packed, true);
        this.model.onLoad(this.writer);
        this.ctx.device.queue.writeBuffer(buffers.state, 0, this.writer.headerBytes());
        this.writer.clearQueued();
    }

    /**
     * The scene array as layout-unit vec4f rows, `.w` left 0 (z = 0 in 2D).
     * @param positions - the owner's scene-unit array
     * @returns 4 n floats
     */
    private packLayout(positions: F32): Float32Array<ArrayBuffer> {
        const { n, scale } = this;
        const [cx, cy, cz] = this.center;
        const packed = new Float32Array(4 * n);
        for (let i = 0; i < n; i++) {
            packed[4 * i] = (positions[3 * i] - cx) / scale;
            packed[4 * i + 1] = (positions[3 * i + 1] - cy) / scale;
            packed[4 * i + 2] = this.dimValue === 2 ? 0 : (positions[3 * i + 2] - cz) / scale;
        }
        return packed;
    }

    /**
     * Queues load()'s statistics over the live rows (inert rows left out, as K5 leaves them out of partials A): the
     * centroid, bbox, RMS radius and radius, f64 over the f32 values; with `restart`, iteration 0, settledCount 0
     * and meanDisplacement 0 too.
     * @param packed - the layout-unit vec4f rows
     * @param restart - whether this is a load (the counters restart) or setInert before the first batch
     */
    private writeLoadStatistics(packed: Float32Array, restart: boolean): void {
        const { n } = this;
        const live = Math.max(this.liveValue, 1);
        let sx = 0;
        let sy = 0;
        let sz = 0;
        const lo = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
        const hi = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
        for (let i = 0; i < n; i++) {
            if (this.isInert(i)) {
                continue;
            }
            const x = packed[4 * i];
            const y = packed[4 * i + 1];
            const z = packed[4 * i + 2];
            sx += x;
            sy += y;
            sz += z;
            lo[0] = Math.min(lo[0], x);
            lo[1] = Math.min(lo[1], y);
            lo[2] = Math.min(lo[2], z);
            hi[0] = Math.max(hi[0], x);
            hi[1] = Math.max(hi[1], y);
            hi[2] = Math.max(hi[2], z);
        }
        const mx = sx / live;
        const my = sy / live;
        const mz = sz / live;
        let sumSq = 0;
        let maxSq = 0;
        for (let i = 0; i < n; i++) {
            if (this.isInert(i)) {
                continue;
            }
            const dx = packed[4 * i] - mx;
            const dy = packed[4 * i + 1] - my;
            const dz = packed[4 * i + 2] - mz;
            const q = dx * dx + dy * dy + dz * dz;
            sumSq += q;
            maxSq = Math.max(maxSq, q);
        }
        const { writer } = this;
        if (restart) {
            writer.set("iteration", 0);
            writer.set("settledCount", 0);
            writer.set("meanDisplacement", 0);
        }
        writer.set("centroid", [mx, my, mz, 0]);
        writer.set("min", [lo[0], lo[1], lo[2], 0]);
        writer.set("max", [hi[0], hi[1], hi[2], 0]);
        writer.set("rmsRadius", Math.sqrt(sumSq / live));
        writer.set("radius", Math.sqrt(maxSq));
    }

    /**
     * Whether setInert took this row out of the forces.
     * @param i - the row
     * @returns true for an inert row
     */
    private isInert(i: number): boolean {
        return this.inertWords !== null && maskTest(this.inertWords, i);
    }

    /**
     * How many rows below n are inert.
     * @returns the count
     */
    private inertCount(): number {
        let count = 0;
        for (let i = 0; i < this.n; i++) {
            if (this.isInert(i)) {
                count++;
            }
        }
        return count;
    }

    /**
     * The words the device's fixed mask holds: the pins with every inert row OR-ed in, since an inert row never moves.
     * @returns the mask words
     */
    private heldWords(): U32 {
        const inert = this.inertWords;
        if (inert === null) {
            return this.fixedWords;
        }
        const held = this.fixedWords.slice();
        for (let w = 0; w < held.length && w < inert.length; w++) {
            held[w] |= inert[w];
        }
        return held;
    }

    /**
     * The weights binding of a load (3.10): "arcs" -> core.weights, "none" -> null, "column" -> the expanded array
     * registered with residency.array(expanded, "weights", snapshot), the previous array object reused when the
     * column and its version are unchanged (so the upload cache finds it).
     * @param snapshot - the snapshot
     * @param core - its core
     * @param resolved - model.inputs().weights
     * @returns the binding for the group-0 weights slot, or null
     */
    private resolveWeightsBinding(
        snapshot: GraphSnapshot,
        core: CoreBinding,
        resolved: ResolvedWeights,
    ): Binding | null {
        if (resolved.source === "arcs") {
            this.weightsUpload = null;
            return core.weights;
        }
        if (resolved.source === "none" || resolved.data === null || resolved.column === null) {
            this.weightsUpload = null;
            return null;
        }
        const previous = this.weightsUpload;
        const reusable =
            previous !== null &&
            previous.serial === snapshot.serial &&
            previous.column === resolved.column &&
            previous.version === resolved.column.version &&
            previous.data.length === resolved.data.length;
        const data = reusable ? previous.data : resolved.data;
        const upload = this.ctx.residency.array(data, "weights", snapshot);
        this.weightsUpload = {
            serial: snapshot.serial,
            column: resolved.column,
            version: resolved.column.version,
            data,
            upload,
        };
        return upload.binding;
    }

    /**
     * The ModelResources of a load.
     * @param core - the core
     * @param tiers - the degree tiers, or null when no row has degree >= 32
     * @param weights - the resolved weights binding
     * @param buffers - the buffers
     * @returns the resources
     */
    private makeResources(
        core: CoreBinding,
        tiers: DegreeTiers | null,
        weights: Binding | null,
        buffers: SimulationBuffers,
    ): ModelResources {
        const { bindings } = buffers;
        return {
            device: this.ctx.device,
            caps: this.ctx.caps,
            pipelines: this.ctx.pipelines,
            core,
            tiers,
            weights,
            n: this.n,
            dim: this.dimValue,
            tier: this.tierValue,
            ring: this.ring,
            pool: this.ctx.pool,
            buffer: (name: string): Binding => {
                const binding = bindings.get(name);
                if (binding === undefined) {
                    throw invalidArgument("name", name, [...bindings.keys()], `no simulation buffer named "${name}"`);
                }
                return binding;
            },
        };
    }

    /**
     * Chains the compile + bind promise the next step() awaits on the PREVIOUS one (binds are
     * serialized on `ready` for load() and setParams() alike, so a superseded load()'s bind either fails its
     * generation check before model.bind() or completes before its successor's bind starts -- it can never bind
     * the model to destroyed buffers AFTER the new bind finished). The previous promise's rejection is swallowed by
     * the chain (it belonged to the superseded generation); this promise's rejection is kept for the next step()
     * (the derived catch only silences the unhandled-rejection warning).
     * @param resources - the resources
     * @param overrides - the merged override set
     */
    private startBind(resources: ModelResources, overrides: Readonly<Record<string, number | boolean>>): void {
        const generation = this.generationValue;
        const run = (): Promise<void> => this.compileAndBind(resources, overrides, generation);
        const promise = this.ready.catch(() => undefined).then(run);
        void promise.catch(() => undefined);
        this.ready = promise;
    }

    /**
     * Chains a stage's bind (setClusters, setCollision, setDrawn) on `ready` WITHOUT swallowing its rejection: the
     * setters chain only while `resources` is set, so `ready` is this generation's own load bind, and a failure there
     * (E_DEVICE_INCORRECT, E_SHADER_COMPILE, E_OUT_OF_MEMORY) must still reach the next step() (issue #7203). A
     * superseded generation's rejection is dropped by submitBatch's stale check.
     * @param run - the stage bind
     */
    private chainStageBind(run: () => Promise<void>): void {
        const promise = this.ready.then(run);
        void promise.catch(() => undefined);
        this.ready = promise;
    }

    /**
     * assertDeviceComputes() then warm(model.specs()) then model.bind(); the await re-checks that the load is
     * current before binding.
     *
     * The device self-check sits HERE rather than in submitBatch (its first home) because this promise is the one
     * submitBatch already awaits before every batch: the check is therefore settled before the simulation can
     * submit a single iteration, yet costs the frame loop nothing per batch. An extra await on the per-batch path
     * moves the moment a submission becomes visible to a step() issued in the same tick, which is precisely what
     * coalescing is measured on (test/layouts/frame-loop.test.ts, "a coalesced step() returns the same promise").
     * A device that computes incorrectly rejects this promise, so the first step() rejects E_DEVICE_INCORRECT
     * before any position is written; a check that could not RUN rejects with its own error, unchanged.
     * @param resources - the resources
     * @param overrides - the merged override set
     * @param generation - the generation the bind belongs to
     */
    private async compileAndBind(
        resources: ModelResources,
        overrides: Readonly<Record<string, number | boolean>>,
        generation: number,
    ): Promise<void> {
        await assertDeviceComputes(this.ctx);
        const subgroups = this.ctx.caps.features.has("subgroups");
        // One compile round for every pipeline the first batch needs: the K2 tiers of this graph and the drawn ring
        // compile with the model's specs instead of one round each after them (issue #10909).
        const specs = this.model.specs(overrides, subgroups);
        const output = this.drawnRows;
        const drawn = output !== null && output.rows.length === 4 * resources.n ? DrawnStage.specs() : [];
        await this.ctx.pipelines.warm([...specs, ...attractionTierSpecs(resources, specs), ...drawn]);
        if (this.stateValue !== "loaded" || generation !== this.generationValue) {
            return;
        }
        await this.model.bind(resources, overrides);
        await this.bindClusters(resources, generation);
        await this.bindCollision(resources, generation);
        await this.bindDrawn(resources, generation);
    }

    /**
     * Compiles and attaches the cluster stage when communities are set and none runs; a load or a setClusters(null) that
     * overtook the compile drops the result.
     * @param resources - the resources
     * @param generation - the generation the bind belongs to
     */
    private async bindClusters(resources: ModelResources, generation: number): Promise<void> {
        if (this.clusters === null || this.clusterStage !== null) {
            return;
        }
        const wanted = (): boolean =>
            this.stateValue === "loaded" && generation === this.generationValue && this.clusters !== null;
        const stage = await ClusterStage.create(resources, CLUSTER_LAW[this.model.kind]);
        if (!wanted()) {
            stage.dispose();
            return;
        }
        this.clusterStage = stage;
        this.clustersDirty = true;
        this.model.afterAttraction = (pass, offset): void => {
            stage.record(pass, offset);
        };
    }

    /** Uploads changed communities before a batch records. */
    private flushClusters(): void {
        const { clusters, clusterStage } = this;
        if (clusters !== null && clusterStage !== null && this.clustersDirty) {
            clusterStage.update(clusters.communities);
            this.clustersDirty = false;
        }
    }

    /** Detaches the cluster stage; its buffers return to the pool once the batches reading them are done. */
    private dropClusterStage(): void {
        const stage = this.clusterStage;
        if (stage !== null) {
            this.clusterStage = null;
            this.model.afterAttraction = null;
            this.afterInFlight(() => {
                stage.dispose();
            });
        }
    }

    /**
     * Compiles and attaches the collision stage when a collision is set and none runs; a load or a setCollision(null)
     * that overtook the compile drops the result.
     * @param resources - the resources
     * @param generation - the generation the bind belongs to
     */
    private async bindCollision(resources: ModelResources, generation: number): Promise<void> {
        if (this.collision === null || this.collisionStage !== null) {
            return;
        }
        const wanted = (): boolean =>
            this.stateValue === "loaded" && generation === this.generationValue && this.collision !== null;
        const stage = await CollisionStage.create(resources);
        if (!wanted()) {
            stage.dispose();
            return;
        }
        this.collisionStage = stage;
        this.collisionDirty = true;
        this.collisionRadiiDirty = true;
        this.model.afterIntegrate = (pass: GPUComputePassEncoder): void => {
            stage.record(pass);
        };
    }

    /**
     * Uploads a changed collision before a batch records.
     * @returns the running stage, or null
     */
    private flushCollision(): CollisionStage | null {
        const { collision, collisionStage } = this;
        if (collision !== null && collisionStage !== null && this.collisionDirty) {
            collisionStage.update(collision, this.collisionRadiiDirty);
            this.collisionDirty = false;
            this.collisionRadiiDirty = false;
        }
        return collisionStage;
    }

    /**
     * Compiles and attaches the drawn ring when one is asked for and none runs; a load or a setDrawn() that
     * overtook the compile drops the result.
     * @param resources - the resources
     * @param generation - the generation the bind belongs to
     */
    private async bindDrawn(resources: ModelResources, generation: number): Promise<void> {
        const output = this.drawnRows;
        if (output === null || this.drawnStage !== null || output.rows.length !== 4 * resources.n) {
            return;
        }
        const stage = await DrawnStage.create(resources, output.slots);
        if (this.stateValue !== "loaded" || generation !== this.generationValue || this.drawnRows !== output) {
            stage.dispose();
            return;
        }
        this.drawnStage = stage;
        stage.write(0, output.rows, false);
        if (this.drawnTransform !== null) {
            stage.transform(this.drawnTransform);
        }
        if (this.drawnSkip !== null) {
            stage.setSkip(this.drawnSkip);
        }
    }

    /** Detaches the drawn ring; its buffers return to the pool once the batches writing them are done. */
    private dropDrawnStage(): void {
        const stage = this.drawnStage;
        this.landedDrawnValue = null;
        this.landedDrawnTransformValue = null;
        this.landedDrawnRowsValue = null;
        this.spare(this.landedBytes);
        this.landedBytes = null;
        this.landedEnvelopeValue = null;
        if (stage !== null) {
            this.drawnStage = null;
            this.afterInFlight(() => {
                stage.dispose();
            });
        }
    }

    /** Detaches the collision stage; its buffers return to the pool once the batches reading them are done. */
    private dropCollisionStage(): void {
        const stage = this.collisionStage;
        if (stage !== null) {
            this.collisionStage = null;
            this.model.afterIntegrate = null;
            this.afterInFlight(() => {
                stage.dispose();
            });
        }
    }

    // ---------------------------------------------------------------- private: inspect and debug runs

    /**
     * inspect(name): flush, read the named buffer back, Uint32Array for the u32 buffers (U32_BUFFER_NAMES), Float32Array otherwise.
     * @param name - a shared or BufferSpec name
     * @returns the words
     */
    private async inspectBuffer(name: string): Promise<Float32Array | Uint32Array> {
        this.assertLoaded();
        const { buffers } = this;
        const binding = buffers?.bindings.get(name);
        if (buffers === null || binding === undefined) {
            throw invalidArgument(
                "name",
                name,
                buffers === null ? [] : [...buffers.bindings.keys()],
                `inspect("${name}"): no such buffer`,
            );
        }
        await this.flush();
        const bytes = await this.ctx.readback.read(binding.buffer, binding.size, undefined, binding.offset);
        return U32_BUFFER_NAMES.has(name) ? new Uint32Array(bytes) : new Float32Array(bytes);
    }

    /**
     * debugRunStages(upTo): one iteration truncated after a stage, submitted alone after flush(), awaited through
     * a header readback; never advances the counters or the FA2_FLAG_FIRST flag.
     * @param upTo - a model stage name
     */
    private async runStages(upTo: string): Promise<void> {
        this.assertLoaded();
        if (!this.model.stages.includes(upTo)) {
            throw invalidArgument(
                "upTo",
                upTo,
                [...this.model.stages],
                `debugRunStages("${upTo}"): not a stage of ${this.model.kind}`,
            );
        }
        if (this.n === 0) {
            return;
        }
        await this.flush();
        await this.ready;
        await this.ctx.allocator.check();
        this.assertLoaded();
        const buffers = this.requireBuffers();
        const { device } = this.ctx;
        if (this.fixedDirty) {
            device.queue.writeBuffer(buffers.fixed, 0, this.heldWords());
            this.fixedDirty = false;
        }
        this.flushStateWrites(buffers.state);
        const slot = this.ring.reserve(1);
        this.ring.write(
            slot,
            this.model.params,
            this.paramsForSlot(this.iterationsSubmitted, 0, this.firstPending ? FA2_FLAG_FIRST : 0),
        );
        this.ring.flush();
        const batch = new CommandBatch(this.ctx, `${this.label}/debug`, this.generationValue);
        this.model.recordIteration(batch, slot, this.tierValue, upTo);
        batch.endPass();
        batch.readback(buffers.state, 0, STATE_HEADER_BYTES);
        const submitted = batch.submit();
        this.lastSubmittedBatchIdValue = submitted.id;
        await submitted.readback;
    }

    // ---------------------------------------------------------------- private: lifecycle

    /**
     * Device loss: every pending promise rejects E_DEVICE_LOST, the simulation is disposed.
     * @param info - the loss info
     */
    private onDeviceLost(info: GPUDeviceLostInfo): void {
        if (this.stateValue === "disposed") {
            return;
        }
        const error = new WebGpuGraphError("E_DEVICE_LOST", `device lost (${info.reason}): ${info.message}`, {
            reason: info.reason,
            message: info.message,
        });
        const pending = this.pending.splice(0);
        this.stateValue = "disposed";
        for (const record of pending) {
            record.stale = true;
            record.reject(error);
        }
        this.teardown();
    }

    /** Releases everything once: pending batches discarded, buffers and ring destroyed, pool trimmed, listener unregistered. */
    private teardown(): void {
        if (this.torndown) {
            return;
        }
        this.torndown = true;
        this.discardPending();
        // the readbacks go with the simulation, not with whatever still references it
        this.spareBytes.length = 0;
        this.landedBytes = null;
        this.landedDrawnRowsValue = null;
        this.destroyBuffers();
        this.afterInFlight(() => {
            this.ring.destroy();
            this.model.dispose?.();
        });
        if (this.ctx.state === "ready") {
            this.ctx.pool.trim();
        }
        this.unregisterLost();
        this.core = null;
        this.snapshot = null;
        this.owner = null;
        this.weightsUpload = null;
    }

    /** E_DISPOSED after dispose() or device loss. */
    private assertNotDisposed(): void {
        if (this.stateValue === "disposed") {
            throw disposedError(this.label);
        }
    }

    /** E_NOT_LOADED before load(), E_DISPOSED after dispose(). */
    private assertLoaded(): void {
        if (this.stateValue === "created") {
            throw new WebGpuGraphError("E_NOT_LOADED", `${this.label}: load() first`, { state: "created" });
        }
        this.assertNotDisposed();
    }
}
