import { detCos, detPow, detSin, INVALID_INDEX, type NodeMask } from "@graphty/graph-format";
import ngraphCreateLayout, { Body, Layout as NGraphLayout } from "ngraph.forcelayout";
import createGraph, { Graph as NGraph, Link as NGraphLink, Node as NGraphNode } from "ngraph.graph";
import random from "ngraph.random";
import { z } from "zod";

import { defineOptions, type OptionsSchema } from "../config";
import { getDefaults } from "../config/OptionsSchema";
import { NGRAPH_SPRING_LENGTH } from "../constants/layoutConstants";
import type { Edge } from "../Edge";
import type { Node, NodeIdType } from "../Node";
import { wholeGraph } from "../session/working/graphs";
import {
    clusterByOption,
    clusterCentroids,
    type ClusterPoint,
    clusterStrengthOption,
    readBodyCommunities,
    sameCommunities,
} from "./clusterForce";
import { COOLING_FLOOR, coolingIterationsOption } from "./coolingOption";
import type { D3RowSource, RowExtent } from "./D3GraphLayoutEngine";
import {
    edgeEndsFollowNodes,
    EdgePosition,
    type EdgeRow,
    heldEdgeProblems,
    LayoutEngine,
    Position,
    type RowBodies,
} from "./LayoutEngine";
import { createPhysicsSimulator } from "./ngraphPhysics";
import { nodeGapFrontOption, nodeGapOption } from "./nodeGapOptions";
import { seedSchema } from "./seedOption";

/**
 * Zod-based options schema for NGraph Force Layout. The defaults are ngraph.forcelayout's own,
 * the values the simulation runs with when an option is not passed. They once said 30, 0.0008,
 * -1.2, 0.02 and 20 while ngraph ran 10, 0.8, -12, 0.9 and 0.5, so a reader who saw "30" and asked
 * for 80 got eight times the spring length and a drawing that never formed groups.
 */
const ngraphLayoutOptionsSchema = defineOptions({
    clusterBy: clusterByOption,
    clusterStrength: clusterStrengthOption,
    dim: {
        schema: z.number().int().min(2).max(3).default(3),
        meta: {
            label: "Dimensions",
            description: "Layout dimensionality (2D or 3D)",
        },
    },
    springLength: {
        schema: z.number().positive().default(NGRAPH_SPRING_LENGTH),
        meta: {
            label: "Spring Length",
            description: "Ideal spring length between connected nodes",
        },
    },
    springCoefficient: {
        schema: z.number().positive().default(0.8),
        meta: {
            label: "Spring Coefficient",
            description: "Spring stiffness coefficient",
            step: 0.1,
            advanced: true,
        },
    },
    gravity: {
        schema: z.number().default(-12),
        meta: {
            label: "Gravity",
            description: "Gravity strength (negative for repulsion)",
            step: 1,
        },
    },
    theta: {
        schema: z.number().positive().default(0.8),
        meta: {
            label: "Theta",
            description: "Barnes-Hut approximation parameter",
            step: 0.1,
            advanced: true,
        },
    },
    dragCoefficient: {
        schema: z.number().positive().default(0.9),
        meta: {
            label: "Drag Coefficient",
            description: "Velocity damping coefficient",
            step: 0.05,
            advanced: true,
        },
    },
    timeStep: {
        schema: z.number().positive().default(0.5),
        meta: {
            label: "Time Step",
            description: "Simulation time step size",
            step: 0.1,
            advanced: true,
        },
    },
    coolingIterations: coolingIterationsOption,
    nodeGap: nodeGapOption,
    nodeGapFront: nodeGapFrontOption,
    packComponents: {
        schema: z.boolean().default(false),
        meta: {
            label: "Pack Components",
            description:
                "Once the layout settles, set each separate piece of the graph (nodes joined to nothing else) in rows, " +
                "largest first, instead of where the forces left it. Off, pieces drift as far apart as the forces push them",
            advanced: true,
        },
    },
    seed: {
        schema: seedSchema,
        meta: {
            label: "Random Seed",
            description: "Seed for reproducible layout",
            advanced: true,
        },
    },
});

/** Steps the mean movement may go without falling below {@link STALL_PROGRESS} of its least before the time step shortens. */
const STALL_STEPS = 50;
/** The share of its least that the mean movement must fall below to count as settling. */
const STALL_PROGRESS = 0.9;
/** A stalled window whose bodies end less than this share of the path they walked from where they began is swinging in place. */
const STALL_WANDER = 0.6;
/** What a stalled simulation's time step is multiplied by. */
const STALL_COOLING = 0.8;

/** How many extra sweeps a forced stop, or a stop at an overlap standoff, may spend pushing overlapping nodes apart. */
const MAX_FINAL_SWEEPS = 100;

/** The clear space packed components keep round each other, in spring lengths. */
const PACK_MARGIN = 1;
/** How wide a row of packed components runs, against the side of a square that holds them all. */
const PACK_ROW_WIDTH = 1.3;

/** The mass of a group following its members: small enough that it pushes and pulls nothing. */
const FOLLOWER_MASS = 1e-9;
/** A grid cell and the cells around it, in 3D and in a plane. */
const NEIGHBOURS: readonly (readonly [number, number, number])[] = [-1, 0, 1].flatMap((x) =>
    [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((z) => [x, y, z] as const)),
);
const NEIGHBOURS_FLAT = NEIGHBOURS.filter(([, , z]) => z === 0);
/** Spreads the directions of coincident pairs evenly around the circle. */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/**
 * One grid cell's key. A collision of two cells only costs a few extra comparisons.
 * @param x - Column.
 * @param y - Row.
 * @param z - Layer.
 * @returns The key.
 */
function cellKey(x: number, y: number, z: number): number {
    return (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0;
}

/**
 * What this engine keeps on each ngraph link: every edge between its pair, `Edge` or edge row
 * (by edge id), and the pair's key.
 */
interface PairData {
    edges: Set<Edge>;
    rows: Set<string>;
    row: Map<NodeIdType, NGraphLink>;
    key: NodeIdType;
}

/**
 * The data a link carries.
 * @param link - an ngraph link this engine made
 * @returns its edges and where it is filed in `pairLinks`
 */
function pairOf(link: NGraphLink): PairData {
    return link.data as PairData;
}

/** The seed ngraph.forcelayout hard-codes for its own generator, kept for an unseeded layout's start. */
const NGRAPH_OWN_SEED = 42;

/**
 * How many spring lengths a new body's start box spans per body along each axis, in 3D and in 2D.
 * Measured on 2026-11-21: wider, the first frame after an open draws nodes closer to their settled
 * size; narrower, the layout settles in fewer steps. At these values a 40-node tree is first drawn
 * under twice its settled size (test/browser/open-first-frame.test.ts) and every graph in
 * test/layout/ngraph-settle-budget.test.ts settles within its step budget; 2D at 1 took Les
 * Miserables a quarter more steps.
 */
const START_SPREAD_3D = 1;
const START_SPREAD_2D = 0.75;

/**
 * The steps after which the force layout is called at rest whatever is still moving: a body nothing pulls on (a node
 * with no edges) is pushed outward for ever and never lets the movement fall under the settle threshold. Its
 * accelerated driver stops at the same step (`LayoutManager`).
 */
export const NGRAPH_MAX_STEPS = 1000;

/**
 * NGraph force-directed layout engine using ngraph.forcelayout
 */
export class NGraphEngine extends LayoutEngine implements RowBodies {
    static readonly type: string = "ngraph";
    static readonly maxDimensions: number = 3;
    static readonly zodOptionsSchema: OptionsSchema = ngraphLayoutOptionsSchema;
    /** Accepts a scope: a held node is a pinned body in ngraph's own simulation. */
    static override readonly scoped: boolean = true;
    ngraph: NGraph;
    ngraphLayout: NGraphLayout<NGraph>;

    /**
     * Get dimension-specific options for NGraph layout
     * @param dimension - The desired dimension (2 or 3)
     * @returns Options object with dim parameter
     */
    static getOptionsForDimension(dimension: 2 | 3): object {
        return { dim: dimension };
    }
    nodeMapping = new Map<Node, NGraphNode>();
    /**
     * The bodies of rows drawn with no `Node`, under renderPath "batched", keyed by node id: a freeze
     * renumbers rows, an id stays. See {@link NGraphEngine.addRows}.
     */
    private readonly rowNodes = new Map<NodeIdType, NGraphNode>();
    /** Where a row body finds its row and publishes, once rows were added. */
    private rowSource: D3RowSource | null = null;
    /** The ids of the follower rows drawn with no `Node`, as the last hold read them. */
    private readonly rowFollowers = new Set<NodeIdType>();
    edgeMapping = new Map<Edge, NGraphLink>();
    /** The link carrying each edge stored with no `Edge`, by edge id. See {@link NGraphEngine.addEdgeRows}. */
    private readonly rowLinks = new Map<string, NGraphLink>();
    /**
     * The middle of the box a new body starts in: the origin, or after a removal the middle of the
     * bodies left. A removal leaves its survivors where the larger drawing had them, far from the
     * origin, and a body started at the origin was pulled across the old drawing's width: each add
     * after removing most of a 3,214-node graph took hundreds of steps (issue #9421).
     */
    private placeAround = { x: 0, y: 0, z: 0 };
    /** A body left since {@link placeAround} was read: read it again before the next placement. */
    private placeAroundStale = false;
    /** The one link between two nodes, keyed by both ids in the order the first edge gave them. */
    private readonly pairLinks = new Map<NodeIdType, Map<NodeIdType, NGraphLink>>();
    _settled = true;
    _stepCount = 0;
    _lastMoves: number[] = [];
    /** The configured time step, which {@link NGraphEngine.coolWhenStalled} shortens and a restart restores. */
    private readonly timeStep: number;
    /** The time step as {@link NGraphEngine.coolWhenStalled} left it, before `coolingIterations` scales it. */
    private stalledStep: number;
    /** `coolingIterations`, or null for none. */
    private readonly coolingIterations: number | null;
    /** The least mean movement since the stall window began, the most ever, and the steps since it fell. */
    private leastMovement = Infinity;
    private mostMovement = 0;
    private stalledSteps = 0;
    /**
     * Steps in a row the simulation has been at rest with `nodeGap` still finding overlaps and its
     * mean movement no longer falling (below {@link STALL_PROGRESS} of the least since the count
     * began): the springs pulling a pair back together as fast as the sweep pushes it apart.
     */
    private overlapStandoffSteps = 0;
    /** The least mean movement since {@link NGraphEngine.overlapStandoffSteps} began counting. */
    private overlapStandoffLeast = Infinity;
    /** How far the bodies walked since the stall window began, and where each one began it. */
    private stallPath = 0;
    private readonly stallStart = new Map<Body, { x: number; y: number; z: number }>();
    /** The least space between two drawn surfaces, or null to let nodes overlap. */
    private readonly nodeGap: number | null = null;
    /** Whether `nodeGap` ignores depth: see the option. */
    private readonly nodeGapFront: boolean = false;
    /** Whether a settled layout sets its connected components in rows: see the option. */
    private readonly packComponents: boolean = false;
    /** Reused by {@link NGraphEngine.separate}: each body, its radius and whether it may move. */
    private readonly bodies: { x: number; y: number; z?: number }[] = [];
    private radii = new Float64Array(0);
    /** Each body's half-size plus half the gap on x, y and z, three per body. */
    private reaches = new Float64Array(0);
    /** 1 for a body drawn round, which is kept apart as a sphere; 0 for one kept apart as a box. */
    private round = new Uint8Array(0);
    private movable = new Uint8Array(0);
    private readonly cells = new Map<number, number[]>();
    /** What `clusterBy` names, or null for no pull. */
    private readonly clusterBy: string | null = null;
    private readonly clusterStrength: number = 1;
    /** The last read of `clusterBy`, and each member's body and community, in the same order. */
    private communities = new Map<NodeIdType, number>();
    private clusterBodies: Body[] = [];
    private clusterPoints: ClusterPoint[] = [];
    private clusterOf: number[] = [];
    private clusterCount = 0;
    /** The nodes changed since `clusterBy` was read. */
    private clustersStale = true;
    /**
     * Places each new node with no neighbor to start beside: from `seed` when it is set, otherwise from
     * ngraph's own fixed 42. See {@link NGraphEngine.place}.
     */
    private readonly placement: { rng: ReturnType<typeof random>; dim: number; seeded: boolean };

    /**
     * Create an NGraph layout engine
     * @param config - Configuration options for the NGraph simulation
     */
    constructor(config: object = {}) {
        super();
        // A multigraph, so ngraph never merges links by its own string key: `"1" -> 1` beside
        // `1 -> 1` are different pairs. Parallel edges between one pair share ONE link (see
        // addEdge), which this engine counts itself in `pairLinks`.
        this.ngraph = createGraph({ multigraph: true });

        // The declared defaults first, so what the catalog publishes is what the simulation runs.
        const typedConfig: Record<string, unknown> = getDefaults(ngraphLayoutOptionsSchema);
        for (const [key, value] of Object.entries(config)) {
            if (value !== undefined) {
                typedConfig[key] = value;
            }
        }

        // Build ngraph configuration from provided config
        const ngraphConfig: Record<string, unknown> = {
            dimensions: typedConfig.dim !== undefined ? typedConfig.dim : 3,
            // ngraph's own simulator compiles its physics with `new Function`, which a strict
            // Content-Security-Policy refuses; this one runs the same code compiled ahead of time.
            createSimulator: createPhysicsSimulator,
        };

        // Map from layout config to ngraph parameters
        if (typedConfig.springLength !== undefined) {
            ngraphConfig.springLength = typedConfig.springLength;
        }

        if (typedConfig.springCoefficient !== undefined) {
            ngraphConfig.springCoefficient = typedConfig.springCoefficient;
        }

        if (typedConfig.gravity !== undefined) {
            ngraphConfig.gravity = typedConfig.gravity;
        }

        if (typedConfig.theta !== undefined) {
            ngraphConfig.theta = typedConfig.theta;
        }

        if (typedConfig.dragCoefficient !== undefined) {
            ngraphConfig.dragCoefficient = typedConfig.dragCoefficient;
        }

        if (typedConfig.timeStep !== undefined) {
            ngraphConfig.timeStep = typedConfig.timeStep;
        }

        // ngraph.forcelayout never reads a generator from its settings: it seeds its own with a
        // hard-coded 42, so every seed used to give the same picture. A seeded layout therefore
        // places each node itself, from this generator, before the simulation moves it.
        const seeded = typeof typedConfig.seed === "number";
        this.placement = {
            rng: random(seeded ? (typedConfig.seed as number) : NGRAPH_OWN_SEED),
            dim: ngraphConfig.dimensions as number,
            seeded,
        };

        if (typeof typedConfig.nodeGap === "number") {
            this.nodeGap = typedConfig.nodeGap;
        }

        this.nodeGapFront = typedConfig.nodeGapFront === true;
        this.packComponents = typedConfig.packComponents === true;

        this.timeStep = typedConfig.timeStep as number;
        this.stalledStep = this.timeStep;
        this.coolingIterations =
            typeof typedConfig.coolingIterations === "number" ? typedConfig.coolingIterations : null;
        this.ngraphLayout = ngraphCreateLayout(this.ngraph, ngraphConfig);
        if (typeof typedConfig.clusterBy === "string") {
            this.clusterBy = typedConfig.clusterBy;
            this.clusterStrength = typedConfig.clusterStrength as number;
            this.ngraphLayout.simulator.addForce("cluster", () => {
                this.pullClusters();
            });
        }
    }

    /**
     * Initialize the layout engine
     *
     * NGraph layout is initialized in the constructor and doesn't require
     * additional async initialization.
     */
    async init(): Promise<void> {
        // No-op - NGraph layout is ready after construction
    }

    /**
     * Advance the NGraph simulation by one step
     */
    step(): void {
        if (this.clustersStale && this.clusterBy !== null) {
            this.readClusters();
        }

        if (this.coolingIterations !== null) {
            // A restart cools again from the start: see unsettle().
            const cooled = Math.min(this._stepCount, this.coolingIterations) / this.coolingIterations;
            this.ngraphLayout.simulator.settings.timeStep = this.stalledStep * detPow(COOLING_FLOOR, cooled);
        }

        const ngraphSettled = this.ngraphLayout.step();
        const { lastMove } = this.ngraphLayout;
        const nodeCount = this.nodeMapping.size + this.rowNodes.size;
        const ratio = nodeCount > 0 ? lastMove / nodeCount : 0;

        this._stepCount++;

        // Keep track of last 10 moves for averaging
        this._lastMoves.push(ratio);
        if (this._lastMoves.length > 10) {
            this._lastMoves.shift();
        }

        // Calculate average movement over last 10 steps
        const avgMovement =
            this._lastMoves.length > 0 ? this._lastMoves.reduce((a, b) => a + b, 0) / this._lastMoves.length : 0;

        // Use a more forgiving threshold or force settling after many steps
        const customThreshold = 0.05; // More forgiving than ngraph's 0.01

        // With `nodeGap` set the simulation is not at rest while two nodes still overlap; the last
        // step before a forced stop pushes them apart until none do.
        const resting = ngraphSettled || avgMovement <= customThreshold;
        if (!resting) {
            this.coolWhenStalled(avgMovement);
        }

        const overlaps = this.separate(!resting);
        this.countOverlapStandoff(resting && overlaps > 0, avgMovement);
        this._settled =
            (resting && overlaps === 0) ||
            this.overlapStandoffSteps >= STALL_STEPS ||
            this._stepCount >= NGRAPH_MAX_STEPS;
        if (this._settled) {
            this.finishSettling(overlaps);
        }

        // KEPT DELIBERATELY, even though `LayoutManager` publishes after every step batch as
        // well. This engine is driven directly, with no manager, by
        // `test/layout/layout-positions.test.ts`, which is what pins that a simulation's own
        // coordinates reach the shared array. The duplicate copy is the price of that being
        // testable without a renderer; an engine that never publishes is still correct, which is
        // what the layout extension test pins from the other side.
        this.publishPositions();
    }

    /**
     * On the step that settles: push apart what still overlaps, then pack the components when asked to.
     * @param overlaps How many pairs of nodes still overlapped after this step's separation.
     */
    private finishSettling(overlaps: number): void {
        if (overlaps > 0) {
            for (let sweep = 0; sweep < MAX_FINAL_SWEEPS && this.separate() > 0; sweep++) {
                // Each sweep resolves what the one before it pushed into a neighbor.
            }
        }
        if (this.packComponents) {
            this.pack();
        }
    }

    /**
     * Set the connected components in rows from the top, largest first (most nodes; the first loaded on a tie), each
     * row {@link PACK_ROW_WIDTH} times the side of a square holding them all, every component kept as the forces drew
     * it and {@link PACK_MARGIN} spring lengths clear of its neighbors; the whole keeps the center the forces left it
     * at. Packed again whenever the layout settles. Packs nothing while any body is pinned or follows a
     * group, which it would carry away from what holds it.
     */
    private pack(): void {
        const parent = new Map<NodeIdType, NodeIdType>();
        const root = (id: NodeIdType): NodeIdType => {
            let at = id;
            while (parent.get(at) !== at) {
                at = parent.get(at) as NodeIdType;
            }
            // point the whole path at the root, so a long chain is walked once, not once per member
            for (let step = id; step !== at;) {
                const next = parent.get(step) as NodeIdType;
                parent.set(step, at);
                step = next;
            }
            return at;
        };
        let held = false;
        this.ngraph.forEachNode((node) => {
            parent.set(node.id, node.id);
            held ||= this.ngraphLayout.isNodePinned(node) || this.ngraphLayout.getBody(node.id)?.mass === FOLLOWER_MASS;
        });
        if (held || parent.size < 2) {
            return;
        }
        this.ngraph.forEachLink((link) => {
            parent.set(root(link.fromId), root(link.toId));
        });

        const pieces = new Map<NodeIdType, Body[]>();
        for (const id of parent.keys()) {
            const body = this.ngraphLayout.getBody(id);
            if (body !== undefined) {
                const key = root(id);
                const piece = pieces.get(key);
                if (piece === undefined) {
                    pieces.set(key, [body]);
                } else {
                    piece.push(body);
                }
            }
        }
        if (pieces.size < 2) {
            return;
        }

        const margin = PACK_MARGIN * this.ngraphLayout.simulator.settings.springLength;
        // loops, not Math.min(...xs): a spread past about 120,000 bodies overflows the call stack (#11874)
        const boxes = [...pieces.values()].map((bodies) => {
            let [x, y, right, top] = [Infinity, Infinity, -Infinity, -Infinity];
            for (const { pos } of bodies) {
                x = Math.min(x, pos.x);
                y = Math.min(y, pos.y);
                right = Math.max(right, pos.x);
                top = Math.max(top, pos.y);
            }
            return { bodies, x, y, w: right - x + margin, h: top - y + margin };
        });
        // a stable sort, so a tie keeps load order
        boxes.sort((a, b) => b.bodies.length - a.bodies.length);
        const all = boxes.flatMap((box) => box.bodies);
        const center = [
            all.reduce((t, b) => t + b.pos.x, 0) / all.length,
            all.reduce((t, b) => t + b.pos.y, 0) / all.length,
        ];
        // one box per component, so as many as there are nodes: a fold, not a spread
        const width = boxes.reduce(
            (widest, box) => Math.max(widest, box.w),
            PACK_ROW_WIDTH * Math.sqrt(boxes.reduce((t, box) => t + box.w * box.h, 0)),
        );
        let [x, y, rowHeight] = [0, 0, 0];
        const moves = boxes.map((box) => {
            if (x > 0 && x + box.w > width) {
                [x, y, rowHeight] = [0, y + rowHeight, 0];
            }
            // rows run down the page from the top, y up
            const move = { box, dx: x - box.x, dy: -y - box.h - box.y };
            x += box.w;
            rowHeight = Math.max(rowHeight, box.h);
            return move;
        });
        const [cx, cy] = [
            moves.reduce((t, m) => t + m.box.bodies.reduce((u, b) => u + b.pos.x + m.dx, 0), 0) / all.length,
            moves.reduce((t, m) => t + m.box.bodies.reduce((u, b) => u + b.pos.y + m.dy, 0), 0) / all.length,
        ];
        for (const { box, dx, dy } of moves) {
            for (const body of box.bodies) {
                body.setPosition(body.pos.x + dx + center[0] - cx, body.pos.y + dy + center[1] - cy, body.pos.z);
            }
        }
    }

    /**
     * One sweep that pushes apart every two nodes closer than their drawn radii plus `nodeGap`,
     * moving the simulation's own bodies so the next step starts from there. A pinned node is not
     * moved; its partner takes the whole push. Pairs are found through a grid of cells one
     * largest diameter wide, so each node is compared with its neighbors, not with every node.
     *
     * WHILE THE SIMULATION IS STILL SPREADING a graph whose nodes cannot yet fit in the space it
     * spans is left alone: every node starts within half a spring length of the origin, and
     * pushing ten thousand of them apart there compared each with hundreds of others, four times
     * the step's own cost, for an arrangement the forces were about to undo.
     * @param whileSpreading - Skip the sweep when the nodes do not fit in the space they span.
     * @returns How many pairs overlapped (1 for a skipped sweep); 0 when `nodeGap` is unset.
     */
    private separate(whileSpreading = false): number {
        const gap = this.nodeGap;
        if (gap === null) {
            return 0;
        }

        const count = this.nodeMapping.size + this.rowNodes.size;
        const extent = this.gather(gap);
        const size = 2 * extent.largest;
        if (size <= 0) {
            return 0;
        }

        // Seen from the front, depth does not keep two nodes apart: only x and y are compared.
        const flat = this.nodeGapFront || this.ngraphLayout.simulator.settings.dimensions !== 3;
        // Each node's cell against the cells the arrangement spans: fewer cells than nodes is a
        // graph still packed together.
        const span = (extent.x / size) * (extent.y / size) * (flat ? 1 : extent.z / size);
        if (whileSpreading && span < count) {
            return 1;
        }

        this.bucketBodies(size, flat);
        let overlaps = 0;
        for (let i = 0; i < count; i++) {
            overlaps += this.pushNeighbours(i, size, flat);
        }

        return overlaps;
    }

    /**
     * Read every body, its radius plus half the gap and whether it may move.
     * @param gap - The gap.
     * @returns The largest radius and how far the bodies spread on each axis.
     */
    private gather(gap: number): { largest: number; x: number; y: number; z: number } {
        const count = this.nodeMapping.size + this.rowNodes.size;
        if (this.radii.length < count) {
            this.radii = new Float64Array(count);
            this.reaches = new Float64Array(3 * count);
            this.round = new Uint8Array(count);
            this.movable = new Uint8Array(count);
        }

        const { bodies, radii, reaches, round, movable } = this;
        bodies.length = 0;
        let largest = 0;
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        const add = (ngraphNode: NGraphNode, size: RowExtent, follower: boolean): void => {
            const i = bodies.length;
            const b = this.ngraphLayout.getNodePosition(ngraphNode.id);
            bodies.push(b);
            radii[i] = size.radius + gap / 2;
            // A round node is a sphere; anything else (a box, a tall cylinder, a torus) is kept
            // apart by its bounding box, which one radius over- or under-states (#2668).
            round[i] = size.half === null ? 1 : 0;
            reaches[3 * i] = (size.half?.x ?? size.radius) + gap / 2;
            reaches[3 * i + 1] = (size.half?.y ?? size.radius) + gap / 2;
            reaches[3 * i + 2] = (size.half?.z ?? size.radius) + gap / 2;
            movable[i] = this.ngraphLayout.isNodePinned(ngraphNode) ? 0 : 1;
            // A group following its members encloses them: it is not kept apart from them.
            if (follower) {
                radii[i] = 0;
                reaches.fill(0, 3 * i, 3 * i + 3);
            }

            largest = Math.max(largest, radii[i], reaches[3 * i], reaches[3 * i + 1], reaches[3 * i + 2]);
            const at = [b.x, b.y, b.z ?? 0];
            for (let axis = 0; axis < 3; axis++) {
                min[axis] = Math.min(min[axis], at[axis]);
                max[axis] = Math.max(max[axis], at[axis]);
            }
        };

        for (const [node, ngraphNode] of this.nodeMapping) {
            const half = node.roundRadius === null ? node.drawnHalfExtents : null;
            add(ngraphNode, { radius: node.layoutRadius, half }, this.isFollower(node.index));
        }

        // A row drawn with no `Node` (renderPath "batched") is sized from the row table, as its `Node` would be.
        for (const [id, ngraphNode] of this.rowNodes) {
            const size = this.rowSource?.extentOf?.(id) ?? null;
            add(ngraphNode, size ?? { radius: 0, half: null }, this.rowFollowers.has(id));
        }

        return { largest, x: max[0] - min[0], y: max[1] - min[1], z: max[2] - min[2] };
    }

    /**
     * Put every body in its grid cell.
     * @param size - The cell size.
     * @param flat - Whether depth is ignored.
     */
    private bucketBodies(size: number, flat: boolean): void {
        const { cells, bodies } = this;
        // Emptied, not rebuilt; dropped when nodes have wandered into many more cells than there are.
        if (cells.size > 4 * bodies.length) {
            cells.clear();
        }

        for (const bucket of cells.values()) {
            bucket.length = 0;
        }

        for (let i = 0; i < bodies.length; i++) {
            const b = bodies[i];
            const key = cellKey(
                Math.floor(b.x / size),
                Math.floor(b.y / size),
                flat ? 0 : Math.floor((b.z ?? 0) / size),
            );
            let bucket = cells.get(key);
            if (!bucket) {
                bucket = [];
                cells.set(key, bucket);
            }

            bucket.push(i);
        }
    }

    /**
     * Push one body apart from every later body in its own and the neighboring cells.
     * @param i - The body.
     * @param size - The cell size.
     * @param flat - Whether depth is ignored.
     * @returns How many of those pairs overlapped.
     */
    private pushNeighbours(i: number, size: number, flat: boolean): number {
        const a = this.bodies[i];
        const cx = Math.floor(a.x / size);
        const cy = Math.floor(a.y / size);
        const cz = flat ? 0 : Math.floor((a.z ?? 0) / size);
        let overlaps = 0;
        for (const [dx, dy, dz] of flat ? NEIGHBOURS_FLAT : NEIGHBOURS) {
            for (const j of this.cells.get(cellKey(cx + dx, cy + dy, cz + dz)) ?? []) {
                if (j > i && this.push(i, j, flat)) {
                    overlaps++;
                }
            }
        }

        return overlaps;
    }

    /**
     * Push two bodies apart when they are closer than their radii allow.
     * @param i - One body's index.
     * @param j - The other's.
     * @param flat - Whether the layout is two-dimensional.
     * @returns True when they overlapped.
     */
    private push(i: number, j: number, flat: boolean): boolean {
        const a = this.bodies[i];
        const b = this.bodies[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dz = flat ? 0 : (b.z ?? 0) - (a.z ?? 0);
        if (this.round[i] === 0 || this.round[j] === 0) {
            return this.pushBoxes(i, j, flat, [dx, dy, dz]);
        }

        const least = this.radii[i] + this.radii[j];
        const squared = dx * dx + dy * dy + dz * dz;
        if (squared >= least * least) {
            return false;
        }

        const wa = this.movable[i];
        const wb = this.movable[j];
        if (wa + wb === 0) {
            return true;
        }

        let distance = Math.sqrt(squared);
        if (distance === 0) {
            // Two nodes on one point: a direction from their indices, so a seeded layout stays
            // the same from run to run.
            const angle = (i * GOLDEN_ANGLE + j) % (2 * Math.PI);
            dx = detCos(angle);
            dy = detSin(angle);
            dz = 0;
            distance = 1;
        }

        const share = (least - distance) / distance / (wa + wb);
        a.x -= dx * share * wa;
        a.y -= dy * share * wa;
        b.x += dx * share * wb;
        b.y += dy * share * wb;
        if (!flat) {
            a.z = (a.z ?? 0) - dz * share * wa;
            b.z = (b.z ?? 0) + dz * share * wb;
        }

        return true;
    }

    /**
     * Push two bodies apart when their bounding boxes overlap: along the axis they overlap least
     * on, by that much, which is the shortest move that parts them.
     * @param i - One body's index.
     * @param j - The other's.
     * @param flat - Whether depth is ignored.
     * @param d - The other's center minus the first's, per axis.
     * @returns True when they overlapped.
     */
    private pushBoxes(i: number, j: number, flat: boolean, d: number[]): boolean {
        const { reaches } = this;
        let axis = -1;
        let least = Infinity;
        for (let k = 0; k < (flat ? 2 : 3); k++) {
            const overlap = reaches[3 * i + k] + reaches[3 * j + k] - Math.abs(d[k]);
            if (overlap <= 0) {
                return false;
            }

            if (overlap < least) {
                least = overlap;
                axis = k;
            }
        }

        const wa = this.movable[i];
        const wb = this.movable[j];
        if (wa + wb === 0) {
            return true;
        }

        // Two centers level on that axis: a side from their indices, so a seeded layout stays
        // the same from run to run.
        const level = (i + j) % 2 === 0 ? 1 : -1;
        const sign = d[axis] === 0 ? level : Math.sign(d[axis]);
        const share = (sign * least) / (wa + wb);
        const key = (["x", "y", "z"] as const)[axis];
        const a = this.bodies[i];
        const b = this.bodies[j];
        a[key] = (a[key] ?? 0) - share * wa;
        b[key] = (b[key] ?? 0) + share * wb;

        return true;
    }

    /**
     * Whether `nodeGap` is set.
     * @returns True when the engine spaces nodes by their drawn size.
     * @internal
     */
    override get spacesBySize(): boolean {
        return this.nodeGap !== null;
    }

    /**
     * This engine holds a body for each row stored with no `Node`, and a link for each edge row.
     * @returns The engine itself.
     */
    protected override get rowTaker(): RowBodies {
        return this;
    }

    /**
     * A 2D/3D switch starts the simulation from the arrangement it replaces.
     * @returns True.
     * @internal
     */
    override get startsFromArrangement(): boolean {
        return true;
    }

    /**
     * Start the simulation again because a node's drawn size changed, when `nodeGap` keeps nodes
     * apart by that size: a node that grew after the layout came to rest may now cover another.
     * @returns True when the simulation was woken.
     */
    override wakeForResize(): boolean {
        if (this.nodeGap === null || !this._settled) {
            return false;
        }

        this.unsettle();
        return true;
    }

    /**
     * Step again from where the bodies are: the layout manager lifted them toward 3D.
     * @returns True: the simulation was woken.
     */
    override wakeForLift(): boolean {
        this.unsettle();
        return true;
    }

    /**
     * Read `clusterBy` again and start the simulation when the communities changed.
     * @returns True when the simulation was woken.
     */
    override wakeForClusters(): boolean {
        if (this.clusterBy === null || !this.readClusters()) {
            return false;
        }

        this.unsettle();
        return true;
    }

    /**
     * Read `clusterBy` and note each member's body.
     * @returns True when the communities changed.
     */
    private readClusters(): boolean {
        this.clustersStale = false;
        const read = readBodyCommunities(
            this.clusterBy as string,
            this.nodeMapping.keys(),
            this.rowNodes.keys(),
            this,
            (row) => this.isFollower(row),
        );
        const same = sameCommunities(read, this.communities);
        this.communities = read;
        this.clusterBodies = [...read.keys()].map((id) => this.ngraphLayout.getBody(id) as Body);
        this.clusterPoints = this.clusterBodies.map((body) => body.pos);
        this.clusterOf = [...read.values()];
        this.clusterCount = new Set(this.clusterOf).size;
        return !same;
    }

    /** The cluster force, ngraph's spring of rest length 0 to the centroid: spring-electrical's law on the accelerator. */
    private pullClusters(): void {
        const { clusterBodies: bodies, clusterOf, clusterStrength } = this;
        const centroids = clusterCentroids(
            this.clusterPoints,
            clusterOf,
            this.clusterCount,
            (member) => bodies[member].mass,
        );
        const coefficient = clusterStrength * this.ngraphLayout.simulator.settings.springCoefficient;
        bodies.forEach(({ force, mass, pos }, member) => {
            const at = 3 * clusterOf[member];
            const pull = coefficient * mass;
            force.x += pull * (centroids[at] - pos.x);
            force.y += pull * (centroids[at + 1] - pos.y);
            if (pos.z !== undefined && force.z !== undefined) {
                force.z += pull * (centroids[at + 2] - pos.z);
            }
        });
    }

    /**
     * Copy the simulation's node coordinates into the shared position array.
     *
     * `ngraphLayout.getNodePosition` hands back the body's own position object rather than a copy,
     * so this reads it in place and allocates nothing -- which is the point of overriding the base,
     * whose default would build one object per node per step. In two dimensions ngraph carries no
     * z at all, and the row is published flat rather than left unplaced.
     */
    override publishPositions(): void {
        const { rows, coords } = this.publishScratch(this.nodeMapping.size + this.rowNodes.size);
        let count = 0;
        let first: Node | undefined;
        for (const [node, ngraphNode] of this.nodeMapping) {
            first ??= node;
            this.copyBody(ngraphNode.id, node.index, count++, rows, coords);
        }

        const snapshot = this.rowNodes.size > 0 && this.rowSource ? wholeGraph(this.rowSource) : undefined;
        for (const id of snapshot === undefined ? [] : this.rowNodes.keys()) {
            const row = snapshot?.ids.indexOf(id) ?? INVALID_INDEX;
            if (row !== INVALID_INDEX) {
                this.copyBody(id, row, count++, rows, coords);
            }
        }

        this.publishColumn(first ?? this.rowSource?.positions, rows, coords, count);
    }

    /**
     * The box the last publish left the rows in: one {@link LayoutEngine.publishColumn} per publish.
     * @returns The box, or null.
     * @internal
     */
    override publishedBounds(): Readonly<Float64Array> | null {
        return this.lastPublishedBox();
    }

    /**
     * Copy one body's position into the publish scratch, flat when ngraph carries no z.
     * @param id - The body's ngraph id.
     * @param row - Its row.
     * @param at - Its entry in the scratch.
     * @param rows - The scratch's rows.
     * @param coords - The scratch's coordinates.
     */
    private copyBody(id: NodeIdType, row: number, at: number, rows: Float64Array, coords: Float64Array): void {
        const pos = this.ngraphLayout.getNodePosition(id);
        rows[at] = row;
        coords[3 * at] = pos.x;
        coords[3 * at + 1] = pos.y;
        coords[3 * at + 2] = pos.z ?? 0;
    }

    /**
     * Under renderPath "batched", give the simulation a body for each row drawn with no `Node`.
     * Such a row is sized for `nodeGap` from the row table and read for `clusterBy` by its row, and is never
     * pinned, since that is read from a `Node`; a hold reaches it by its row. A third party's
     * engine is handed `Node`s only.
     * @param ids - The rows' node ids.
     * @param source - Where a body finds its row at publish, and the element's array it publishes into.
     * @internal
     */
    addRows(ids: readonly NodeIdType[], source: D3RowSource): void {
        this.rowSource = source;
        this.clustersStale = true;
        for (const id of ids) {
            // An edge added first may already have made this body, placed by ngraph's own
            // unseeded generator; nothing has stepped yet, so the seed places it here either way.
            this.rowNodes.set(id, this.ngraph.addNode(id));
            this.place(id);
        }

        this.holdRowBodies();
        if (ids.length > 0) {
            this.unsettle();
        }
    }

    /**
     * Pin each held row body where the element's array has it and free the rest, and weigh each by whether its row
     * follows. A held row with no `Node` (renderPath "batched") is placed here, as a scoped layout places a held
     * `Node` before it holds it (`LayoutManager.applyHold`) (issue #10052).
     */
    private holdRowBodies(): void {
        const snapshot = this.rowNodes.size > 0 && this.rowSource ? wholeGraph(this.rowSource) : undefined;
        const at = { x: 0, y: 0, z: 0 };
        this.rowFollowers.clear();
        for (const [id, ngraphNode] of snapshot === undefined ? [] : this.rowNodes) {
            const row = snapshot?.ids.indexOf(id) ?? INVALID_INDEX;
            if (row !== INVALID_INDEX) {
                if (this.isHeld(row) && this.readRowPosition(row, at, this.rowSource?.positions)) {
                    this.moveRowBody(id, at);
                }

                this.ngraphLayout.pinNode(ngraphNode, this.isHeld(row));
                this.weigh(row, id);
                if (this.isFollower(row)) {
                    this.rowFollowers.add(id);
                }
            }
        }
    }

    /**
     * Check if the simulation has settled
     * @returns True if the simulation has settled
     */
    get isSettled(): boolean {
        return this._settled;
    }

    /**
     * Add a node to the NGraph simulation
     * @param n - The node to add
     */
    addNode(n: Node): void {
        const ngraphNode: NGraphNode = this.ngraph.addNode(n.id, { parentNode: n });
        this.nodeMapping.set(n, ngraphNode);
        this.clustersStale = true;
        // A row's `Node` built late takes over the row's body, where it already is: the
        // simulation is unchanged, so a settled one stays settled.
        const tookOver = this.rowNodes.delete(n.id);
        if (!tookOver) {
            this.place(n.id);
        }

        // A node that arrived after a scoped layout started is not one of its members.
        if (this.isHeld(n.index)) {
            this.ngraphLayout.pinNode(ngraphNode, true);
            this.weigh(n.index, n.id);
        }

        if (!tookOver) {
            this.unsettle();
        }
    }

    /**
     * Place a new body. Seeded, every body is placed from the seed. Unseeded, a body linked to one
     * already placed stays where ngraph put it, beside them, and any other is placed here.
     *
     * In a box that grows with the number of bodies, about a spring length per body along each
     * axis (see {@link START_SPREAD_3D}), as d3-force's phyllotaxis start grows with the square root
     * of its count. Ngraph's own rule drops a body with no placed neighbor within half a spring
     * length of the middle, so a graph loaded in one go started as one small dense ball, the camera
     * framed it, and the first frames after a file opened drew every node many times its settled
     * size until the layout had spread them (issue #9280). A box of ten spring lengths whatever the count was tried before: a
     * 20-node graph took four times as long to settle, and was drawn a few pixels wide while it did.
     * @param id - The body's ngraph id.
     * @param fresh - The body was just made by an edge to it, so its links lead to no placed neighbor.
     */
    private place(id: NodeIdType, fresh = false): void {
        const { rng, dim, seeded } = this.placement;
        if (!seeded && !fresh && (this.ngraph.getLinks(id)?.size ?? 0) > 0) {
            return;
        }

        if (this.placeAroundStale) {
            this.placeAroundStale = false;
            this.placeAround = this.middleOfBodies(id);
        }

        const { springLength } = this.ngraphLayout.simulator.settings;
        const perAxis = Math.pow(this.ngraph.getNodeCount(), 1 / dim) * (dim === 3 ? START_SPREAD_3D : START_SPREAD_2D);
        const side = springLength * Math.max(1, perAxis);
        const coord = (): number => (rng.nextDouble() - 0.5) * side;
        const x = this.placeAround.x + coord();
        const y = this.placeAround.y + coord();
        this.ngraphLayout.setNodePosition(id, x, y, dim === 3 ? this.placeAround.z + coord() : 0);
    }

    /**
     * The mean position of the bodies in the simulation, leaving one out.
     * @param skip - The id of the body being placed.
     * @returns Their middle; the origin when there are none.
     */
    private middleOfBodies(skip: NodeIdType): { x: number; y: number; z: number } {
        const sum = { x: 0, y: 0, z: 0 };
        let count = 0;
        this.ngraphLayout.forEachBody((body, bodyId) => {
            if (bodyId !== skip) {
                sum.x += body.pos.x;
                sum.y += body.pos.y;
                sum.z += body.pos.z ?? 0;
                count++;
            }
        });
        return count === 0 ? sum : { x: sum.x / count, y: sum.y / count, z: sum.z / count };
    }

    /**
     * Add an edge to the NGraph simulation
     * @param e - The edge to add
     */
    addEdge(e: Edge): void {
        const link = this.pairLink(e.srcId, e.dstId);
        pairOf(link).edges.add(e);
        this.edgeMapping.set(e, link);
        this.unsettle();
    }

    /**
     * Under renderPath "batched", put each edge stored with no `Edge` on its pair's link. A third
     * party's engine is handed `Edge`s only.
     * @param rows - The edges.
     * @internal
     */
    addEdgeRows(rows: readonly EdgeRow[]): void {
        for (const { key, source, target } of rows) {
            const link = this.pairLink(source, target);
            pairOf(link).rows.add(key);
            this.rowLinks.set(key, link);
        }

        if (rows.length > 0) {
            this.unsettle();
        }
    }

    /**
     * Hand an `Edge` built late for an edge stored with no `Edge` the link its row is already on, so
     * the simulation keeps its springs and does not unsettle for an edge it already pulls on.
     * @param key - The edge's id.
     * @param e - Its `Edge`.
     * @returns False when no link carries that id, and the `Edge` must be added instead.
     * @internal
     */
    adoptEdgeRow(key: string, e: Edge): boolean {
        const link = this.rowLinks.get(key);
        if (link === undefined) {
            return false;
        }

        this.rowLinks.delete(key);
        pairOf(link).rows.delete(key);
        pairOf(link).edges.add(e);
        this.edgeMapping.set(e, link);
        return true;
    }

    /**
     * Take edges that leave the graph with no `Edge` off their links, and drop a link left carrying none.
     * @param keys - The edges' ids; one on no link is skipped.
     * @internal
     */
    removeEdgeRows(keys: Iterable<string>): void {
        for (const key of keys) {
            const link = this.rowLinks.get(key);
            if (link !== undefined) {
                this.rowLinks.delete(key);
                pairOf(link).rows.delete(key);
                this.dropIfEmpty(link);
            }
        }
    }

    /**
     * The one link, and so one spring, between two nodes, made when they have none. A link per
     * edge made thirteen parallel emails thirteen springs while ngraph's damping stayed the same,
     * and a dense multigraph oscillated until the step budget stopped it.
     * @param source - One node's id.
     * @param target - The other's.
     * @returns The link.
     */
    private pairLink(source: NodeIdType, target: NodeIdType): NGraphLink {
        let link = this.pairLinks.get(source)?.get(target) ?? this.pairLinks.get(target)?.get(source);
        if (link === undefined) {
            let row = this.pairLinks.get(source);
            if (row === undefined) {
                row = new Map();
                this.pairLinks.set(source, row);
            }

            const data: PairData = { edges: new Set(), rows: new Set(), row, key: target };
            // An end with no body yet is made by addLink, and ngraph puts it near the middle or
            // beside the other end, placed the same way. Unseeded, it starts in the box instead;
            // seeded, its own row places it from the seed when it arrives.
            const fresh = this.placement.seeded
                ? []
                : [source, target].filter((id) => this.ngraph.getNode(id) === undefined);
            link = this.ngraph.addLink(source, target, data);
            row.set(target, link);
            for (const id of fresh) {
                this.place(id, true);
            }
        }

        return link;
    }

    /** Step again from the start. */
    private unsettle(): void {
        this._settled = false;
        this._stepCount = 0;
        this._lastMoves = [];
        this.stalledStep = this.timeStep;
        this.ngraphLayout.simulator.settings.timeStep = this.timeStep;
        this.leastMovement = Infinity;
        this.mostMovement = 0;
        this.stalledSteps = 0;
        this.overlapStandoffSteps = 0;
        this.overlapStandoffLeast = Infinity;
        this.stallPath = 0;
        this.stallStart.clear();
    }

    /**
     * Count the steps of a standoff between the forces and `nodeGap`: at rest, overlaps left, and
     * the movement no longer falling. Only the forced stop's final sweeps end one, so the stop
     * comes once it shows rather than at the step cap: the 43 OGDF boxes of the graphty app's
     * sample stopped moving long before it and still ran all 1000 steps, in 3D and again in 2D
     * (issue #10538). A drawing still drawing in stays on, so it ends where it would have.
     * @param overlapping - Whether this step was at rest with overlaps left.
     * @param avgMovement - The mean movement per node over the last steps.
     */
    private countOverlapStandoff(overlapping: boolean, avgMovement: number): void {
        if (!overlapping) {
            this.overlapStandoffSteps = 0;
            this.overlapStandoffLeast = Infinity;
        } else if (avgMovement < this.overlapStandoffLeast * STALL_PROGRESS) {
            this.overlapStandoffSteps = 0;
            this.overlapStandoffLeast = avgMovement;
        } else {
            this.overlapStandoffSteps++;
        }
    }

    /**
     * Shorten the time step when the simulation is swinging in place instead of coming to rest:
     * its movement has stopped falling AND the nodes end up close to where they started. ngraph
     * weighs each node by its degree and multiplies the push between two nodes by both weights,
     * so on a dense graph (Knuth's miles is complete: every node has 127 links and weighs 43)
     * the forces are so stiff that a step of the configured length overshoots, and the nodes
     * swing back and forth for good. A graph still coming to rest never stalls this long, and one
     * slowly unfolding (a long transit line) travels while it stalls; both run as configured.
     * @param avgMovement - The mean movement per node over the last steps.
     */
    private coolWhenStalled(avgMovement: number): void {
        const { settings } = this.ngraphLayout.simulator;
        // Each body moved `timeStep * velocity` this step: see ngraph's integrator.
        this.ngraphLayout.forEachBody((body) => {
            const { x, y, z = 0 } = body.velocity;
            this.stallPath += settings.timeStep * Math.hypot(x, y, z);
        });

        if (avgMovement > this.mostMovement || avgMovement < this.leastMovement * STALL_PROGRESS) {
            this.mostMovement = Math.max(this.mostMovement, avgMovement);
            this.restartStallWindow(avgMovement);
            return;
        }

        this.stalledSteps++;
        if (this.stalledSteps < STALL_STEPS) {
            return;
        }

        if (this.traveledInShape() < this.stallPath * STALL_WANDER) {
            this.stalledStep *= STALL_COOLING;
            settings.timeStep = this.stalledStep;
        }

        this.restartStallWindow(avgMovement);
    }

    /**
     * How far the bodies moved since the stall window began, leaving out what they all moved
     * together. A drift of the whole drawing changes no node's place in it: on political-blogs in
     * 3D (issue #7919) the largest component kept its shape from about step 400 while the whole of
     * it slid on at a fifth of a unit a step, so a stall that was swinging in place read as
     * traveling and the time step never shortened.
     * @returns The summed distance of each body from where it started, net of the mean displacement.
     */
    private traveledInShape(): number {
        const moves: [number, number, number][] = [];
        const drift = [0, 0, 0];
        this.ngraphLayout.forEachBody((body) => {
            const start = this.stallStart.get(body);
            if (start !== undefined) {
                const move: [number, number, number] = [
                    body.pos.x - start.x,
                    body.pos.y - start.y,
                    (body.pos.z ?? 0) - start.z,
                ];
                moves.push(move);
                drift[0] += move[0];
                drift[1] += move[1];
                drift[2] += move[2];
            }
        });
        const count = Math.max(moves.length, 1);
        const [dx, dy, dz] = drift.map((d) => d / count);
        return moves.reduce((sum, [x, y, z]) => sum + Math.hypot(x - dx, y - dy, z - dz), 0);
    }

    /**
     * Start watching for a stall from here: the least movement, the path walked and where each body is.
     * @param avgMovement - The mean movement per node over the last steps.
     */
    private restartStallWindow(avgMovement: number): void {
        this.leastMovement = avgMovement;
        this.stalledSteps = 0;
        this.stallPath = 0;
        this.stallStart.clear();
        this.ngraphLayout.forEachBody((body) => {
            this.stallStart.set(body, { x: body.pos.x, y: body.pos.y, z: body.pos.z ?? 0 });
        });
    }

    /**
     * Drop a link that carries no edge any more.
     * @param link - The link.
     */
    private dropIfEmpty(link: NGraphLink): void {
        const { edges, rows, row, key } = pairOf(link);
        if (edges.size === 0 && rows.size === 0) {
            this.ngraph.removeLink(link);
            row.delete(key);
            this._settled = false;
        }
    }

    /**
     * Get the current position of a node
     * @param n - The node to get position for
     * @returns The node's position coordinates
     */
    getNodePosition(n: Node): Position {
        const ngraphNode = this._getMappedNode(n);
        const pos = this.ngraphLayout.getNodePosition(ngraphNode.id);

        // A node whose row is unplaced or missing falls through to the simulation's own body,
        // which is the object ngraph itself mutates -- see setNodePosition, which writes straight
        // into it.
        return this.publishOnRead(n, pos.x, pos.y, pos.z ?? 0) ?? pos;
    }

    /**
     * Take the position array as this engine's own: each `Node`'s body, and each row's with no
     * `Node`, which a `Node` built later takes where it is.
     */
    override loadArrangement(): void {
        super.loadArrangement();
        const snapshot = this.rowNodes.size > 0 && this.rowSource ? wholeGraph(this.rowSource) : undefined;
        const at = { x: 0, y: 0, z: 0 };
        for (const id of snapshot === undefined ? [] : this.rowNodes.keys()) {
            if (this.readRowPosition(snapshot?.ids.indexOf(id) ?? INVALID_INDEX, at, this.rowSource?.positions)) {
                this.moveRowBody(id, at);
            }
        }
    }

    /**
     * Move a row body to a position.
     * @param id - The row's id.
     * @param at - Where the element's array has the row.
     */
    private moveRowBody(id: NodeIdType, at: Required<Position>): void {
        const pos = this.ngraphLayout.getNodePosition(id);
        pos.x = at.x;
        pos.y = at.y;
        // A 2D engine holds its bodies on the plane, whatever Z the array carries.
        pos.z = this.ngraphLayout.simulator.settings.dimensions === 3 ? at.z : 0;
    }

    /**
     * Set a node's position in the simulation
     * @param n - The node to set position for
     * @param newPos - The new position coordinates
     */
    protected setNodePosition(n: Node, newPos: Position): void {
        const ngraphNode = this._getMappedNode(n);
        const currPos = this.ngraphLayout.getNodePosition(ngraphNode.id);
        // A 2D engine holds its bodies on the plane, whatever Z it is handed.
        const z = this.ngraphLayout.simulator.settings.dimensions === 3 ? (newPos.z ?? 0) : 0;
        currPos.x = newPos.x;
        currPos.y = newPos.y;
        currPos.z = z;
        // A drag is a placement like any other, so it lands in the shared array immediately rather
        // than waiting for a step that a settled simulation may never run. It is a PLACEMENT and
        // not a layout step, so it writes even onto a pinned row: a reader must be able to move a
        // node they have pinned.
        this.writeNodePosition(n, newPos.x, newPos.y, z, "placement");
    }

    /**
     * Get the position of an edge based on its endpoint positions
     * @param e - The edge to get position for
     * @returns The edge's source and destination positions
     */
    getEdgePosition(e: Edge): EdgePosition {
        // From the edge's own endpoints: the link it shares may run the other way.
        this._getMappedEdge(e);
        const from = this.ngraphLayout.getNodePosition(e.srcId);
        const to = this.ngraphLayout.getNodePosition(e.dstId);
        return {
            src: { x: from.x, y: from.y, z: from.z },
            dst: { x: to.x, y: to.y, z: to.z },
        };
    }

    /**
     * Get all nodes in the simulation
     * @returns Iterable of nodes
     */
    get nodes(): Iterable<Node> {
        // ...is this cheating?
        return this.nodeMapping.keys();
    }

    /**
     * Get all edges in the simulation
     * @returns Iterable of edges
     */
    get edges(): Iterable<Edge> {
        return this.edgeMapping.keys();
    }

    /**
     * Pin a node to its current position
     * @param n - The node to pin
     */
    protected pin(n: Node): void {
        const ngraphNode = this._getMappedNode(n);
        this.ngraphLayout.pinNode(ngraphNode, true);
    }

    /**
     * Holds a node still for the duration of a drag, as a pinned body with no velocity left, without pinning it.
     *
     * Unheld, ngraph kept integrating the body between pointer moves: its velocity (up to one unit a step) carried the
     * node on along the line of sight while the pointer moved it across, so a node dragged while the layout ran slid
     * away from the reader.
     * @param n - The node the pointer has taken.
     */
    beginDrag(n: Node): void {
        const ngraphNode = this._getMappedNode(n);
        this.ngraphLayout.pinNode(ngraphNode, true);
        const body = this.ngraphLayout.getBody(ngraphNode.id);
        if (body !== undefined) {
            body.velocity.x = 0;
            body.velocity.y = 0;
            body.velocity.z = 0;
        }
    }

    /**
     * Gives the node back to the simulation, unless the drop pins it or it was pinned or held already.
     * @param n - The node the pointer has let go of.
     * @param pin - True when the drag ends in a pin.
     */
    endDrag(n: Node, pin: boolean): void {
        this.ngraphLayout.pinNode(this._getMappedNode(n), pin || n.isPinned() || this.isHeld(n.index));
    }

    /**
     * Unpin a node to allow it to move freely
     * @param n - The node to unpin
     */
    protected unpin(n: Node): void {
        const ngraphNode = this._getMappedNode(n);
        // A node a scoped layout is holding stays pinned: the hold is not the reader's pin to lift.
        this.ngraphLayout.pinNode(ngraphNode, this.isHeld(n.index));
    }

    /**
     * Give a group that follows its members a body that pulls and pushes nothing: ngraph's
     * repulsion is proportional to both bodies' masses, so a mass this small is no force at all.
     * Zero would divide by zero in its quadtree's center of mass. A body that stops following
     * gets ngraph's own mass back.
     * @param row - The body's row.
     * @param id - Its ngraph id.
     */
    private weigh(row: number, id: NodeIdType): void {
        const body = this.ngraphLayout.getBody(id);
        if (body === undefined) {
            return;
        }

        if (this.isFollower(row)) {
            body.mass = FOLLOWER_MASS;
        } else if (body.mass === FOLLOWER_MASS) {
            body.mass = 1 + (this.ngraph.getLinks(id)?.size ?? 0) / 3;
        }
    }

    /**
     * Holds the nodes a scoped layout may not move, as pinned bodies. A node that is no longer
     * held is released unless the reader pinned it.
     * @param mask - One bit per row to hold, or null to hold nothing.
     * @param rows - How many rows the mask covers.
     */
    override setHoldMask(mask: NodeMask | null, rows: number): void {
        super.setHoldMask(mask, rows);
        for (const [node, ngraphNode] of this.nodeMapping) {
            this.ngraphLayout.pinNode(ngraphNode, this.isHeld(node.index) || node.isPinned());
            this.weigh(node.index, ngraphNode.id);
        }

        this.holdRowBodies();
    }

    /**
     * Take a node out of the simulation, and the links ngraph drops with it.
     *
     * `ngraph.removeNode` removes the node's links too, so the element's own edge mapping drops
     * the edge behind each of the node's links -- otherwise `getEdgePosition` would ask
     * ngraph for the position of a link it has already forgotten.
     * @param n - the node leaving the graph
     */
    override removeNode(n: Node): void {
        const ngraphNode = this.nodeMapping.get(n);
        if (!ngraphNode) {
            return;
        }

        this.dropBody(ngraphNode);
        this.nodeMapping.delete(n);
    }

    /**
     * Under renderPath "batched", take out the bodies of rows that leave the graph with no `Node`;
     * otherwise each would stay in the simulation and keep pushing the others.
     * @param ids - The rows' node ids; an id with no row body is skipped.
     * @internal
     */
    removeRows(ids: Iterable<NodeIdType>): void {
        for (const id of ids) {
            const ngraphNode = this.rowNodes.get(id);
            if (ngraphNode !== undefined) {
                this.rowNodes.delete(id);
                this.dropBody(ngraphNode);
            }
        }
    }

    /**
     * Take a body and its links out of ngraph.
     * @param ngraphNode - The body.
     */
    private dropBody(ngraphNode: NGraphNode): void {
        this.clustersStale = true;

        // The node's own links, not every link: each carries the edges between its pair.
        for (const link of ngraphNode.links ?? []) {
            const { edges, rows, row, key } = pairOf(link);
            for (const edge of edges) {
                this.edgeMapping.delete(edge);
            }

            for (const edgeRow of rows) {
                this.rowLinks.delete(edgeRow);
            }

            row.delete(key);
        }

        this.ngraph.removeNode(ngraphNode.id);
        this._settled = false;
        this.placeAroundStale = true;
    }

    /**
     * Take an edge out of the simulation. See {@link NGraphEngine.removeNode}.
     * @param e - the edge leaving the graph
     */
    override removeEdge(e: Edge): void {
        const link = this.edgeMapping.get(e);
        if (!link) {
            return;
        }

        this.edgeMapping.delete(e);
        pairOf(link).edges.delete(e);
        this.dropIfEmpty(link);
    }

    /**
     * Strict state: {@link LayoutEngine.edgeProblems}, and each edge on a link that carries it,
     * which ngraph still holds.
     * @param drawn - The edges the element draws.
     * @returns One sentence per problem.
     */
    protected override edgeProblems(drawn: ReadonlyMap<string, Edge>): string[] {
        const problems = heldEdgeProblems(this.edgeMapping.keys(), drawn);
        for (const [edge, link] of this.edgeMapping) {
            if (!pairOf(link).edges.has(edge)) {
                problems.push(`edge ${edge.id} maps to a link that does not carry it`);
            }

            if (this.ngraph.getLinkById(link.id) !== link) {
                problems.push(`edge ${edge.id} maps to a link its graph no longer holds`);
            }
        }

        for (const [key, link] of this.rowLinks) {
            if (!pairOf(link).rows.has(key) || this.ngraph.getLinkById(link.id) !== link) {
                problems.push(`edge row ${key} maps to a link that does not carry it`);
            }
        }

        return problems;
    }

    private _getMappedNode(n: Node): NGraphNode {
        const ngraphNode = this.nodeMapping.get(n);
        if (!ngraphNode) {
            throw new Error("Internal error: Node not found in NGraphEngine");
        }

        return ngraphNode;
    }

    private _getMappedEdge(e: Edge): NGraphLink {
        const ngraphNode = this.edgeMapping.get(e);
        if (!ngraphNode) {
            throw new Error("Internal error: Edge not found in NGraphEngine");
        }

        return ngraphNode;
    }
}

edgeEndsFollowNodes(NGraphEngine);
