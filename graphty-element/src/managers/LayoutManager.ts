import { mulberry32 } from "@graphty/algorithms";
import {
    type GraphSnapshot,
    INVALID_INDEX,
    makeMask,
    maskSet,
    maskTest,
    type NodeMask,
    type U32,
} from "@graphty/graph-format";
import type {
    ForceAtlas2Options,
    FruchtermanReingoldOptions,
    SimulationType,
    SpringElectricalOptions,
} from "@graphty/layout";
import { z } from "zod";

import type { AccelerationController } from "../acceleration/AccelerationController";
import { resolveLayoutWeight } from "../algorithms/input/weight";
import { layoutAlias, layoutDescriptor } from "../catalog/layouts";
import { resolveOptionValues } from "../catalog/options";
import type { AuthoredLayoutDescriptor, Scope, ScopeInput } from "../catalog/types";
import type { GraphLayoutBehavior } from "../config/GraphBehavior";
import { type OptionsSchema, toZodSchema } from "../config/OptionsSchema";
import type { NodeGroup } from "../data/groups";
import { WRITABLE_LANE } from "../data/lane";
import { isStorableCoordinate, POSITION_COMPONENTS } from "../data/positions";
import type { Edge } from "../Edge";
import { GraphtyError, isGraphtyError } from "../errors";
import type { GraphSnapshotReplacedEvent, LayoutChangedEvent, LayoutWarningEvent } from "../events";
import { type D3RowSource, type RowExtent } from "../layout/D3GraphLayoutEngine";
import { FixedLayout } from "../layout/FixedLayoutEngine";
import { ForceAtlas2Layout } from "../layout/ForceAtlas2LayoutEngine";
import { laidGroupMargins } from "../layout/groupMargins";
import { labelBounds, paddedBox, sizedGroupBox } from "../layout/groupSizing";
import {
    type EdgeRow,
    LayoutEngine,
    layoutEngineInternals,
    type LayoutEngineStatics,
    laysEdgeRoutes,
    simpleLayoutInternals,
    StaticLayoutEngine,
} from "../layout/LayoutEngine";
import { NGRAPH_MAX_STEPS, NGraphEngine } from "../layout/NGraphLayoutEngine";
import {
    SIMULATION_CAPABILITY,
    type SimulationEngineInit,
    type SimulationEngineOptions,
    SimulationLayoutEngine,
} from "../layout/SimulationLayoutEngine";
import {
    SnapshotLayoutEngine,
    snapshotLayoutInternals,
    type SnapshotLayoutWarning,
} from "../layout/SnapshotLayoutEngine";
import { SpringElectricalLayout } from "../layout/SpringElectricalLayoutEngine";
import { SpringLayout } from "../layout/SpringLayoutEngine";
import { GraphtyLogger, type Logger } from "../logging/GraphtyLogger.js";
import type { Node, NodeIdType } from "../Node";
import type { RowExtent as TableExtent } from "../render/RowTable";
import { unknownLayout } from "../session/commands/layout";
import type { LayoutChoice } from "../session/project/state";
import { reportCaught, strictStateEnabled, strictViolation } from "../session/project/strict";
import type { LayoutMotion } from "../session/types";
import { wholeGraph } from "../session/working/graphs";
import type { WorkingView } from "../session/working/view";
import { isDefinedLayout } from "../simple/defineLayout";
import type { Styles } from "../Styles";
import { transitionsOf } from "../transitions/LayoutTransitionRunner";
import { type DataManager, dataManagerInternals, type LayoutEdgeRows, noLayoutEdgeRows } from "./DataManager";
import type { EventManager } from "./EventManager";
import type { GraphContext } from "./GraphContext";
import type { Manager } from "./interfaces";
import { pendingWorkOf } from "./PendingWork";
import { viewLog } from "./viewLog";

/**
 * The largest batch a pre-step chunk submits.
 *
 * It is the GPU package's own `MAX_ITERATIONS_PER_STEP` (`src/constants.ts`), declared here
 * rather than imported: the peer is optional, and the core may not reach it.
 */
const MAX_ITERATIONS_PER_STEP_CHUNK = 256;

/**
 * Under reduced motion, the most steps a running layout takes unseen before it is drawn anyway, so
 * a layout that never settles still shows its progress -- in jumps, never a glide.
 */
const MAX_UNSEEN_STEPS = 600;

/**
 * The published option schema each simulation type is configured through.
 *
 * ONE DECLARATION, not two. Each of the three engines used to carry a second, stricter Zod object
 * beside the schema the catalog publishes, and the two could disagree -- ForceAtlas2's `gravity`
 * was positive in one and positive in the other while the Storybook slider offered zero. What a
 * reader is offered, what a picker renders and what the element validates are now the same
 * declaration. `"fruchtermanReingold"` is the layout package's own spelling of the simulation the
 * element registers as `"spring"`, so the two share one schema.
 */
const SIMULATION_OPTION_SCHEMAS: Readonly<Record<SimulationType, OptionsSchema>> = {
    forceatlas2: ForceAtlas2Layout.zodOptionsSchema,
    fruchtermanReingold: SpringLayout.zodOptionsSchema,
    spring: SpringLayout.zodOptionsSchema,
    "spring-electrical": SpringElectricalLayout.zodOptionsSchema,
};

/**
 * The scene-unit radius a simulation's arrangement is published at when its layout publishes no
 * control for it.
 *
 * ForceAtlas2 and Spring both declare `scalingFactor` with this default, so both land in the
 * same envelope as the element's fourteen one-shot layouts, which publish a unit ball times their
 * own `scalingFactor` of 100. Spring-electrical declares none and is not refitted at all: see
 * {@link resolveSimulationOptions}.
 */
const DEFAULT_SCALING_FACTOR = 100;

/**
 * The engine that draws the default force arrangement on the processor: `ngraph.forcelayout`.
 *
 * It is the element's default layout, so it is the arrangement a reader who chooses nothing sees.
 */
const FORCE_CPU_ENGINE = NGraphEngine.type;

/**
 * The engine that draws the same arrangement on an accelerator.
 *
 * ONE ARRANGEMENT, TWO DRIVERS. `spring-electrical` IS ngraph's force model -- ngraph's option
 * names and defaults, Coulomb repulsion, Hooke springs, ngraph's drag and its semi-implicit Euler
 * step -- computed on hardware, and its oracle is cross-checked against `ngraph.forcelayout`
 * itself. Until this routing existed the two did not know about each other: the default layout was
 * ngraph and therefore never reached an accelerator, and `spring-electrical` could only be had by
 * a consumer who knew to ask for it by name, which is the consumer writing hardware detection the
 * element is supposed to own.
 */
const FORCE_ACCELERATED_ENGINE = SpringElectricalLayout.type;

/** The accelerator member the accelerated driver needs, which is what the controller plans over. */
const FORCE_ACCELERATED_CAPABILITY = SIMULATION_CAPABILITY[SpringElectricalLayout.simulationType];

/**
 * The graph size from which the default force arrangement is worth handing to an accelerator.
 *
 * MEASURED, on this repository's `ngraph.forcelayout` at the element's own settings, as the
 * minimum over 15-40 steps of one `step()` (the full table is in
 * `design/decisions/2026-09-27-the-default-force-layout-has-two-drivers.md`): 0.13 ms at 100
 * nodes, 0.5-0.7 ms at 300, 2.6-3.8 ms at 1,000, 7.2-9.1 ms at 2,000, 16-29 ms at 5,000, 47-75 ms
 * at 10,000 and 1.8-2.4 s at 100,000. An accelerated layout iteration of the same size costs
 * 0.72 ms at 10,000 nodes and 5.4 ms at a million, so the accelerator is ahead from about a
 * thousand nodes and further ahead at every size above it.
 *
 * Two thousand rather than a thousand, because a rebuild and a graph upload are not free and
 * because below this the CPU driver still fits a frame: at 2,000 nodes ngraph's median step is
 * 12-13 ms, which no longer does. It also keeps the DEFAULT PICTURE unchanged for every graph
 * small enough to look at closely -- the two drivers agree to within a quarter on the edge-length
 * distribution of a 150-node graph, which is close but not identical, and a reader who never
 * asked for hardware should not have their small graph redrawn by it.
 *
 * The `required` policy ignores it, for the reason `AccelerationController.plan` ignores its own
 * per-capability floors under that policy: the consumer has said hardware or nothing, and a
 * benchmark of the small end of the curve has to be able to reach the device.
 */
const FORCE_ACCELERATED_MIN_NODES = 2000;

/** Where a node starts. */
interface Place {
    readonly x: number;
    readonly y: number;
    readonly z: number;
}

/**
 * Every option any of the three simulation layouts publishes, once Zod has applied its defaults.
 *
 * One shape rather than three, because the mapping below is one function: a key a given type does
 * not publish is simply absent after that type's schema has parsed.
 */
interface ParsedSimulationOptions {
    scalingFactor?: number;
    maxIter?: number | null;
    jitterTolerance?: number;
    scalingRatio?: number;
    gravity?: number;
    strongGravity?: boolean;
    distributedAction?: boolean;
    linlog?: boolean;
    dissuadeHubs?: boolean;
    barnesHut?: boolean;
    barnesHutTheta?: number;
    weighted?: boolean;
    nodeMass?: Readonly<Record<string, number>> | string | null;
    k?: number | null;
    iterations?: number;
    springLength?: number;
    springCoefficient?: number;
    dragCoefficient?: number;
    timeStep?: number;
    coolingIterations?: number | null;
    scale?: number;
    dim?: 2 | 3;
    seed?: number | null;
    clusterBy?: string | null;
    clusterStrength?: number;
    nodeGap?: number | null;
    nodeGapFront?: boolean;
}

/**
 * The iteration cap of a spring-electrical layout with `nodeGap` and no `maxIter` of its own: a spring pulling against a
 * collision never stops moving, so without one that run would never end. The ngraph engine's cap for the same reason.
 */
const NODE_GAP_MAX_ITERATIONS = NGRAPH_MAX_STEPS;

/**
 * The options the accelerated driver draws ngraph's arrangement with when it stands in for ngraph
 * ({@link FORCE_ACCELERATED_ENGINE}): ngraph's own, and ngraph's step cap when they set no `maxIter`. ngraph calls
 * itself at rest after {@link NGRAPH_MAX_STEPS} steps; uncapped, its stand-in ran for good on a graph with a node no
 * edge holds, pushed outward every step, and the camera framing it backed away with it until every node was smaller
 * than a pixel and nothing on screen held still (issue #11311). `spring-electrical` asked for by name keeps its own
 * meaning of no `maxIter`: no cap.
 * @param type - The layout the consumer asked for.
 * @param driver - The engine that draws it.
 * @param options - The consumer's options.
 * @returns The options the driver is built with.
 */
function standInOptions(type: string, driver: string, options: Record<string, unknown>): Record<string, unknown> {
    if (type !== FORCE_CPU_ENGINE || driver !== FORCE_ACCELERATED_ENGINE || (options.maxIter ?? null) !== null) {
        return options;
    }

    return { ...options, maxIter: NGRAPH_MAX_STEPS };
}

/**
 * Turn the options a reader set into the options the chosen simulation takes.
 *
 * The names differ in three places, and each difference is a name the element published before the
 * simulation seam existed: ForceAtlas2's `scalingFactor` is the simulation's `scale` (both are the
 * multiplier the arrangement is published in scene units at), its `weighted` boolean is the
 * simulation's `weight`, which reads `true` as the snapshot's own weight column, and `nodeSize` is
 * not offered at all -- the published schema never carried it, and an accelerator refuses any
 * value but null, so a layout that took one would build on the CPU and fail on the GPU.
 * @param type - Which simulation is being configured.
 * @param options - The published options as the consumer set them.
 * @returns The type's own options, ready for `createSimulation`.
 */
function simulationModel(
    type: SimulationType,
    options: ParsedSimulationOptions,
): ForceAtlas2Options | FruchtermanReingoldOptions | SpringElectricalOptions {
    const common = { dim: options.dim, seed: options.seed };

    switch (type) {
        case "forceatlas2":
            return {
                ...common,
                scale: options.scalingFactor,
                maxIter: options.maxIter ?? undefined,
                jitterTolerance: options.jitterTolerance,
                scalingRatio: options.scalingRatio,
                gravity: options.gravity,
                strongGravity: options.strongGravity,
                distributedAction: options.distributedAction,
                linlog: options.linlog,
                dissuadeHubs: options.dissuadeHubs,
                barnesHutOptimize: options.barnesHut,
                barnesHutTheta: options.barnesHutTheta,
                weight: options.weighted,
                nodeMass: options.nodeMass,
                nodeSize: null,
            };
        case "fruchtermanReingold":
        case "spring":
            // BOTH of Spring's published multipliers, because both were live and they multiplied:
            // the one-shot layout fitted its arrangement into a box of `scale`, and the element
            // then published every coordinate multiplied by `scalingFactor`. The simulation has
            // one, so it is handed their product -- and so is the bridge, as the radius it
            // publishes at: see {@link publishedRadius}, without which the refit would swallow
            // `scale` whole and a published control would do nothing a reader could see.
            return {
                ...common,
                scale: (options.scalingFactor ?? 1) * (options.scale ?? 1),
                k: options.k,
                iterations: options.iterations,
            };
        case "spring-electrical":
            return {
                ...common,
                scale: options.scale,
                maxIter: options.maxIter ?? ((options.nodeGap ?? null) === null ? null : NODE_GAP_MAX_ITERATIONS),
                springLength: options.springLength,
                springCoefficient: options.springCoefficient,
                gravity: options.gravity,
                dragCoefficient: options.dragCoefficient,
                timeStep: options.timeStep,
                coolingIterations: options.coolingIterations,
            };
        default: {
            const never: never = type;
            throw new Error(`no option mapping for simulation type ${String(never)}`);
        }
    }
}

/**
 * The scene-unit radius a simulation layout's arrangement is published at.
 *
 * THE PRODUCT OF EVERY MULTIPLIER THE LAYOUT PUBLISHES, because the bridge's refit fits the
 * arrangement to exactly this radius and nothing else a reader sets can change the size after
 * that. Spring publishes a `scale` -- "Scale factor for the layout", with a slider behind it --
 * which reaches the simulation and sizes the arrangement it computes
 * in its own units; left out here, the refit would divide that size straight back out and the
 * control would move nothing on screen. Multiplied in, it means what it says, and it means the
 * same thing it meant when these layouts were one-shot engines: `scale` sized the arrangement
 * and `scalingFactor` scaled it into the scene.
 * @param declared - The published options, once Zod has applied the layout's defaults.
 * @returns The radius, in scene units.
 */
function publishedRadius(declared: ParsedSimulationOptions): number {
    return (declared.scalingFactor ?? DEFAULT_SCALING_FACTOR) * (declared.scale ?? 1);
}

/**
 * Turn what the consumer asked a simulation layout for into what the bridge runs on.
 *
 * `scalingFactor` travels twice over, and deliberately. The simulation gets it as `scale`, where
 * it sizes the seed and, in ForceAtlas2, the units the arrangement is computed in; the BRIDGE gets
 * it as the radius it publishes that arrangement at, which is the only one of the two a reader
 * sees in the picture. A layout that publishes no such control takes
 * {@link DEFAULT_SCALING_FACTOR}. What the bridge is given is {@link publishedRadius}, every
 * size multiplier the layout publishes rolled into one, because the refit fits the arrangement to
 * that radius and leaves no other way for a reader to change how big the graph comes out.
 *
 * The four knobs the frame loop needs -- `iterationsPerStep`, `maxInFlight`, `settleThreshold` and
 * `settleWindow` -- are NOT in any layout's published schema, because they are the same four for
 * every simulation and belong to how the element drives one rather than to the arrangement it
 * draws. They are read from the options a caller passed, where a per-layout value overrides the
 * behavior configuration, and `behavior.layout` is where a host sets them once for every layout.
 * @param type - Which simulation is being configured.
 * @param options - The merged layout options, as the consumer set them.
 * @param behavior - `behavior.layout`, which the frame-loop knobs default from.
 * @returns The resolved options.
 * @throws A `ZodError` when an option is outside the range its published schema declares.
 */
export function resolveSimulationOptions(
    type: SimulationType,
    options: Record<string, unknown>,
    behavior: GraphLayoutBehavior,
): SimulationEngineOptions {
    const declared = toZodSchema(SIMULATION_OPTION_SCHEMAS[type]).parse(options) as ParsedSimulationOptions;
    const explicit = typeof options.iterationsPerStep === "number" ? options.iterationsPerStep : undefined;
    const inFlight = typeof options.maxInFlight === "number" ? options.maxInFlight : undefined;

    return {
        model: simulationModel(type, declared),
        // SPRING-ELECTRICAL IS PUBLISHED AT ITS OWN SIZE, as ngraph is: it is the accelerated
        // driver of the same `force` arrangement (FORCE_ACCELERATED_ENGINE), and fitted to a
        // fixed radius it drew that arrangement at a different size from ngraph's -- twice as
        // wide on a 150-node graph in 3D (issue #9174). Its `scale` still sizes it, in the simulation.
        scalingFactor: type === "spring-electrical" ? null : publishedRadius(declared),
        clusterBy: declared.clusterBy,
        clusterStrength: declared.clusterStrength,
        nodeGap: declared.nodeGap ?? null,
        nodeGapFront: declared.nodeGapFront === true,
        iterationsPerStep: explicit ?? behavior.iterationsPerStep ?? null,
        maxInFlight: inFlight ?? behavior.maxInFlight,
        settleThreshold: typeof options.settleThreshold === "number" ? options.settleThreshold : undefined,
        settleWindow: typeof options.settleWindow === "number" ? options.settleWindow : undefined,
        stepMultiplier: behavior.stepMultiplier,
    };
}

/**
 * Check the consumer's layout options against what the layout declares, and fill in its defaults.
 *
 * ONE OPTIONS MECHANISM. A layout that declares a descriptor declares its options as the same
 * plain `OptionDescriptor[]` the catalog publishes and a picker renders, so the form a reader
 * fills in, the list the catalog hands out and the values the element validates are one
 * declaration rather than three that can disagree. An unknown name is `E_UNKNOWN_OPTION` with the
 * declared names and the nearest few; a value outside the declared range is `E_OPTION_RANGE`.
 *
 * The element's own nineteen engines declare no descriptor -- their arrangements are authored in
 * the layout catalog -- and keep validating with their own Zod schemas, so their options pass
 * through untouched.
 * @param type - The layout name, for the failure message.
 * @param descriptor - What the class declares about itself, when it declares anything.
 * @param passed - The options the consumer asked for.
 * @returns The options to build the engine with.
 * @throws A `GraphtyError` with `E_UNKNOWN_OPTION` or `E_OPTION_RANGE`.
 */
function resolveLayoutOptions(
    type: string,
    descriptor: AuthoredLayoutDescriptor | undefined,
    passed: object,
): Record<string, unknown> {
    if (descriptor === undefined) {
        return { ...(passed as Record<string, unknown>) };
    }

    return resolveOptionValues(descriptor.options, passed as Record<string, unknown>, { kind: "layout", id: type });
}

/**
 * The refusal for options an engine's own schema rejected while it was built: an engine that
 * declares no descriptor validates its options with Zod in its constructor, and a missing
 * required option (`bfs` with no `start`) used to arrive as `E_INTERNAL` whose message was Zod's
 * issue dump. It is the same refusal `resolveLayoutOptions` gives: `E_UNKNOWN_OPTION` for a name
 * the engine does not take, `E_OPTION_RANGE` for a value it does not accept or a required option
 * that is missing.
 * @param type - The layout name.
 * @param error - What the build threw.
 * @param passed - The options the engine was built with.
 * @returns The error to report, or undefined when the build failed for another reason.
 */
function optionRefusal(type: string, error: unknown, passed: Record<string, unknown>): GraphtyError | undefined {
    const issue = error instanceof z.ZodError ? error.issues[0] : undefined;
    if (issue === undefined) {
        return undefined;
    }

    const where = { kind: "layout", id: type };
    if (issue.code === "unrecognized_keys") {
        const option = issue.keys[0] ?? "";
        return new GraphtyError({
            code: "E_UNKNOWN_OPTION",
            message: `the layout "${type}" has no option named "${option}"`,
            source: "config",
            details: { ...where, option },
            cause: error,
        });
    }

    const option = String(issue.path[0] ?? "");
    const value = passed[option];
    return new GraphtyError({
        code: "E_OPTION_RANGE",
        message:
            value === undefined
                ? `the layout "${type}" needs the option "${option}"`
                : `the layout "${type}" does not accept that "${option}"`,
        source: "config",
        details: value === undefined ? { ...where, option } : { ...where, option, value },
        cause: error,
    });
}

/** What a simulation layout reads beside its published schema: see {@link resolveSimulationOptions}. */
const FRAME_LOOP_OPTIONS: readonly string[] = ["iterationsPerStep", "maxInFlight", "settleThreshold", "settleWindow"];

/**
 * The options a layout will run without, for the engines that do not refuse an unknown name, and
 * a `seed` given to any layout that takes none.
 *
 * `ngraph` and the simulation layouts read their options without a strict schema, so a misspelled
 * option used to be dropped with no sign. Refusing it now would break a call that runs today, so
 * it is reported instead, as `W_UNKNOWN_OPTION`. Every other built-in engine refuses an unknown
 * name with `E_UNKNOWN_OPTION` while it is built, and a registered layout's descriptor does --
 * except `seed`: a layout that takes no seed draws the same graph the same way every time, so a
 * consumer that set one for repeatable drawings has asked for nothing it does not already do.
 * Refusing it made `layout = "fixed"` with a seed fail where `ngraph` ran (issue #5124); it is
 * reported as `W_UNKNOWN_OPTION` and the layout runs without it.
 * @param engineClass - The engine the consumer named.
 * @param passed - The consumer's options.
 * @returns The ignored names and the names the layout takes, or undefined when none is ignored.
 */
function ignoredOptions(
    engineClass: LayoutEngineStatics & { simulationType?: SimulationType },
    passed: Record<string, unknown>,
): { options: string[]; available: string[] } | undefined {
    const simulation = engineClass.simulationType !== undefined;
    const lenient = simulation || engineClass.type === NGraphEngine.type;
    const available = engineClass.descriptor?.options.map((option) => option.name) ?? [
        ...Object.keys(engineClass.getZodOptionsSchema()),
        ...(simulation ? FRAME_LOOP_OPTIONS : []),
    ];
    const options = Object.keys(passed).filter((name) => !available.includes(name) && (lenient || name === "seed"));
    return options.length > 0 ? { options, available } : undefined;
}

/** How one engine build is carried out. */
interface BuildOptions {
    /** 2 or 3: the dimension options the engine is built with. */
    readonly dimension: 2 | 3;
    /**
     * Undo, redo, a restore or a rollback: no pre-steps, nothing published, and the layout left
     * at rest, because the `arrangement` hook writes the coordinates next.
     */
    readonly restoring: boolean;
    /** Asked after every await: false once the build is canceled or overtaken. */
    readonly live: () => boolean;
    /**
     * Whether the scope was named by the call or command asking for this build, the only case in
     * which a scope the engine cannot use, or cannot resolve, is refused. A carried scope that
     * cannot be laid out is inactive instead.
     */
    readonly explicitScope?: boolean;
    /** Whether this build changes the layout, so the graph's `layoutTransition` moves the nodes. */
    readonly transition?: boolean;
    /**
     * A seeded simulation starts from the seed, not from the element's arrangement: see `restart`,
     * and every build a consumer asks for (issue #9292).
     */
    readonly fromSeed?: boolean;
    /** The same layout, switched from 2D to 3D: a simulation starts from the 2D drawing. See `liftIntoDepth`. */
    readonly lift?: boolean;
    /**
     * A switch of the same layout from 3D to 2D: a force engine starts from the arrangement it
     * replaces, flattened onto the plane, with no pre-steps, so the first frame draws every node where
     * it was (issue #9279).
     */
    readonly flatten?: boolean;
    /** The same layout built again over a changed view: a fixed layout keeps its spread (`continueFixed`). */
    readonly followsView?: boolean;
}

/**
 * How far off the plane a lifted node goes, as a fraction of the 2D drawing's width: see `liftIntoDepth`. At 5%
 * a settled 25-node ngraph drawing kept that depth and settled in its first frame, since a flat equilibrium has
 * almost no force out of the plane; at 25% the simulation holds about half the width in depth (issue #9372).
 */
const LIFT_DEPTH = 0.25;

/** Over how many layout steps a lifted drawing rises to `LIFT_DEPTH`, so the rise is seen: about a second. */
const RISE_STEPS = 60;

/** An engine that cannot rise a step at a time is lifted in one go, this far: see `liftIntoDepth`. */
const LIFT_JITTER = 0.05;

/** The fixed seed of the lift's jitter, so a seeded layout lifts into the same 3D drawing every time. */
const LIFT_SEED = 9372;

/**
 * Whether two values of the `layout` slice draw the same arrangement: the same layout, options and
 * scope, whatever the dimension.
 * @param a - One value.
 * @param b - The other.
 * @returns True when only the dimension can differ.
 */
function sameArrangement(a: LayoutChoice, b: LayoutChoice): boolean {
    return a.engine === b.engine && a.options === b.options && a.scope === b.scope;
}

/**
 * Whether a build moves the nodes under the graph's `layoutTransition`. A 2D/3D switch of a static
 * layout (Circle, Spiral) does too: it computes its own drawing for the new dimension, which
 * `liftIntoDepth` leaves alone, so with no transition the drawing was replaced in one frame (#11000).
 * A simulation rises instead, and a fixed layout keeps its nodes (`continueFixed`).
 * @param engine - The engine just built.
 * @param how - The build.
 * @returns True when the build glides.
 */
function glides(engine: LayoutEngine, how: BuildOptions): boolean {
    const dimensionSwitch = how.lift === true || how.flatten === true;
    return (
        how.transition === true ||
        (dimensionSwitch && engine instanceof StaticLayoutEngine && !(engine instanceof FixedLayout))
    );
}

/**
 * The error a build that was canceled or overtaken stops with. Nothing reports it: whoever
 * canceled the build already knows.
 * @returns The error.
 */
function canceledBuild(): Error {
    const error = new Error("The layout was canceled or replaced before it finished building.");
    error.name = "AbortError";
    return error;
}

/**
 * The element's own reach into a layout manager, past its public surface: `Graph` registers the
 * `layout` hook, and a standalone manager test builds or installs an engine outside the `layout`
 * slice. No entry point exports it; a consumer chooses a layout with `session.layout.set`.
 */
export const layoutManagerInternals = {} as {
    /** The `layout` hook; see `LayoutManager.apply`. */
    apply(
        manager: LayoutManager,
        choice: LayoutChoice,
        options: { readonly restoring: boolean; readonly signal?: AbortSignal; readonly explicitScope?: boolean },
    ): Promise<void>;
    /** Build an engine outside the `layout` slice; see `LayoutManager.setLayout`. */
    setLayout(manager: LayoutManager, type: string, opts?: object, scope?: ScopeInput): Promise<void>;
    /** Take the members a scoped layout built over an empty graph owes; see `LayoutManager.takeOwedMembers`. */
    takeOwedMembers(manager: LayoutManager): void;
    /**
     * Hold some nodes where they are, whatever the layout runs over, or let them go with null; see
     * `LayoutManager.holdDraft`.
     */
    holdDraft(manager: LayoutManager, ids: ReadonlySet<NodeIdType> | null, wake: boolean): void;
    /** Where the next nodes of these ids start; see `LayoutManager.seedPlaces`. */
    seedPlaces(manager: LayoutManager, places: ReadonlyMap<NodeIdType, Place>): void;
    /** Hold the nodes a source drew before it grows; see `LayoutManager.holdDrawn`. */
    holdDrawn(manager: LayoutManager, ids: ReadonlySet<NodeIdType>): void;
    /** The nodes a draft's preview holds, or null; see `LayoutManager.holdDraft`. */
    draftHeld(manager: LayoutManager): ReadonlySet<NodeIdType> | null;
    /** Put some of a held preview's other nodes somewhere and hold them there; see `LayoutManager.holdDraftAt`. */
    holdDraftAt(manager: LayoutManager, places: ReadonlyMap<NodeIdType, Place>): void;
    /** The styles the manager reads now; see `LayoutManager.updateStyles`. */
    styles(manager: LayoutManager): Styles;
    /** Install an engine, or none, as a standalone test's stand-in for a build. */
    setEngine(manager: LayoutManager, engine: LayoutEngine | undefined): void;
    /** Whether a 2D drawing is still rising into 3D; see `LayoutManager.liftIntoDepth`. */
    rising(manager: LayoutManager): boolean;
};

/**
 * The registered engine a layout name runs on.
 *
 * `setLayout` takes either spelling: a registered engine name ("ngraph") runs that engine, and a
 * catalog id ("force", from `catalog.layouts()`) runs its default engine. An engine name wins,
 * so a third party's engine keeps its own name even if it matches a catalog id.
 * @param type - An engine name or a catalog id.
 * @returns The engine name; the input unchanged when it is neither.
 */
function engineForLayout(type: string): string {
    if (LayoutEngine.getClass(type)) {
        return type;
    }

    return layoutAlias(type)?.engine ?? layoutDescriptor(type)?.engine ?? type;
}

/**
 * The options a layout is built with: the caller's, plus the dimension options its engine declares
 * for the graph's 2D/3D mode (`getOptionsForDimension`, for a third party's engine too).
 *
 * In 3D the caller's own keys win, so a 3D view may be laid out in 2D. In 2D the dimension options
 * win, because a 2D view draws only a 2D layout: a 3D one would be flattened onto the plane, its
 * nodes overlapping. The caller's values they replaced come back as `overridden`, to be reported.
 * @param callerOpts - The caller's options, validated.
 * @param dimensionOpts - The engine's dimension options, or null when it declares none.
 * @param dimension - The graph's 2D/3D mode.
 * @returns The merged options, and the caller's values a 2D view replaced, if any.
 */
export function withDimensionOptions(
    callerOpts: Readonly<Record<string, unknown>>,
    dimensionOpts: object | null,
    dimension: 2 | 3,
): {
    options: Record<string, unknown>;
    overridden?: { requested: Record<string, unknown>; used: Record<string, unknown> };
} {
    const options: Record<string, unknown> = { ...callerOpts };
    const requested: Record<string, unknown> = {};
    const used: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(dimensionOpts ?? {})) {
        const asked = options[key];
        if (asked === undefined) {
            options[key] = value;
        } else if (dimension === 2 && asked !== value) {
            options[key] = value;
            requested[key] = asked;
            used[key] = value;
        }
    }

    return Object.keys(used).length === 0 ? { options } : { options, overridden: { requested, used } };
}

/**
 * What a layout manager reads of the session to scope a layout. `Graph` hands its session's in.
 */
interface LayoutScopeSource {
    /**
     * A write position's scope in canonical form.
     * @param input - The scope as a consumer gave it.
     * @returns The canonical scope.
     * @throws A `GraphtyError` with `E_BAD_COMMAND` when it is not a scope.
     */
    canonical(input: ScopeInput): Scope;
    /**
     * The ids of the nodes a scope covers now.
     * @param scope - The scope.
     * @returns The ids.
     * @throws A `GraphtyError` when the scope cannot be resolved, such as a removed set.
     */
    members(scope: Scope): readonly NodeIdType[];
    /**
     * Whether something the scope names was removed, so it can no longer mean what it meant.
     * @param scope - The scope.
     * @returns True when it is detached.
     */
    detached(scope: Scope): boolean;
    /**
     * The node values at a `data.<key>` or `results.<run>.<field>` path, by row of a snapshot.
     * @param graph - The snapshot whose rows the values are laid out over.
     * @param path - The path.
     * @returns The values, or null when nothing carries the path.
     */
    nodeValues?(graph: GraphSnapshot, path: string): readonly unknown[] | null;
    /**
     * The working graph a layout runs over: what the filters leave shown (never the time window), while
     * the session's `workingGraph` option is on. Absent, or null, layouts run over the whole graph.
     * @returns The view; a whole view when nothing is hidden.
     */
    working?(): WorkingView | null;
    /**
     * The graph a layout definition reads: {@link working}'s view, or else the whole graph's view,
     * chosen by name. Never null while the element has a session.
     * @returns The view.
     */
    input?(): WorkingView | null;
}

/**
 * Whether two bitmaps hold the same words.
 * @param left - One.
 * @param right - The other.
 * @returns True when equal.
 */
function sameWords(left: U32, right: U32): boolean {
    return left.length === right.length && left.every((word, index) => word === right[index]);
}

/**
 * Whether a layout built over one working graph still lays out what another shows. Views of two
 * different snapshots are the same as far as following goes: a data edit places what it adds, and
 * never lays the graph out again (design/working-graph/design.md, section 7).
 * @param built - What the engine was built over; null for the whole graph.
 * @param now - What is shown now; null for the whole graph.
 * @returns True when nothing needs laying out again.
 */
function sameShown(built: WorkingView | null, now: WorkingView | null): boolean {
    if (built === now) {
        return true;
    }

    if (built === null || now === null) {
        return false;
    }

    return built.graph !== now.graph || (sameWords(built.nodes, now.nodes) && sameWords(built.edges, now.edges));
}

/**
 * The refusal for an explicit scope on a layout whose engine cannot hold nodes still.
 * @param type - The engine name.
 * @returns The error to throw.
 */
function unscopedLayout(type: string): GraphtyError {
    return new GraphtyError({
        code: "E_UNSUPPORTED",
        message:
            `the layout "${type}" cannot lay out a scope: it computes every position from scratch, so it has ` +
            'no way to hold the nodes outside the scope still. Use a live simulation such as "ngraph", ' +
            '"d3" or "forceatlas2", whose catalog entry reads `scoped: true`',
        source: "layout",
        details: { layout: type, field: "scope" },
    });
}

/** An engine with options that change only what it draws under the graph, which it takes as it stands. */
interface DrawingOptionsTaker {
    /** Takes the options and returns true when only such options changed; false asks for a new run. */
    takeDrawingOptions: (options: Readonly<Record<string, unknown>>) => boolean;
}

/**
 * Whether a row of the element's array, as it stands, is placed off the Z = 0 plane.
 * @param array - The array, three floats a row.
 * @param row - The row.
 * @returns True when its x is a coordinate and its z is not 0.
 */
function offPlane(array: Float32Array, row: number): boolean {
    return array[POSITION_COMPONENTS * row + 2] !== 0 && isStorableCoordinate(array[POSITION_COMPONENTS * row]);
}

/**
 * Whether an engine takes drawing-only options as it stands (the location map's `map`).
 * @param engine - The engine.
 * @returns True when it does.
 */
function takesDrawingOptions(engine: LayoutEngine | undefined): engine is LayoutEngine & DrawingOptionsTaker {
    return engine !== undefined && typeof (engine as Partial<DrawingOptionsTaker>).takeDrawingOptions === "function";
}

/**
 * Manages layout engines and their lifecycle
 * Coordinates layout updates and transitions
 */
export class LayoutManager implements Manager {
    /** The engine drawing the graph, built by the `layout` hook. */
    private engine?: LayoutEngine;

    static {
        layoutManagerInternals.apply = (manager, choice, options) => manager.apply(choice, options);
        layoutManagerInternals.styles = (manager) => manager.styles;
        layoutManagerInternals.rising = (manager) => manager.#rise !== null;
        layoutManagerInternals.setLayout = (manager, type, opts, scope) => manager.setLayout(type, opts, scope);
        layoutManagerInternals.takeOwedMembers = (manager) => {
            manager.takeOwedMembers();
        };
        layoutManagerInternals.holdDraft = (manager, ids, wake) => {
            manager.holdDraft(ids, wake);
        };
        layoutManagerInternals.seedPlaces = (manager, places) => {
            manager.seedPlaces(places);
        };
        layoutManagerInternals.holdDrawn = (manager, ids) => {
            manager.holdDrawn(ids);
        };
        layoutManagerInternals.draftHeld = (manager) => manager.draftHeld;
        layoutManagerInternals.holdDraftAt = (manager, places) => {
            manager.holdDraftAt(places);
        };
        layoutManagerInternals.setEngine = (manager, engine) => {
            manager.engine = engine;
        };
    }

    /**
     * The engine drawing the graph, read-only: choose a layout with `session.layout.set`.
     * @returns The engine, or undefined before the first build.
     */
    get layoutEngine(): LayoutEngine | undefined {
        return this.engine;
    }
    private _running = false;

    /** The `layout` slice value the current engine was built for; null until one is. */
    #built: LayoutChoice | null = null;
    /** The value being built now, from the moment it was asked for; null when none is. */
    #wanted: LayoutChoice | null = null;
    /** The build in progress; builds run one at a time, in the order they were asked for. */
    #applying: Promise<void> = Promise.resolve();
    /** How many builds are in progress: the frame loop does not step an engine being built. */
    #building = 0;
    /** Moves at every restore of the arrangement; pre-steps computed before one are dropped. */
    #generation = 0;
    /**
     * The relayout over what is shown that is queued and has not started yet, with the generation
     * it was queued under, or null. Further filter changes before it starts ask for nothing more: it
     * reads what is shown when it starts.
     */
    #relayoutQueued: {
        readonly generation: number;
        readonly atRest: boolean;
        readonly done: Promise<void>;
    } | null = null;
    /** Whether the last restore of the arrangement was the reader's (undo, redo, a history jump). */
    #restoredByReader = false;

    /**
     * Set while a CONSUMER has paused the layout, through {@link LayoutManager.setPaused}. Nothing
     * inside the element clears it: a load, a freeze, an accelerator attaching, a new layout or a
     * drag may rebuild or place nodes, but their `running = true` is refused until the consumer
     * resumes.
     */
    private _paused = false;

    /**
     * Set when a layout was built over a graph with nothing in it, and the pre-steps it is
     * configured with have therefore not been spent. See
     * {@link LayoutManager.runPreStepsOnceThereIsSomethingToStep}.
     */
    private preStepsOwed = false;

    /**
     * How many pre-step chunks are on their way through a simulation; see `preStepsInFlight`. A
     * count, not a flag: a stale owed payment and a new build's pre-steps can overlap, and the
     * first to land must not clear the other.
     */
    #chunksInFlight = 0;

    /**
     * Set while the running layout's arrangement is the layout's own work: it was built, forward,
     * and nothing but its own steps has placed a node since -- no `positions.set`, no restore, no
     * node removed.
     * While it holds, a seeded layout starts over when data arrives. See
     * {@link LayoutManager.restartsForNewData}.
     */
    private ownArrangement = false;

    /**
     * Set when a scoped layout was built over a graph with nothing in it: its members are taken
     * again when the first node arrives, which is when the layout really starts. A scope captured
     * over an empty graph holds nothing it names, so it would hold every node that arrives.
     */
    private membersOwed = false;

    /**
     * The dimension the running engine was built for, so a view mode that already matches it
     * does not rebuild the layout. See {@link LayoutManager.apply}.
     */
    private engineDimension?: 2 | 3;

    /**
     * The engine the running layout is actually drawn by, which is not always the one that was
     * asked for: see {@link LayoutManager.forceDriver}. Compared against the current decision on
     * every transition that can change it, by {@link LayoutManager.rerouteDriver}.
     */
    private runningDriver?: string;

    /**
     * Set while a driver rebuild is in flight, which is asynchronous.
     *
     * Without it a second transition arriving during the rebuild -- the probe settling a microtask
     * after an accelerator is injected, say -- reads the driver that is still running, decides the
     * same rebuild a second time, and builds two simulations for one decision.
     */
    private rerouting = false;

    /**
     * The consumer's options for the running layout, which a driver rebuild builds it from again.
     * The `layout` slice holds them too, but a layout set through `setLayout` has no slice value.
     */
    private driverOptions: object = {};

    private readonly logger: Logger = GraphtyLogger.getLogger(["graphty", "layout"]);

    /** Told when the layout comes to rest: it settled, was paused, or finished placing. */
    onRest: (() => void) | null = null;

    /** Told when {@link LayoutManager.motion} changes; see {@link LayoutManager.checkMotion}. */
    onMotion: ((motion: LayoutMotion) => void) | null = null;

    /** The motion last told to `onMotion`. */
    #toldMotion: LayoutMotion = "settled";

    /** When the layout last started running, for the time a settle took in the log. */
    #runningSince = 0;

    /**
     * Whether undo, redo or a restore is on its way to the position array. While it is, a new
     * snapshot or accelerator reloads the engine without starting it, so nothing moves the
     * arrangement being restored.
     * @returns True while one is.
     */
    restoring: () => boolean = () => false;

    /**
     * Whether a new layout has been asked for and is waiting its turn. While one is, the frame
     * loop does not step the engine it will replace: the new engine starts from the arrangement
     * it finds, so a frame that stepped the old one in between -- or paid the old one's owed
     * pre-steps -- would make where the new layout starts, and so where it ends, depend on
     * whether a frame happened to fall between a load landing and the layout being built.
     * @returns True while one is.
     */
    replacing: () => boolean = () => false;

    /**
     * Whether another command that writes the graph is dispatched and not started. While one is,
     * data arriving does not start a seeded layout over: the last write of the run does, once, so
     * `addEdge` in a loop rebuilds the layout once rather than once per add. Nor are owed pre-steps
     * paid, so a layout's first steps run over the whole run of writes (issue #10483).
     * @returns True while one is.
     */
    graphWritesWaiting: () => boolean = () => false;

    /**
     * Draw the style paint that has arrived but that no frame has drawn yet, now. A layout that
     * spaces nodes by their drawn size calls it before reading the sizes: a node's mesh takes its
     * painted size only when the paint is drawn, so a layout started between a load's style pass
     * and the next frame read every node at the unstyled default size, and whether a frame fell
     * in between decided the drawing (a Graphviz twopi file drew its unconnected node on one side
     * or the other from load to load).
     */
    drawArrivedPaint: (() => void) | null = null;

    /** Where a scope is canonicalized and resolved, once `Graph` has a session to hand in. */
    private scopeSource: LayoutScopeSource | null = null;

    /**
     * The scope layouts run over, CARRIED from one `setLayout` to the next: an explicit scope sets
     * it, `"graph"` clears it, and a call that names none keeps it, so changing one force
     * parameter never un-scopes the layout. Undefined is the whole graph.
     */
    private carriedScope: Scope | undefined;

    /**
     * The members the running layout captured when it started, or null when it holds nothing:
     * no scope, an engine that is not scoped, or a scope that could not be resolved. Every node
     * outside it is held, including one that arrives later.
     */
    private members: ReadonlySet<NodeIdType> | null = null;

    /**
     * The nodes a source draft's preview holds still (`draft.display(true, { hold: true })`), or null
     * when it holds none. Apart from {@link LayoutManager.members}, which stays the reader's own scope.
     */
    private draftHeld: ReadonlySet<NodeIdType> | null = null;

    /**
     * Under `behavior.layout.holdDrawnNodes`, the nodes a source had drawn before it was refreshed,
     * replaced or reloaded: held where they are while the layout places what the source brought
     * (issue #11626). Null when nothing is held this way. The next build of a layout lets them go.
     */
    private grownHeld: ReadonlySet<NodeIdType> | null = null;

    /** Where the next nodes of these ids start, instead of where the layout would drop them. */
    private seeds = new Map<NodeIdType, Place>();

    /** The engine and the rows {@link syncFollowers} last handed it. */
    private followersOf: LayoutEngine | null = null;
    private followersKey = "";

    /** Each following group's box, from the last {@link placeGroups}. */
    private readonly groupBoxes = new Map<NodeIdType, GroupBox>();

    /** The margin each group in {@link groupBoxes} was padded by, which a group around it keeps too. */
    private readonly groupPads = new Map<NodeIdType, number>();

    /**
     * Strict state: something asked to step the layout while the lane was restoring, which only a
     * forward change may. Refused either way; strict state reports it, because the caller is
     * running outside the derivation lane's order.
     * @param what - What asked.
     */
    private reportRestoringStep(what: string): void {
        if (this.#strict) {
            reportCaught(strictViolation(`${what} while the lane was restoring`));
        }
    }

    readonly #strict = strictStateEnabled();

    /**
     * Whether a layout is being built now, spending its own pre-steps.
     * @returns True while one is.
     */
    get building(): boolean {
        return this.#building > 0;
    }

    /**
     * Whether a chunk of pre-steps is being computed now. The frame loop neither steps the layout
     * nor judges it settled while one is: see {@link LayoutManager.step}.
     * @returns True while one is.
     * @internal
     */
    get preStepsInFlight(): boolean {
        return this.#chunksInFlight > 0;
    }

    /**
     * Gets the running state of the layout
     * @returns True if layout is running, false otherwise
     */
    get running(): boolean {
        return this._running;
    }

    /**
     * Sets the running state of the layout.
     *
     * Going false -> true is "play", and a simulation that had SETTLED does nothing when it is
     * stepped, so a reader who pressed play -- or let go of a node they dragged -- would watch a
     * still graph. Resuming therefore reheats a settled simulation: the settle count starts
     * again and the next frame moves nodes. Going true -> false only stops `step()` being
     * called; batches already in flight land in the position array by themselves, nothing is
     * disposed and nothing is released.
     *
     * While the consumer has paused the layout (see {@link LayoutManager.setPaused}) a `true` is
     * ignored, so the element's own restarts cannot undo the pause.
     */
    set running(value: boolean) {
        this.setRunning(value, true);
    }

    /**
     * Start or stop stepping the layout; see {@link LayoutManager.running}.
     * @param value - True to step it.
     * @param reheatSettled - Whether starting a settled simulation reheats it, which a resume
     *     wants and a layout that has just been built does not.
     */
    private setRunning(value: boolean, reheatSettled: boolean): void {
        const next = value && !this._paused;
        const resuming = next && !this._running;
        const resting = !next && this._running;
        this._running = next;
        if (resting) {
            this.#endLossHold();
            this.onRest?.();
        }

        if (this.layoutEngine) {
            layoutEngineInternals.rest(this.layoutEngine, !next);
        }

        // The bridge closes its work span once a stopped layout's batches have landed, so a status
        // chip does not read "active" while nothing is being submitted.
        if (this.layoutEngine instanceof SimulationLayoutEngine) {
            this.layoutEngine.paused = !next;
        }

        // ONLY THE BRIDGE HAS A SETTLE COUNT TO RESTART. The one-shot engines are finished when
        // they are finished, and `ngraph` never reports settled, so neither has anything a
        // reheat could mean.
        if (
            reheatSettled &&
            resuming &&
            this.layoutEngine instanceof SimulationLayoutEngine &&
            this.layoutEngine.isSettled
        ) {
            this.layoutEngine.reheat();
        }

        this.checkMotion();
    }

    /**
     * Pause or resume the layout on a consumer's behalf.
     *
     * A pause holds until the consumer resumes it: internal restarts are refused while it is set.
     * Resuming runs the layout, and reheats a simulation that had settled.
     * @param paused - True to pause, false to resume.
     */
    setPaused(paused: boolean): void {
        this._paused = paused;
        this.running = !paused;
        // A static layout held back the re-run a removal asked for while paused; it lands now, in
        // the array both render paths draw from (a batched row has no Node whose update would read
        // it). After `running`, so a re-run that throws leaves the layout resumed.
        const engine = this.layoutEngine;
        if (!paused && engine instanceof StaticLayoutEngine && simpleLayoutInternals.resume(engine)) {
            engine.publishPositions();
        }
    }

    // GraphContext for error reporting
    private graphContext: GraphContext | null = null;

    /**
     * The graph's acceleration controller, once a context has arrived. A manager built without a
     * graph -- which is what the manager's own unit tests build -- never gets one, and a
     * simulation layout refuses to start on one.
     */
    private acceleration: AccelerationController | null = null;

    /** How to stop listening to the controller. */
    private unsubscribeAcceleration: (() => void) | null = null;
    /**
     * Releases the `wait` token held while a layout a device loss interrupted is still owed its run, or null. See
     * {@link LayoutManager.holdThroughLoss}.
     */
    #lossHold: (() => void) | null = null;

    /** How to stop listening for a new snapshot. */
    private unsubscribeSnapshot: (() => void) | null = null;

    /**
     * Creates an instance of LayoutManager
     * @param eventManager - Event manager for emitting layout events
     * @param dataManager - Data manager for accessing nodes and edges
     * @param styles - Styles instance for layout configuration
     */
    constructor(
        private readonly eventManager: EventManager,
        private readonly dataManager: DataManager,
        private styles: Styles,
    ) {
        // A FREEZE IS A NEW GRAPH FOR THE SIMULATION. A simulation layout runs over the snapshot
        // rather than over a node list, so the only way it hears that nodes or edges arrived is
        // this event -- and it has to hear it BEFORE the release list frees the previous
        // snapshot's device buffers, which is why `Graph` subscribes after this constructor has
        // run. Observers fire in subscription order.
        const observer = this.eventManager.onGraphEvent.add((event) => {
            if (event.type === "snapshot-replaced") {
                this.onSnapshotReplaced(event);
                if (this.seeds.size > 0) {
                    this.takeSeeds();
                }
            }

            // A node removed ends the arrangement being the layout's own: a seeded start over places
            // bodies from the seed in row order, so each node after the removed one would take the
            // place drawn for the node before it (issue #9918). Data arriving later is placed around
            // the nodes where they are.
            if (event.type === "elements-removed" && event.nodes.length > 0) {
                this.ownArrangement = false;
            }
        });
        this.unsubscribeSnapshot = (): void => {
            this.eventManager.onGraphEvent.remove(observer);
        };
    }

    /**
     * Set the GraphContext for error reporting
     *
     * This is also where the acceleration controller first becomes reachable: the manager is
     * built before the graph finishes constructing itself, so it cannot be handed one.
     * @param context - GraphContext instance
     */
    setGraphContext(context: GraphContext): void {
        this.graphContext = context;
        this.acceleration = context.getAcceleration?.() ?? null;

        this.unsubscribeAcceleration?.();
        this.unsubscribeAcceleration =
            this.acceleration?.onChange(() => {
                this.onAccelerationChange();
            }) ?? null;
    }

    /**
     * Rebuild a running simulation on whatever the controller holds now.
     *
     * Every transition reaches here: an accelerator attached, detached, lost or recovered. The
     * try is load-bearing. Under the `required` policy a detach cannot reach a CPU simulation --
     * the controller's `plan()` throws `E_NO_ACCELERATOR` instead, which is the point of the
     * policy -- and the throw has to be REPORTED here rather than escaping into the controller's
     * listener loop, whose own catch would log it and continue. The layout then stops, and the
     * next transition that attaches an accelerator brings it back.
     */
    private onAccelerationChange(): void {
        // Every transition, including a failed reattach that rebuilds nothing.
        if (this.acceleration !== null) {
            this.releaseLossHoldIfAbandoned(this.acceleration);
        }

        // FIRST, because an accelerator arriving or leaving can change WHICH ENGINE draws the
        // default force arrangement, and that is a rebuild rather than a new simulation inside the
        // engine that is running. Below it, the engine stays and only its simulation moves.
        if (this.rerouteDriver(this.dataManager.nodes.size)) {
            return;
        }

        const controller = this.acceleration;
        const engine = this.layoutEngine;
        if (
            controller === null ||
            !(engine instanceof SimulationLayoutEngine) ||
            !engine.builtWithChanged(controller.accelerator)
        ) {
            return;
        }

        const wasRunning = this.running;
        try {
            // A layout that had settled stays settled, where it is drawn: only a layout that was
            // still running resumes on the new accelerator (issue #9929).
            engine.replaceSimulation(true);
            if (!engine.isSettled) {
                this.running = !this.restoring();
            }
            this.holdThroughLoss(controller, wasRunning && !engine.isSettled);
        } catch (error) {
            this.running = false;
            this.reportSimulationFailure(error);
            this.holdThroughLoss(controller, wasRunning);
        }
    }

    /**
     * Keep `waitForSettled()` waiting for a layout a device loss interrupted, until it has settled on the accelerator
     * brought back (or on the CPU, under `"auto"`), as it would have without the loss (issue #9988). Without this, under
     * `"required"` the layout has no simulation at all between the loss and the reattach, reads settled and counts as
     * no work, so the wait ended there and the layout then resumed and ran on.
     *
     * Taken only at a loss (state `"error"`) that stopped a running layout. Released when the layout stops running
     * (it settled, or the consumer paused it), when the manager is disposed, and when the controller has stopped
     * trying to bring an accelerator back while no simulation runs: nothing would end the wait then.
     * @param controller - The acceleration controller.
     * @param interrupted - Whether this transition left a layout that was running owed the rest of its run.
     */
    private holdThroughLoss(controller: AccelerationController, interrupted: boolean): void {
        if (this.#lossHold === null && interrupted && controller.status.state === "error") {
            const scene = this.graphContext?.getScene();
            const record = scene === undefined ? undefined : pendingWorkOf(scene);
            this.#lossHold = record?.begin("layout", WHAT_RECOVERY_IS, "wait") ?? null;
            // A reattach starts in the same call that published the loss, after its listeners: ask once it has.
            queueMicrotask(() => {
                this.releaseLossHoldIfAbandoned(controller);
            });
        }
    }

    /**
     * End the loss hold when nothing is running and the controller is not bringing an accelerator back.
     * @param controller - The acceleration controller.
     */
    private releaseLossHoldIfAbandoned(controller: AccelerationController): void {
        if (!this.running && controller.accelerator === null && controller.status.recovering !== true) {
            this.#endLossHold();
        }
    }

    /** Release the loss hold, if one is held. */
    #endLossHold(): void {
        const release = this.#lossHold;
        this.#lossHold = null;
        release?.();
    }

    /**
     * A run's results changed: a layout clustering by them reads them again, and moves when the communities did.
     * @internal
     */
    clustersChanged(): void {
        try {
            if (this.layoutEngine?.wakeForClusters() === true) {
                this.running = !this.restoring();
            }
        } catch (error) {
            this.running = false;
            this.reportSimulationFailure(error);
        }
    }

    /**
     * Which engine draws the layout a consumer asked for, over a graph this size, right now.
     *
     * The element has one arrangement with two drivers -- see {@link FORCE_ACCELERATED_ENGINE} --
     * and this is where it chooses between them, so that a consumer who installs the element and
     * the optional accelerator package and does nothing else gets the accelerated force layout,
     * and one with no hardware gets ngraph. Nobody outside the element writes a probe, reads a
     * capability or picks an engine by name to make that happen.
     *
     * Every other layout answers itself: a consumer who names an engine gets that engine, and
     * `spring-electrical` asked for by name still refuses to run without hardware rather than
     * quietly arranging the graph some other way
     * (`design/decisions/2026-09-21-spring-electrical-fails-loudly-on-set.md`).
     *
     * NOTHING HERE IS A FALLBACK AFTER A FAILURE. The accelerator is feature-tested and the
     * controller is asked to plan the work BEFORE any of it starts, which is capability detection.
     * A batch that fails once a simulation is running is reported and stops the layout; it does not
     * arrive here.
     * @param requested - The engine name the consumer asked for, after a catalog id is resolved.
     * @param nodeCount - The graph the layout will be run over.
     * @returns The engine to build.
     */
    private forceDriver(requested: string, nodeCount: number): string {
        const controller = this.acceleration;
        if (requested !== FORCE_CPU_ENGINE || controller === null) {
            return requested;
        }

        // FEATURE-TESTED BEFORE THE PLAN IS ASKED FOR, because under the `required` policy `plan()`
        // throws for an accelerator that cannot do the work -- and this is the DEFAULT layout,
        // which must keep laying the graph out on the processor whatever the hardware is. An
        // accelerator that does not implement this layout is not a failure here; it is an answer.
        const { accelerator } = controller;
        if (accelerator === null || typeof accelerator[FORCE_ACCELERATED_CAPABILITY] !== "function") {
            return requested;
        }

        if (nodeCount < FORCE_ACCELERATED_MIN_NODES && controller.policy !== "required") {
            return requested;
        }

        // The consumer's own `acceleration.minNodes`, the policy and the device's health are all
        // this call's to weigh, and it is the same call the bridge makes at every load.
        return controller.plan({ capability: FORCE_ACCELERATED_CAPABILITY, nodeCount }).accelerated
            ? FORCE_ACCELERATED_ENGINE
            : requested;
    }

    /**
     * Rebuild the running layout on its other driver when the decision has changed.
     *
     * Called from the two places an input to {@link LayoutManager.forceDriver} can change: a
     * controller transition and a freeze. A swap onto the accelerated driver keeps the arrangement
     * -- the bridge adopts the coordinates already in the element's position array -- and a swap
     * back to ngraph does not, because ngraph places the bodies it is given itself.
     *
     * The layout is stopped before the rebuild, which is asynchronous, so no frame steps a
     * simulation over the snapshot the freeze that triggered this is about to release.
     * `_setLayoutInternal` starts it again once the new driver is in, and reports its own failures.
     *
     * A RESTORE OF THE ARRANGEMENT LANDING MID-REBUILD STARTS THE REBUILD OVER, as it starts a
     * `build` over (issue #5613): the driver is still the wrong one. What initiated the restore
     * decides whether the layout runs again, never when it landed: one the reader asked for (an
     * undo, a redo, a history jump) leaves it at rest, and a rollback of another command's writes
     * resumes the layout that was running (issue #5670).
     * @param nodeCount - The graph the layout will be run over.
     * @returns True when a rebuild was started, so the caller leaves the engine alone.
     */
    private rerouteDriver(nodeCount: number): boolean {
        if (!this.driverChanged(nodeCount)) {
            return false;
        }

        if (this.rerouting) {
            // One is already on its way, and it asks this question again when it lands -- so the
            // last word belongs to the state of the world after the rebuild rather than to whichever
            // transition happened to arrive while it was in flight.
            return true;
        }

        this.rerouting = true;
        this.running = false;

        // QUEUED BEHIND EVERY BUILD ALREADY ASKED FOR, as `apply` queues them, so a rebuild never
        // races a `layout.set` -- and counted as a build, so the frame loop steps nothing until the
        // new driver is in. A restore of the arrangement drops it, as it drops any build.
        let generation = this.#generation;
        this.#building++;
        const rebuild = this.#applying.then(async () => {
            let restoring = this.restoring();
            for (;;) {
                const engine = this.layoutEngine;
                if (engine === undefined || !this.driverChanged(this.dataManager.nodes.size)) {
                    // A build that ran ahead of this one already chose the driver for the graph as it is.
                    this.running = !restoring && !this.restoring();
                    return;
                }

                const attempt = generation;
                try {
                    await this._setLayoutInternal(engine.type, this.driverOptions, {
                        dimension: this.engineDimension ?? 3,
                        restoring,
                        live: () => this.#generation === attempt,
                        explicitScope: false,
                    });
                    return;
                } catch (error) {
                    if (this.#generation === attempt || (error as Error | null)?.name !== "AbortError") {
                        throw error;
                    }
                }

                generation = this.#generation;
                restoring = this.restoring() || this.#restoredByReader;
            }
        });
        this.#applying = rebuild.catch(() => undefined);
        void rebuild
            .finally(() => {
                this.#building--;
                this.rerouting = false;
            })
            .then(
                () => {
                    this.rerouteDriver(this.dataManager.nodes.size);
                },
                () => {
                    // A FAILED REBUILD IS NOT RETRIED HERE, and that is what keeps this from spinning:
                    // the failure has been reported and the layout that was running has been
                    // restored, so asking the same question again would decide the same rebuild,
                    // fail it again and report it again, for ever. The next real transition may try
                    // again.
                },
            );
        return true;
    }

    /**
     * Whether the engine drawing the running layout is not the one {@link LayoutManager.forceDriver}
     * would choose for a graph this size now.
     * @param nodeCount - The graph the layout will be run over.
     * @returns True when the running layout should move to its other driver.
     */
    private driverChanged(nodeCount: number): boolean {
        const engine = this.layoutEngine;
        const running = this.runningDriver;
        // Counted as the build counts it: what the working graph shows, when it hides something.
        const count = this.shownNow()?.nodeCount ?? nodeCount;
        return engine !== undefined && running !== undefined && this.forceDriver(engine.type, count) !== running;
    }

    /**
     * Hand a running simulation the snapshot that has just replaced the one it was laying out.
     * @param event - The freeze, carrying the snapshot every consumer must switch to.
     */
    private onSnapshotReplaced(event: GraphSnapshotReplacedEvent): void {
        if (event.report.nodeRemap !== null || event.next.nodeCount !== event.previous?.nodeCount) {
            this.#rowSets++;
        }

        // A FREEZE IS WHERE THE GRAPH GETS ITS SIZE. The element's default layout is set before any
        // data arrives, over an empty graph, so this -- not `setLayout` -- is where a graph crosses
        // the size at which the default force arrangement is worth accelerating, in either
        // direction. See `rerouteDriver`.
        if (this.rerouteDriver(event.next.nodeCount)) {
            return;
        }

        const engine = this.layoutEngine;

        // A FREEZE RENUMBERS THE ROWS the hold mask indexes, so it is rebuilt from the captured
        // members -- before a simulation reloads, so that its reload packs the new mask.
        if (engine !== undefined && this.holdsAny()) {
            this.applyHoldMask(engine);
        }

        // AND THE ROWS THE WORKING GRAPH COVERS: the engine is handed the view of the new snapshot,
        // before it reloads, and a node an edit added or changed joins or leaves it.
        if (engine !== undefined) {
            this.followShownRows(engine);
        }

        if (engine instanceof StaticLayoutEngine) {
            engine.reload(event, this.dataManager.isLoading);
            // The re-run is read lazily, so the pass that moves the nodes has to run: with the
            // layout stopped a pass only walks the edges, whose first read re-ran the layout after
            // the nodes had been placed. A removal then left every Node and edge on the old
            // arrangement while the batched rows, drawn from the array, moved to the new one. An
            // empty graph has nothing to move and never settles, so it would stay running for good.
            if (event.next.nodeCount > 0 && !this.restoring()) {
                this.running = true;
            }

            return;
        }

        if (!(engine instanceof SimulationLayoutEngine)) {
            return;
        }

        try {
            engine.reload(event.next, this.dataManager[WRITABLE_LANE].view(event.next.nodeCount));
            if (!this.restoring()) {
                this.running = true;
            }
        } catch (error) {
            // Same channel and the same reason as `onAccelerationChange`: the reload re-plans, so
            // under `required` with nothing attached it throws -- and this runs inside the
            // freeze's observer loop, where a throw would take the data load with it.
            this.running = false;
            this.reportSimulationFailure(error);
        }
    }

    /**
     * Report a failure that happened to a layout already running, on the element's error channel.
     * @param error - Whatever was thrown.
     */
    private reportSimulationFailure(error: unknown): void {
        const wrapped = GraphtyError.wrap(error, { code: "E_INTERNAL", source: "layout" });
        this.logger.error("The running layout could not be rebuilt", wrapped, {
            layoutType: this.layoutType,
        });
        this.eventManager.emitGraphError(this.graphContext, wrapped, "layout", { layoutType: this.layoutType });
    }

    /**
     * Update the styles reference when a new style template is loaded
     * @param styles - New styles instance
     */
    updateStyles(styles: Styles): void {
        this.styles = styles;
    }

    /**
     * Initializes the layout manager
     * @returns Promise that resolves when initialization is complete
     */
    async init(): Promise<void> {
        // LayoutManager doesn't need async initialization
        return Promise.resolve();
    }

    /**
     * Disposes of the layout manager and cleans up resources
     */
    dispose(): void {
        this.unsubscribeAcceleration?.();
        this.unsubscribeAcceleration = null;
        this.unsubscribeSnapshot?.();
        this.unsubscribeSnapshot = null;

        // `dispose` is declared on the base class with a do-nothing default, so every engine has
        // one and the element no longer has to duck-type for it.
        this.layoutEngine?.dispose();

        this.engine = undefined;
        this.onRest = null;
        this.onMotion = null;
        this.runningDriver = undefined;
        this.running = false;
        this.#endLossHold();
    }

    /**
     * Log a layout's warning and emit it as `layout-warning`.
     * @param type - The layout that reported it.
     * @param warning - Its code and parameters.
     */
    private warnLayout(type: string, warning: SnapshotLayoutWarning): void {
        this.logger.warn("The layout could not do everything it was asked", { layoutType: type, ...warning });
        this.eventManager.emit("layout-warning", {
            layoutType: type,
            ...warning,
        } satisfies Omit<LayoutWarningEvent, "type">);
    }

    /**
     * What the graph's stored edge weights mean to one layout engine, asked each time it reads
     * them: the loaded weight checked against `data.knownFields.edgeWeightMeaning` by the same rule
     * an algorithm run uses. A meaning assumed or left unread is reported as a `layout-warning`,
     * once per engine until the answer changes.
     * @param type - The layout, which the warning names.
     * @returns The reader.
     */
    private weightMeaningFor(type: string): () => "strength" | "distance" | null {
        let warned: string | null = null;
        return () => {
            const attribute = this.dataManager.lastImport?.weights.attribute ?? null;
            const reading = resolveLayoutWeight(
                attribute === null
                    ? null
                    : { attribute, meaning: this.styles.config.data.knownFields.edgeWeightMeaning },
            );
            const key = JSON.stringify(reading.warning ?? null);
            if (reading.warning !== undefined && key !== warned) {
                this.warnLayout(type, reading.warning);
            }

            warned = key;
            return reading.meaning;
        };
    }

    /**
     * Internal method for setting layout - bypasses queue
     * Used by operations that are already queued to prevent nested queueing
     * @param layout - A registered engine name, or a catalog layout id
     * @param opts - Layout-specific options
     * @param how - The dimension, whether this is a restore, and whether the build is still wanted.
     */
    private async _setLayoutInternal(layout: string, opts: object, how: BuildOptions): Promise<void> {
        this.logger.info("Setting layout", { type: layout, optionCount: Object.keys(opts).length });

        // Everything below -- option validation, dimension options, the stored layout type --
        // sees the ENGINE name, so a catalog id behaves exactly like the engine it names.
        const type = engineForLayout(layout);

        const engineClass = LayoutEngine.getClass(type);
        if (!engineClass) {
            throw unknownLayout(type);
        }

        // WHICH ENGINE DRAWS IT, which is the one the consumer named for every layout but the
        // default force arrangement: see `forceDriver`. Everything below builds, configures and
        // steps the DRIVER, while everything the consumer sees -- the layout type the element
        // reports, the `layout-changed` event, a failure message -- names what they asked for, so a
        // swap between the two drivers of one arrangement is not a layout change to anybody
        // outside.
        // The driver is chosen for the size of what it will lay out: the working graph, when one hides something.
        const shown = this.shownNow();
        const driver = this.forceDriver(type, shown?.nodeCount ?? this.dataManager.nodes.size);
        const driverClass = driver === type ? engineClass : LayoutEngine.getClass(driver);
        if (!driverClass) {
            throw unknownLayout(driver);
        }

        // Which engines accept a scope is a fact of the class. Only a scope named in THIS call is
        // refused; a carried one is inactive under an engine that cannot hold nodes still.
        const scoped = engineClass.scoped === true;
        const explicitScope = how.explicitScope === true;
        if (explicitScope && !scoped) {
            throw unscopedLayout(type);
        }

        // THE MEMBERS ARE FROZEN HERE, when the layout starts, as a run freezes its scope: a later
        // click, filter change or attribute edit does not move what the running layout holds.
        const members = this.captureMembers(scoped, explicitScope);

        // The CONSUMER'S options are checked on their own, before the element adds anything: the
        // dimension options below are the element's to add and are not the layout's to declare,
        // so validating after the merge would refuse the element's own key.
        // A `seed` the layout takes none of is left out before the layout sees it, and reported
        // with the other ignored options once the engine is built: see `ignoredOptions`.
        const ignored = ignoredOptions(engineClass, opts as Record<string, unknown>);
        const passed =
            ignored?.options.includes("seed") === true
                ? Object.fromEntries(Object.entries(opts).filter(([name]) => name !== "seed"))
                : opts;
        const callerOpts = resolveLayoutOptions(type, engineClass.descriptor, passed);
        // The layout's dimension options follow the graph's 2D/3D mode; in 3D the caller may
        // choose otherwise, in 2D never: see `withDimensionOptions`.
        const { dimension } = how;
        const { options: layoutOpts, overridden } = withDimensionOptions(
            callerOpts,
            LayoutEngine.getOptionsForDimensionByType(driver, dimension),
            dimension,
        );

        const engine = await this.buildEngine(type, driver, driverClass, layoutOpts, how);
        this.continueFixed(engine, how);

        this.drawPaintForSizes(layoutOpts);

        if (ignored !== undefined) {
            this.warnLayout(type, { code: "W_UNKNOWN_OPTION", params: ignored });
        }
        if (overridden !== undefined) {
            this.warnLayout(type, { code: "W_DIMENSION_OVERRIDDEN", params: overridden });
        }

        // Kept so that a failure during set-up leaves the element exactly as it found it: the
        // engine that was working is still the one working, and it is still configured the way the
        // consumer configured it.
        const previousEngine = this.layoutEngine;
        const previousDimension = this.engineDimension;
        const previousMembers = this.members;
        const previousDriver = this.runningDriver;
        const previousDriverOptions = this.driverOptions;
        // Where the nodes are drawn now, taken before the new engine can place any of them.
        const transitions = glides(engine, how) ? transitionsOf(this) : undefined;
        transitions?.begin(transitions.snapshot());

        // THE CONSUMER'S OPTIONS, not the merged ones: a driver rebuild builds the layout
        // again from these, and the element re-derives the dimension options itself.
        this.driverOptions = callerOpts;

        try {
            // Add all existing nodes and edges to the new engine: every one the working graph shows,
            // which is every one with nothing hidden. The view goes first, so a node it hides never
            // reaches the engine and an engine that reads the snapshot reads the view's.
            layoutEngineInternals.setView(engine, this.shownNow());
            const nodeArray = this.nodesWithBodies(engine);
            const edgeArray = this.edgesWithLinks(engine);
            const edgeRows = this.unbuiltEdgeRowsFor(engine);
            // Every body before any edge, as on the object path: an edge reaching ngraph first
            // makes its ends' bodies in edge order, and a seeded simulation draws another picture.
            this.addBodies(engine, nodeArray);
            layoutEngineInternals.addEdges(engine, edgeArray);
            this.edgeRowsOf(engine)?.add(edgeRows);

            this.engine = engine;
            this.engineDimension = dimension;

            // BEFORE `init()`, which freezes a snapshot and therefore re-enters
            // `onSnapshotReplaced` -- where an unrecorded driver would look like a decision that
            // had changed and start this rebuild over again.
            this.runningDriver = driver;
            this.holdBeforeInit(engine, members);
            await engine.init();
            if (!how.live()) {
                throw canceledBuild();
            }

            this.addLateArrivals(engine, nodeArray, edgeArray, edgeRows);

            this.liftIntoDepth(engine, how);
            // A 2D/3D switch starts a force engine from where its nodes are drawn, not from the
            // seed's jumble around the origin, which the camera then framed as giant nodes (#9279).
            this.flattenOnSwitch(engine, how);

            // AFTER init(), and before any step runs. See `replayPins`.
            this.replayPins(engine, nodeArray);
            this.members = members;
            this.membersOwed = members !== null && nodeArray.length === 0;
            if (this.holdsAny()) {
                this.applyHold(engine, nodeArray);
            }

            // Update DataManager with new layout engine
            this.dataManager.setLayoutEngine(engine);
            dataManagerInternals.setLayoutRows(this.dataManager, this.lateRowsOf(engine));
            dataManagerInternals.setLayoutEdgeRows(this.dataManager, this.edgeRowsOf(engine));

            await this.startArrangement(engine, type, nodeArray, edgeArray.length, how);

            // Dispose previous engine after successful init
            previousEngine?.dispose();

            viewLog.info("layout changed", { from: previousEngine?.type ?? null, to: type });

            // Emit layout changed event
            this.eventManager.emit("layout-changed", {
                layoutType: type,
                options: layoutOpts,
            } satisfies Omit<LayoutChangedEvent, "type">);
        } catch (error) {
            // THE ENGINE THAT FAILED IS TOLD TO LET GO. It is discarded here and never used
            // again, and it never became the running layout, so no later switch will reach it --
            // this is its only moment. The element's own nineteen hold nothing and do nothing
            // with the call; a plugin that opened a worker, a socket or a GPU buffer in its
            // constructor would otherwise leak one per failed attempt.
            engine.dispose();
            transitions?.end();

            // Restore previous layout engine if initialization failed
            this.engine = previousEngine;
            this.engineDimension = previousDimension;
            this.members = previousMembers;
            this.runningDriver = previousDriver;
            this.driverOptions = previousDriverOptions;
            this.dataManager.setLayoutEngine(previousEngine);
            dataManagerInternals.setLayoutRows(this.dataManager, this.lateRowsOf(previousEngine));
            dataManagerInternals.setLayoutEdgeRows(this.dataManager, this.edgeRowsOf(previousEngine));

            // Canceled or overtaken is not a failure: nothing is reported.
            if (!how.live()) {
                throw canceledBuild();
            }

            throw this.reportLayoutFailure(type, error, "initialised");
        }
    }

    /**
     * The same fixed layout, rebuilt for the other dimension, keeps every node where it is drawn:
     * a switch put each node moved by `positions.set` or a drag back at its data position (#9637).
     * Rebuilt over a changed view, it keeps the spread it first drew the graph with, so a filter
     * moves no shown node (#11716).
     * @param engine - The engine just built, not yet initialized.
     * @param how - The build; a 2D/3D switch of the same layout continues, a view change keeps the spread.
     */
    private continueFixed(engine: LayoutEngine, how: BuildOptions): void {
        const previous = this.layoutEngine;
        if (!(engine instanceof FixedLayout && previous instanceof FixedLayout)) {
            return;
        }

        if (how.lift === true || how.flatten === true) {
            engine.continueFrom(previous, how.lift === true);
        } else if (how.followsView === true) {
            engine.keepSpread(previous);
        }
    }

    /**
     * Start a 3D simulation from the 2D drawing, every node at its X and Y, and lift it into depth.
     *
     * WHY. A force engine built for 3D placed fresh bodies near the origin: switching a settled 2D
     * drawing to 3D showed a ball for seconds, which spread into another drawing, and the reader lost
     * their mental map (issue #9372). Started on the plane, a settled drawing has next to no force
     * out of it and stays flat, so each placed, unpinned node is given a seeded depth of up to
     * `LIFT_DEPTH` of the drawing's width. An engine that can be woken (`wakeForLift`) rises to it
     * over `RISE_STEPS` steps while it keeps stepping, so the reader sees the clusters rise; any
     * other is put `LIFT_JITTER` off the plane at once. A Z the array already holds is kept.
     * @param engine - The engine just built and initialized.
     * @param how - The build; only one with `lift` set is lifted.
     */
    private liftIntoDepth(engine: LayoutEngine, how: BuildOptions): void {
        this.#rise = null;
        // A static engine computes its own 3D drawing; only a simulation starts from where nodes are.
        if (how.lift !== true || engine instanceof StaticLayoutEngine) {
            return;
        }

        const positions = this.dataManager[WRITABLE_LANE];
        const rows = positions.count;
        const at = { x: 0, y: 0, z: 0 };
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (let row = 0; row < rows; row++) {
            if (positions.isPlaced(row)) {
                positions.read(row, at);
                minX = Math.min(minX, at.x);
                maxX = Math.max(maxX, at.x);
                minY = Math.min(minY, at.y);
                maxY = Math.max(maxY, at.y);
            }
        }

        const width = Math.max(maxX - minX, maxY - minY);
        const rises = engine.wakeForLift();
        const amplitude = (rises ? LIFT_DEPTH : LIFT_JITTER) * (width > 0 ? width : 1);
        const random = mulberry32(LIFT_SEED);
        const lifted: number[] = [];
        const steps: number[] = [];
        for (let row = 0; row < rows; row++) {
            if (!positions.isPlaced(row) || positions.isPinned(row)) {
                continue;
            }

            positions.read(row, at);
            if (at.z !== 0) {
                continue;
            }

            const z = (random() * 2 - 1) * amplitude;
            if (rises) {
                lifted.push(row);
                steps.push(z / RISE_STEPS);
            } else {
                positions.write(row, at.x, at.y, z);
            }
        }

        engine.loadArrangement();
        if (lifted.length > 0) {
            this.#rise = { engine, rows: lifted, steps, left: RISE_STEPS };
        }
    }

    /**
     * Take one step of a lift into depth (see `liftIntoDepth`): move every rising node its share of
     * the way, hand the engine the moved bodies and wake it, so it steps from them.
     * @param engine - The current engine.
     */
    private riseStep(engine: LayoutEngine | undefined): void {
        const rise = this.#rise;
        if (rise === null) {
            return;
        }

        // A new layout ends it.
        if (rise.engine !== engine) {
            this.#rise = null;
            return;
        }

        if (--rise.left === 0) {
            this.#rise = null;
        }

        const positions = this.dataManager[WRITABLE_LANE];
        const at = { x: 0, y: 0, z: 0 };
        for (const [i, row] of rise.rows.entries()) {
            // A node pinned or removed since the lift began stays where it is.
            if (row < positions.count && positions.isPlaced(row) && !positions.isPinned(row)) {
                positions.read(row, at);
                positions.write(row, at.x, at.y, at.z + rise.steps[i]);
            }
        }

        engine.loadArrangement();
        engine.wakeForLift();
    }

    /**
     * Draw the arrived style paint before a layout that keeps nodes apart by their drawn size (`nodeGap`) reads every
     * node's size, which it does when it starts. The build before it awaits the accelerator's probe, which ends at no
     * fixed point against the frames that draw a load's style paint, so without this the layout started on unstyled
     * sizes or on styled ones -- or on a mix, as frames draw the paint in batches -- and one seeded layout drew two
     * pictures from load to load (#6030). A layout without `nodeGap` reads no sizes and is left to the frames.
     * @param layoutOpts - The options the engine is built with.
     */
    private drawPaintForSizes(layoutOpts: object): void {
        if (((layoutOpts as { nodeGap?: unknown }).nodeGap ?? null) !== null) {
            this.drawArrivedPaint?.();
        }
    }

    /**
     * Build the engine that draws a layout, and connect a snapshot engine's reports.
     * @param type - The layout the consumer asked for, which every report names.
     * @param driver - The engine that draws it.
     * @param driverClass - That engine's class.
     * @param layoutOpts - The options the engine is built with.
     * @param how - Whether the build is still wanted.
     * @returns The engine, not yet initialized.
     */
    private async buildEngine(
        type: string,
        driver: string,
        driverClass: LayoutEngineStatics,
        layoutOpts: Record<string, unknown>,
        how: BuildOptions,
    ): Promise<LayoutEngine> {
        // A layout the element drives through `@graphty/layout`'s simulation seam declares which
        // simulation it is, and is the one kind of engine `LayoutEngine.get` cannot build: it
        // needs the graph's acceleration controller, which a registered class is never handed.
        const { simulationType } = driverClass as { simulationType?: SimulationType };

        let engine: LayoutEngine | null;
        try {
            if (simulationType === undefined) {
                engine = LayoutEngine.get(driver, layoutOpts);
            } else {
                if (this.acceleration === null) {
                    throw new GraphtyError({
                        code: "E_INTERNAL",
                        message:
                            `the layout "${driver}" runs on the graph's acceleration controller, and this layout ` +
                            "manager has no graph context to read one from",
                        source: "layout",
                        details: { layoutType: type },
                    });
                }

                // `plan()` answers from the CURRENT status and does not wait for the probe, so
                // without this a layout set from the element's attribute would decide "CPU"
                // while a GPU was a microtask away from attaching. `ready()` is also where the
                // `required` policy refuses to continue with nothing attached -- before an
                // engine exists, which is why it belongs in this try and not the next one.
                await this.acceleration.ready();
                if (!how.live()) {
                    throw canceledBuild();
                }

                const init: SimulationEngineInit = {
                    type: simulationType,
                    layoutType: type,
                    options: resolveSimulationOptions(
                        simulationType,
                        standInOptions(type, driver, layoutOpts),
                        this.styles.config.behavior.layout,
                    ),
                    controller: this.acceleration,
                    report: (error) => {
                        this.reportLayoutFailure(type, error, "stepped");
                    },
                    dataManager: this.dataManager,
                    // An edge stored with no `Edge` is simulated by row and drawn by its row line.
                    builtEdges: () => dataManagerInternals.builtEdges(this.dataManager).values(),
                    // Every node under "objects", where every row has its `Node`, as before.
                    builtNodes: () =>
                        this.dataManager.renderLimits?.batched() === true
                            ? dataManagerInternals.builtNodes(this.dataManager)
                            : this.dataManager.nodes.values(),
                    rowSpacingRadius: () => {
                        const table =
                            this.dataManager.renderLimits?.batched() === true
                                ? (this.graphContext?.getRowTable?.() ?? null)
                                : null;
                        return table === null
                            ? null
                            : (row, flat) => (row === INVALID_INDEX ? null : table.spacingRadiusOf(row, flat));
                    },
                    fromSeed: how.fromSeed,
                    weightMeaning: this.weightMeaningFor(type),
                    drawnTarget: () => this.graphContext?.getDrawnTarget?.() ?? null,
                };
                engine = new SimulationLayoutEngine(init);
            }
        } catch (error) {
            if (!how.live()) {
                throw canceledBuild();
            }

            throw this.reportLayoutFailure(type, optionRefusal(type, error, layoutOpts) ?? error, "built");
        }

        if (engine instanceof SnapshotLayoutEngine) {
            this.connectSnapshotEngine(type, engine);
        }

        // Under renderPath "batched" a static engine lays out every row of the graph, a row
        // drawn with no Node included; under "objects" it publishes node by node, as before. A
        // third party's SimpleLayoutEngine arranges `this.nodes`, so it is handed a Node for
        // every row instead.
        if (laysOutRows(engine)) {
            simpleLayoutInternals.attachRows(
                engine,
                this.dataManager,
                () => this.dataManager.renderLimits?.batched() ?? false,
                () => this.graphContext,
            );
        }

        simpleLayoutInternals.whilePaused(engine, () => this._paused);

        if (engine) {
            // What the engine reads the graph through: the working graph, never the store.
            layoutEngineInternals.setWorkingSource(engine, () => this.scopeSource?.input?.() ?? null);
            engine.clusterColumn = (path, graph = wholeGraph(this.dataManager)) =>
                this.scopeSource?.nodeValues?.(graph, path) ?? null;
            engine.rowRecord = (row) => dataManagerInternals.unbuiltRecord(this.dataManager, row);
            engine.storeRowOf = (id) => dataManagerInternals.rowOf(this.dataManager, id);
        }

        if (!engine) {
            // The class was in the registry a moment ago and building it produced nothing, which
            // only a host that has replaced `LayoutEngine.get` can arrange. Treated as the name
            // not answering, because from the caller's side that is what happened.
            throw unknownLayout(type);
        }

        return engine;
    }

    /**
     * Route a single-pass engine's progress, warnings, failure and arrival to the element.
     * @param type - The layout the consumer asked for, which every report names.
     * @param built - The engine.
     */
    private connectSnapshotEngine(type: string, built: SnapshotLayoutEngine): void {
        snapshotLayoutInternals.connect(built, {
            progress: (progress) => {
                this.eventManager.emit("layout-progress", { layoutType: type, ...progress });
            },
            warn: (warning) => {
                this.warnLayout(type, warning);
            },
            fail: (error) => {
                this.#flushAnswered(built, false);
                if (this.layoutEngine === built) {
                    this.running = false;
                }

                this.reportLayoutFailure(type, error, "stepped");
            },
            column: (graph, path) => this.scopeSource?.nodeValues?.(graph, path) ?? null,
            weightMeaning: this.weightMeaningFor(type),
            rowData: (row) => dataManagerInternals.unbuiltRecord(this.dataManager, row),
            rowHalfExtents: (row) => this.measuredRow(row)?.half ?? null,
            rowBorderReach: (row) => this.measuredRow(row)?.border ?? 0,
            positionScale: () => this.graphContext?.getStyles().config.data.knownFields.positionScale,
            knownFields: () => this.graphContext?.getStyles().config.data.knownFields,
            rankSets: () => this.dataManager.rankSets,
            drawPaint: () => {
                this.drawArrivedPaint?.();
            },
            arrived: () => {
                // The answer is published by the next frame's step, which runs only while the
                // layout does.
                if (this.layoutEngine === built && !this.restoring()) {
                    this.running = true;
                }

                this.#flushAnswered(built, true);
            },
        });
    }

    /** Who waits on {@link LayoutManager.answered}, by the engine whose answer they wait for. */
    readonly #answerWaiters = new Map<LayoutEngine, (() => void)[]>();

    /**
     * Settles once the layout in force has put its answer in the position array: at once unless it
     * is still computing one asynchronously, else once that answer arrives (published then, without
     * waiting for a frame) or the run fails. A replaced engine's waiters are left unsettled.
     * @returns Settles, never rejecting.
     * @internal
     */
    answered(): Promise<void> {
        const engine = this.layoutEngine;
        if (!(engine instanceof StaticLayoutEngine) || !simpleLayoutInternals.waiting.has(engine)) {
            return Promise.resolve();
        }

        return new Promise((resolve) => {
            const waiters = this.#answerWaiters.get(engine) ?? [];
            waiters.push(resolve);
            this.#answerWaiters.set(engine, waiters);
        });
    }

    /**
     * Settle whoever waits on an engine's answer.
     * @param engine - The engine whose run ended.
     * @param arrived - Whether its answer arrived, to be published now for them.
     */
    #flushAnswered(engine: LayoutEngine, arrived: boolean): void {
        const waiters = this.#answerWaiters.get(engine);
        if (waiters === undefined) {
            return;
        }

        this.#answerWaiters.delete(engine);
        if (arrived && this.layoutEngine === engine && !this.restoring()) {
            this.publishOrReport();
        }

        for (const resolve of waiters) {
            resolve();
        }
    }

    /**
     * The rows drawn with no `Node`, under renderPath "batched"; none under "objects".
     * @returns A mask by row number, 1 for such a row, or null when there is none. A mask, not a
     *   set: at a million rows building a set of them cost about 0.1 s of every layout start.
     */
    private columnRows(): Uint8Array | null {
        if (this.dataManager.renderLimits?.batched() !== true) {
            return null;
        }

        // A row stored with no `Node` is one too, painted or not yet.
        const drawn = this.graphContext?.getNodeBatches?.()?.columnRowIndices() ?? [];
        const unbuilt = dataManagerInternals.unbuiltRows(this.dataManager);
        let bound = 0;
        for (const rows of [drawn, unbuilt]) {
            for (const row of rows) {
                bound = Math.max(bound, row + 1);
            }
        }

        if (bound === 0) {
            return null;
        }

        const mask = new Uint8Array(bound);
        for (const rows of [drawn, unbuilt]) {
            for (const row of rows) {
                mask[row] = 1;
            }
        }

        return mask;
    }

    /**
     * {@link LayoutManager.columnRows} for an engine that takes rows, which alone is handed them: gathering them cost
     * about 10 ms at 100k rows of every build of any other engine (issue #11867).
     * @param bodies - The engine's row taker, or null for an engine that takes none.
     * @returns The mask, or null.
     */
    private columnRowsFor(bodies: unknown): Uint8Array | null {
        return bodies === null ? null : this.columnRows();
    }

    /**
     * A row as the row table measured it, under renderPath "batched" only: the "objects" path reads its `Node`s.
     * @param row - The row; INVALID_INDEX for none.
     * @returns Its extent; null off "batched", for no row, or before the row is measured.
     */
    private measuredRow(row: number): TableExtent | null {
        if (row === INVALID_INDEX || this.dataManager.renderLimits?.batched() !== true) {
            return null;
        }

        const extent = this.graphContext?.getRowTable?.()?.extentOf(row);
        return extent === undefined || extent.scale <= 0 ? null : extent;
    }

    /**
     * How far a row drawn with no `Node` reaches, as the row table measured it, for `nodeGap`: what its `Node` would
     * answer for `layoutRadius` and `drawnHalfExtents`.
     * @param row - The row; INVALID_INDEX for none.
     * @returns The reach; null off renderPath "batched", for no row, or before the row is measured.
     */
    private rowExtent(row: number): RowExtent | null {
        const extent = this.measuredRow(row);
        if (extent === null) {
            return null;
        }

        // `layoutRadius` counts the border, so a row reaches as far whether or not it has its `Node`.
        const { half, border } = extent;
        return extent.round === null
            ? { radius: Math.max(half.x, half.y, half.z) + border, half }
            : { radius: extent.round + border, half: null };
    }

    /**
     * How an engine is handed a row stored with no `Node` after it started: d3 and ngraph take a
     * body for it, a static engine or a simulation reads it from the snapshot, and any other
     * engine lays out only `Node`s, so every row stored under it gets one.
     * @param engine - The engine, or none.
     * @returns The hand-over, or null.
     */
    private lateRowsOf(engine: LayoutEngine | undefined): ((ids: readonly NodeIdType[]) => void) | null {
        const bodies = layoutEngineInternals.rowTaker(engine);
        if (bodies) {
            return (ids) => {
                bodies.addRows(ids, {
                    getSnapshot: () => wholeGraph(this.dataManager),
                    positions: this.dataManager[WRITABLE_LANE],
                    extentOf: (id) => this.rowExtent(wholeGraph(this.dataManager).ids.indexOf(id)),
                });
            };
        }

        return placesLateRows(engine) ? () => undefined : null;
    }

    /**
     * How an engine is handed an edge stored with no `Edge`: d3 and ngraph take its edge row, an
     * engine that reads the snapshot (a static engine, a simulation) needs nothing, and any other
     * engine lays out only `Edge`s, so every edge stored under it gets one.
     * @param engine - The engine, or none.
     * @returns The hand-over, or null.
     */
    private edgeRowsOf(engine: LayoutEngine | undefined): LayoutEdgeRows | null {
        const bodies = layoutEngineInternals.rowTaker(engine);
        if (bodies) {
            return {
                add: (rows) => {
                    bodies.addEdgeRows(rows);
                },
                remove: (keys) => {
                    bodies.removeEdgeRows(keys);
                },
                adopt: (key, e) => bodies.adoptEdgeRow(key, e),
            };
        }

        if (!placesLateRows(engine) || laysEdgeRoutes(engine)) {
            return null;
        }

        // A static engine holds the late `Edge` without laying out again; a simulation holds none.
        return laysOutRows(engine)
            ? {
                  ...noLayoutEdgeRows,
                  adopt: (_key, e) => {
                      simpleLayoutInternals.adoptEdge(engine, e);
                      return true;
                  },
              }
            : noLayoutEdgeRows;
    }

    /**
     * The edges a new engine is handed as `Edge`s: the built ones when it takes the others as edge
     * rows or needs none of them, otherwise every edge, building an `Edge` for each.
     * @param engine - The new engine.
     * @returns The edges.
     */
    private edgesWithLinks(engine: LayoutEngine): Edge[] {
        return this.edgeRowsOf(engine) === null
            ? [...this.dataManager.edges.values()]
            : [...dataManagerInternals.builtEdges(this.dataManager).values()];
    }

    /**
     * The edge rows a new d3 or ngraph engine is handed for the edges stored with no `Edge`.
     * @param engine - The new engine.
     * @returns The rows; none for any other engine.
     */
    private unbuiltEdgeRowsFor(engine: LayoutEngine): EdgeRow[] {
        if (layoutEngineInternals.rowTaker(engine) === null) {
            return [];
        }

        // An edge the working graph hides, by itself or with an end, is not laid out.
        const view = layoutEngineInternals.view(engine);
        const shown =
            view?.graph !== wholeGraph(this.dataManager)
                ? undefined
                : (row: number): boolean => row < view.graph.edgeCount && maskTest(view.edges, row);
        return dataManagerInternals.unbuiltEdgeRows(this.dataManager, shown);
    }

    /**
     * The nodes a new engine is handed: every `Node` but one whose row is drawn with no `Node`,
     * which a d3 or ngraph engine is handed as its row instead, so that no row has two bodies.
     * An engine that lays out no row it was not handed a `Node` for (a third party's that is no
     * static engine) is handed a `Node` for every row, built for it.
     * @param engine - The new engine.
     * @returns The nodes.
     */
    private nodesWithBodies(engine: LayoutEngine): Node[] {
        return this.candidateNodes(engine).filter((n) => layoutEngineInternals.takesNode(engine, n));
    }

    /**
     * The nodes an engine is handed as `Node`s, before the working graph leaves any out: see
     * {@link LayoutManager.nodesWithBodies}.
     * @param engine - The engine.
     * @returns The nodes.
     */
    private candidateNodes(engine: LayoutEngine): Node[] {
        const byRow = layoutEngineInternals.rowTaker(engine) !== null || placesLateRows(engine);
        const nodes = byRow
            ? [...dataManagerInternals.builtNodes(this.dataManager)]
            : [...this.dataManager.nodes.values()];
        // Each `Node` is asked about its own row: gathering every row drawn with no `Node` cost about 10 ms at 100k
        // rows, and a build asked twice (issue #11867).
        if (nodes.length === 0 || this.dataManager.renderLimits?.batched() !== true) {
            return nodes;
        }

        const batches = this.graphContext?.getNodeBatches?.() ?? null;
        return nodes.filter(
            (n) =>
                batches?.drawsColumnRow(n.index) !== true &&
                dataManagerInternals.unbuiltAt(this.dataManager, n.index) === undefined,
        );
    }

    /**
     * Hand a new engine its bodies: each `Node` and, under renderPath "batched", a d3 or ngraph
     * engine a body for each row drawn with no `Node`, in row order as on the object path. A
     * seeded simulation's picture depends on the order its bodies were made in, so built `Node`s
     * first and rows after drew another picture whenever a load mixed the two.
     * @param engine - The new engine.
     * @param nodes - Its `Node`s.
     */
    private addBodies(engine: LayoutEngine, nodes: Node[]): void {
        const bodies = layoutEngineInternals.rowTaker(engine);
        const rows = this.columnRowsFor(bodies);
        if (!bodies || rows === null) {
            layoutEngineInternals.addNodes(engine, nodes);
            return;
        }

        const snapshot = wholeGraph(this.dataManager);
        const source: D3RowSource = {
            getSnapshot: () => wholeGraph(this.dataManager),
            positions: this.dataManager[WRITABLE_LANE],
            extentOf: (id) => this.rowExtent(wholeGraph(this.dataManager).ids.indexOf(id)),
        };
        const byRow = new Map<number, Node>();
        const later: Node[] = [];
        for (const n of nodes) {
            if (n.index >= 0 && n.index < snapshot.nodeCount) {
                byRow.set(n.index, n);
            } else {
                later.push(n);
            }
        }

        // A row the working graph hides gets no body.
        const view = layoutEngineInternals.view(engine);
        const hidden = (row: number): boolean =>
            view !== null && view.graph === snapshot && row < view.graph.nodeCount && !maskTest(view.nodes, row);
        let ids: NodeIdType[] = [];
        for (let row = 0; row < snapshot.nodeCount; row++) {
            const n = byRow.get(row);
            if (n !== undefined) {
                if (ids.length > 0) {
                    bodies.addRows(ids, source);
                    ids = [];
                }

                layoutEngineInternals.addNodes(engine, [n]);
            } else if (rows[row] === 1 && !hidden(row)) {
                ids.push(snapshot.ids.idOf(row));
            }
        }

        if (ids.length > 0) {
            bodies.addRows(ids, source);
        }

        layoutEngineInternals.addNodes(engine, later);
    }

    /**
     * Give a freshly initialized engine the nodes and edges that arrived while it initialized.
     * @param engine - The new engine.
     * @param nodeArray - The nodes it was given before `init()`.
     * @param edgeArray - The edges it was given before `init()`.
     * @param edgeRows - The edge rows it was given before `init()`.
     */
    private addLateArrivals(
        engine: LayoutEngine,
        nodeArray: readonly Node[],
        edgeArray: readonly Edge[],
        edgeRows: readonly EdgeRow[],
    ): void {
        // WHAT ARRIVED WHILE `init()` WAS AWAITED went to the previous engine, which the
        // DataManager still holds until the swap below. A load that replaces the dataset
        // clears (which rebuilds the layout) and adds its records in the same turn, so without
        // this the new engine would start empty and lay out nothing.
        const known = new Set(nodeArray);
        const knownEdges = new Set(edgeArray);
        layoutEngineInternals.addNodes(
            engine,
            this.nodesWithBodies(engine).filter((n) => !known.has(n)),
        );
        layoutEngineInternals.addEdges(
            engine,
            this.edgesWithLinks(engine).filter((e) => !knownEdges.has(e)),
        );
        // An edge row built or removed meanwhile went from the previous engine only.
        const rows = this.unbuiltEdgeRowsFor(engine);
        const now = new Set(rows.map((row) => row.key));
        const knownRows = new Set(edgeRows.map((row) => row.key));
        const handOver = this.edgeRowsOf(engine);
        handOver?.remove([...knownRows].filter((key) => !now.has(key)));
        handOver?.add(rows.filter((row) => !knownRows.has(row.key)));
    }

    /**
     * Start a freshly built engine, or leave it at rest for a restore.
     * @param engine - The new engine.
     * @param type - The layout the consumer asked for.
     * @param nodeArray - Every node the engine holds.
     * @param edgeCount - How many edges it holds.
     * @param how - Whether this is a restore, and whether the build is still wanted.
     */
    private async startArrangement(
        engine: LayoutEngine,
        type: string,
        nodeArray: readonly Node[],
        edgeCount: number,
        how: BuildOptions,
    ): Promise<void> {
        if (how.restoring) {
            // A restore: the `arrangement` hook writes the coordinates into the array and
            // hands them to this engine next, so it publishes nothing and stays at rest.
            this.preStepsOwed = false;
            this.ownArrangement = false;
            this.running = false;
            // The restored layout is framed as a new one is: an undo of a layout that spread the
            // graph wider brings back the old arrangement inside the old layout's frame.
            this.eventManager.emitLayoutInitialized(type, true);
        } else {
            this.ownArrangement = true;
            let published = false;
            // Run layout pre-steps -- unless there is nothing to step yet, in which case they
            // are owed to the first frame that has something. See `preStepsOwed`.
            // Under renderPath "batched" a row with no Node is something to step as well.
            const batched = this.dataManager.renderLimits?.batched() ?? false;
            const nothingToStep = batched ? this.dataManager.nodes.size === 0 : nodeArray.length === 0;
            if (nothingToStep) {
                // Owed even on a switch to 2D: an empty graph has no arrangement to keep.
                this.preStepsOwed = true;
            } else if (this.flattens(engine, how)) {
                // The arrangement it starts from is already laid out: stepping it before the first
                // frame would move every node away from where the reader just saw it. Nor does the
                // first frame step it: that frame draws the flattened arrangement as it is. Not owed
                // either while a node size is still to come: the engine takes the new size as it
                // steps afterwards, and pre-steps paid then moved every node off its flattened spot.
                this.preStepsOwed = false;
                this.#holdOneFrame = true;
            } else if (this.sizesToCome(engine)) {
                this.preStepsOwed = true;
            } else if (await this.spendPreSteps(engine, how.live)) {
                published = true;
            } else {
                throw canceledBuild();
            }

            // PUBLISHING IS THE ELEMENT'S JOB. An engine's coordinates reach
            // `session.positions` -- the array a drag writes, a re-freeze preserves and an
            // accelerator reads -- only through this call, and an engine that never made it
            // rendered perfectly while leaving every node unplaced. Not twice: the pre-steps
            // publish what they landed as they return, and writing every row again changed
            // nothing (about 22 ms of a 2D/3D switch at 100,000 nodes, issue #11867).
            if (!published) {
                engine.publishPositions();
            }

            this.putOnPlane(engine);

            // STARTED, NOT RESUMED, so a simulation its pre-steps settled is not reheated. The
            // frame loop stops a settled layout, and when one of its frames landed while the
            // pre-steps were awaited -- and a graph loaded before any layout was built reads
            // as settled -- this was a false-to-true that `running` takes for a reader
            // pressing play. The reheat sent Fruchterman-Reingold back to 70% of its budget
            // and ran fifteen more iterations, so the same seed drew two different graphs.
            this.setRunning(true, false);

            this.logger.debug("Layout initialized", {
                type,
                nodeCount: nodeArray.length,
                edgeCount,
            });

            // Request zoom to fit when layout changes
            this.eventManager.emitLayoutInitialized(type, true);
        }
    }

    /**
     * Whether this build starts its engine from the element's arrangement: a 2D/3D switch of a
     * force engine that would otherwise place its bodies from the seed. A static layout computes
     * its own answer for the new dimension, and a {@link SimulationLayoutEngine} adopts the array.
     * @param engine - The engine being built.
     * @param how - How it is built.
     * @returns True to load the arrangement and skip the pre-steps.
     */
    private flattens(engine: LayoutEngine, how: BuildOptions): boolean {
        return how.flatten === true && engine.startsFromArrangement;
    }

    /**
     * On a 2D/3D switch, start a force engine from the arrangement it replaces, on the plane in 2D.
     * See {@link LayoutManager.flattens}.
     * @param engine - The engine being built, initialized.
     * @param how - How it is built.
     */
    private flattenOnSwitch(engine: LayoutEngine, how: BuildOptions): void {
        // The engine drops the Z itself (a 2D engine holds its bodies on the plane), so its first
        // publish flattens every row, and `putOnPlane` builds no `Node` for a row to drop one.
        if (this.flattens(engine, how)) {
            engine.loadArrangement();
        }
    }

    /**
     * Tell a freshly built engine where every pinned node is, and that it is pinned.
     *
     * THIS IS WHY A PIN SURVIVES A LAYOUT CHANGE. The element owns the pin -- it is a byte beside
     * the node's coordinates -- but a live simulation also has to know, or it keeps spending force
     * on a body the element will then refuse to move, and d3 in particular would fix the node at
     * whatever coordinates its own initialization happened to invent.
     *
     * This one method covers all three rebuild paths, because `_setLayoutInternal` is the single
     * funnel for `setLayout`, the 2D/3D view-mode switch and a style template's layout.
     *
     * BOTH HALVES OF THE ORDERING ARE LOAD-BEARING. It runs after `addNodes` and after `init()`,
     * because `NGraphLayoutEngine` throws for a node it has not been told about. And it PLACES
     * BEFORE IT PINS, because `D3GraphLayoutEngine.pin` copies the node's CURRENT simulated
     * position into the fixed-position fields: a bare pin replayed into a fresh engine would nail
     * the node to d3's arbitrary starting coordinates instead of where the reader put it.
     *
     * A 2D ENGINE GETS THE PIN ON THE PLANE. A node pinned in 3D keeps its Z in the position
     * array, and a 2D engine handed that Z keeps it: the node is drawn where the orthographic
     * camera hides the Z, but each of its edges is a flat quad whose length is the 3D distance, so
     * every edge of the pinned node ran past it into empty space. Clicking a node pins it
     * (`pinOnDrag`), so selecting a node and switching to 2D was enough. The X and Y are kept.
     * @param engine - the engine that is about to become current
     * @param nodes - every node in the graph, which is what was just added to that engine
     */
    private replayPins(engine: LayoutEngine, nodes: readonly Node[]): void {
        for (const node of nodes) {
            if (this.dataManager.positions.isPinned(node.index)) {
                this.handPlace(engine, node);
                layoutEngineInternals.pin(engine, node);
            }
        }
    }

    /**
     * Tell an engine where a placed node is, as it can hold it.
     * @param engine - The engine.
     * @param node - The node.
     */
    private handPlace(engine: LayoutEngine, node: Node): void {
        const { positions } = this.dataManager;
        if (positions.isPlaced(node.index)) {
            const placed = { x: 0, y: 0, z: 0 };
            positions.read(node.index, placed);
            layoutEngineInternals.setNodePosition(engine, node, this.onEnginePlane(placed));
        }
    }

    /**
     * A stored position as the current engine can hold it: on the Z = 0 plane for a 2D engine.
     * See `replayPins`; a node held out of a scoped layout carries its Z into 2D the same way.
     * @param at - The position read from the array.
     * @param at.x - Its X, kept.
     * @param at.y - Its Y, kept.
     * @param at.z - Its Z, kept by a 3D engine only.
     * @returns The position to hand the engine.
     */
    private onEnginePlane(at: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
        return { x: at.x, y: at.y, z: this.engineDimension === 2 ? 0 : at.z };
    }

    /**
     * Log a layout failure, tell the consumer about it, and say what to throw.
     *
     * A `GraphtyError` COMES BACK UNCHANGED, which is the whole point: an engine that refused an
     * option or a graph it cannot arrange says so with a code, and that code has to survive the
     * trip to the caller. The element used to wrap every failure in a plain `Error` and then
     * decide whether to wrap it a second time by looking for a phrase in the message, so a
     * plugin's code was lost either way and a failure in the constructor never reached the error
     * event at all.
     * @param type - The layout that failed.
     * @param error - Whatever was thrown.
     * @param phase - What the element was doing, in a word that fits "the layout could not be ...".
     * `"stepped"` is the one that happens to a layout already running: a simulation's batch
     * rejected minutes after set-up finished, and calling that "initialised" reads as a failure
     * to start.
     * @returns The error to throw.
     */
    private reportLayoutFailure(
        type: string,
        error: unknown,
        phase: "built" | "initialised" | "stepped",
    ): GraphtyError {
        const thrown = error instanceof Error ? error : new Error(String(error));

        this.logger.error(`Layout could not be ${phase}`, thrown, { layoutType: type });

        // An uncoded throw from an engine has no better code in the union than this one, and
        // inventing a code is not allowed. An engine that wants a consumer to be able to switch on
        // its failure throws a `GraphtyError`, which comes back untouched. A sibling package's
        // coded throw (the layout package's E_TOO_LARGE, planar's E_NOT_PLANAR) keeps its code and
        // params. The error event carries the same coded error the caller is handed, so a
        // consumer listening for refusals can switch on `code` there too.
        const reported = isGraphtyError(thrown)
            ? thrown
            : GraphtyError.wrap(thrown, {
                  code: "E_INTERNAL",
                  message: `the layout "${type}" could not be ${phase}: ${thrown.message}`,
                  source: "layout",
                  details: { layout: type, phase },
              });

        if (this.graphContext) {
            this.eventManager.emitGraphError(this.graphContext, reported, "layout", { layoutType: type, phase });
        }

        return reported;
    }

    /**
     * Public method for setting layout
     * This goes through the queue when called from Graph
     * @param type - Layout type identifier
     * @param opts - Layout-specific options
     * @param scope - What the layout runs over. Absent keeps the carried scope, `"graph"` clears
     * it, and anything else becomes the carried scope for this and later layouts. Internal: a
     * consumer scopes a layout through `Graph.setLayout`'s `options.scope`.
     * @returns Promise that resolves when layout is set
     * @throws A `GraphtyError` with `E_UNSUPPORTED` for a scope on an engine that is not scoped,
     * or `E_BAD_COMMAND` for a scope that is malformed or names a removed set.
     */
    private async setLayout(type: string, opts: object = {}, scope?: ScopeInput): Promise<void> {
        const twoD = this.graphContext?.is2D() === true;
        // Built outside the `layout` slice, so no slice value describes it any more.
        this.#built = null;
        this.#building++;
        const previous = this.carriedScope;
        if (scope !== undefined) {
            this.carriedScope = scope === "graph" ? undefined : this.requireScopeSource().canonical(scope);
        }

        try {
            await this._setLayoutInternal(type, opts, {
                dimension: twoD ? 2 : 3,
                restoring: false,
                live: () => true,
                explicitScope: scope !== undefined && this.carriedScope !== undefined,
                transition: this.engine !== undefined,
                fromSeed: true,
            });
        } catch (error) {
            this.carriedScope = previous;
            throw error;
        } finally {
            this.#building--;
        }
    }

    /**
     * Whether the engine is built, or being built, for exactly this value of the `layout` slice.
     * Compared by identity: a `layout.set` writes a new value even for the same layout, which is
     * how asking for the same layout again runs it again.
     * @param choice - The value.
     * @returns True when nothing needs building for it.
     */
    isCurrent(choice: LayoutChoice): boolean {
        return (this.#wanted ?? this.#built) === choice;
    }

    /**
     * Whether bringing the engine to this value of the `layout` slice builds a new engine, as
     * {@link LayoutManager.build} decides: another layout, or the same one in a dimension it draws differently.
     * The new engine takes the lane as it is when it is built. False while a build is under way or another
     * value's build is queued.
     * @param choice - The value.
     * @returns True when the engine running now is about to be replaced.
     * @internal
     */
    replacedFor(choice: LayoutChoice): boolean {
        const built = this.#built;
        const queued = this.#wanted === choice && this.#building === 0;
        if (built === null || this.layoutEngine === undefined || (!queued && (this.#wanted ?? built) !== built)) {
            return false;
        }

        const dimension = choice.dimension === "2d" ? 2 : 3;
        if (built.engine === choice.engine && built.scope === choice.scope && this.engineDimension === dimension) {
            // The same layout in the same dimension: new options may be taken by the engine as it stands.
            return false;
        }

        if (built.engine !== choice.engine || built.options !== choice.options || built.scope !== choice.scope) {
            return true;
        }

        const dimensionOpts = LayoutEngine.getOptionsForDimensionByType(choice.engine, dimension);
        return dimensionOpts !== null && Object.keys(dimensionOpts).length > 0;
    }

    /**
     * The `layout` hook: bring the engine to a value of the `layout` slice. A new layout or new
     * options build a new engine; a new dimension rebuilds the engine only when the layout draws
     * differently in two dimensions than in three. Builds run one at a time.
     * @param choice - The value.
     * @param options - How: `restoring` for undo, redo, a restore or a rollback (no pre-steps,
     *     nothing published, left at rest); `signal` stops the build, publishing nothing, when
     *     the command that asked for it is canceled or overtaken.
     * @param options.restoring - Whether this is a restore.
     * @param options.signal - The asking command's signal.
     * @param options.explicitScope - Whether the asking command named the scope.
     * @returns Settles once the engine is built and its pre-steps have landed.
     */
    private apply(
        choice: LayoutChoice,
        options: { readonly restoring: boolean; readonly signal?: AbortSignal; readonly explicitScope?: boolean },
    ): Promise<void> {
        this.#wanted = choice;
        const build = this.#applying.then(async () => {
            this.#building++;
            try {
                await this.build(choice, options);
            } finally {
                this.#building--;
                if (this.#wanted === choice) {
                    this.#wanted = null;
                }
            }
        });
        this.#applying = build.catch(() => undefined);
        return build;
    }

    /**
     * Build what {@link LayoutManager.apply} asked for, when it differs from what is built.
     * @param choice - The value.
     * @param options - How.
     * @param options.restoring - Whether this is a restore.
     * @param options.signal - The asking command's signal.
     * @param options.explicitScope - Whether the asking command named the scope.
     */
    private async build(
        choice: LayoutChoice,
        options: { readonly restoring: boolean; readonly signal?: AbortSignal; readonly explicitScope?: boolean },
    ): Promise<void> {
        // A RESTORE OF THE ARRANGEMENT LANDING MID-BUILD STARTS THE BUILD OVER; it never fails it.
        // The restore drops pre-steps computed from the coordinates it replaced (`loadArrangement`),
        // but the layout is still wanted: only its own command being canceled or overtaken (the
        // signal) ends it. Failing it made a `setLayout` reject with an AbortError whenever another
        // command's rollback -- a queued layout it overtook -- reached the arrangement hook after
        // this build began, which moved with every microtask between the two (issue #5613).
        for (;;) {
            const generation = this.#generation;
            try {
                await this.buildOnce(choice, options, generation);
                return;
            } catch (error) {
                const restoredOnly =
                    options.signal?.aborted !== true && !options.restoring && this.#generation !== generation;
                if (!restoredOnly || (error as Error | null)?.name !== "AbortError") {
                    throw error;
                }
            }
        }
    }

    /**
     * One attempt at {@link LayoutManager.build}, given up when the arrangement is restored under it.
     * @param choice - The value.
     * @param options - How.
     * @param options.restoring - Whether this is a restore.
     * @param options.signal - The asking command's signal.
     * @param options.explicitScope - Whether the asking command named the scope.
     * @param generation - The arrangement generation the attempt began under.
     */
    private async buildOnce(
        choice: LayoutChoice,
        options: { readonly restoring: boolean; readonly signal?: AbortSignal; readonly explicitScope?: boolean },
        generation: number,
    ): Promise<void> {
        const { signal, restoring } = options;
        const live = (): boolean => signal?.aborted !== true && (restoring || this.#generation === generation);
        if (!live()) {
            throw canceledBuild();
        }

        const built = this.#built;
        const dimension = choice.dimension === "2d" ? 2 : 3;
        const sameLayout =
            built !== null &&
            this.layoutEngine !== undefined &&
            built.engine === choice.engine &&
            built.options === choice.options &&
            built.scope === choice.scope;
        if (sameLayout) {
            const dimensionOpts = LayoutEngine.getOptionsForDimensionByType(choice.engine, dimension);
            const redraws = dimensionOpts !== null && Object.keys(dimensionOpts).length > 0;
            if (this.engineDimension === dimension || !redraws) {
                // An engine that draws the same in both still holds its nodes on the plane in 2D.
                this.engineDimension = dimension;
                this.putOnPlane(this.layoutEngine);
                this.#built = choice;
                return;
            }
        }

        // New options that change only what the engine draws under the graph (the location map's
        // `map`) are taken by the engine as it stands: no node moves.
        const engine = this.layoutEngine;
        if (
            built !== null &&
            takesDrawingOptions(engine) &&
            built.engine === choice.engine &&
            built.scope === choice.scope &&
            this.engineDimension === dimension &&
            engine.takeDrawingOptions(choice.options)
        ) {
            this.#built = choice;
            return;
        }

        const previous = this.carriedScope;
        this.carriedScope = choice.scope;
        try {
            await this._setLayoutInternal(choice.engine, choice.options, {
                dimension,
                restoring,
                live,
                explicitScope: options.explicitScope === true,
                // The same layout going from 2D to 3D lifts the drawing rather than starting over (#9372).
                lift:
                    !restoring &&
                    built !== null &&
                    sameArrangement(built, choice) &&
                    this.engineDimension === 2 &&
                    dimension === 3,
                // Only the dimension changed, to 2D: `sameLayout` fell through because the engine
                // redraws. Not to 3D, where a force engine started flat has no force out of the plane.
                // Seeded too: the reader sees the drawing they just had, flattened (#9279), not the
                // seed's own 2D picture.
                flatten: sameLayout && !restoring && dimension === 2,
                // A first layout, a restore and a 2D/3D switch place the nodes in one frame; a static
                // layout's 2D/3D switch still glides (see `_setLayoutInternal`, #11000).
                transition:
                    !restoring && built !== null && this.layoutEngine !== undefined && !sameArrangement(built, choice),
                fromSeed: !restoring,
            });
        } catch (error) {
            this.carriedScope = previous;
            throw error;
        }

        this.#built = choice;
    }

    /**
     * Hand the engine the coordinates the `arrangement` hook has just written. After a restore,
     * the pre-steps of any build still computing from the coordinates it held before are dropped.
     *
     * A 2D ENGINE THEN PUTS EVERY NODE BACK ON THE PLANE, for the reason `replayPins` does: a Z
     * written while the view is 2D -- a script's `positions.set`, a restore -- is hidden by the
     * camera but drawn by the node's edges. The engine publishes the flattened row like any move.
     * @param restoring - Whether undo, redo, a restore or a rollback wrote them.
     * @param wrote - Whether anything was written into the lane, which forward is a
     *     `positions.set`.
     * @param byReader - Whether the reader asked for the restore (undo, redo, a history jump);
     *     false for a rollback of another command's writes, after which a driver rebuild the
     *     restore landed on resumes the layout. Defaults to `restoring`.
     * @returns False when the engine already held the lane as it is, and nothing was handed over.
     */
    loadArrangement(restoring: boolean, wrote = false, byReader = restoring): boolean {
        // Coordinates written over a drawing rising into 3D end the rise where they put it.
        this.#rise = null;
        this.#tookRows = false;
        if (restoring) {
            this.#generation++;
            this.#restoredByReader = byReader;
        }

        // A consumer placed nodes: the arrangement is no longer the layout's alone to start over.
        if (!restoring && wrote) {
            this.ownArrangement = false;
        }

        const engine = this.layoutEngine;
        if (engine === undefined) {
            return false;
        }

        // An undo of a value edit writes no coordinate: the engine took the lane when nothing in it has
        // moved since, and handing every node over again was a walk of a 100,000-node graph (issue #9164).
        // Only a static engine: a simulation's load also stops what it would move on its own, so one that
        // stepped since its last load (between a source draft's sides) went on moving the nodes.
        const lane = this.dataManager[WRITABLE_LANE];
        const agreed = this.#agreed;
        if (
            !wrote &&
            engine instanceof StaticLayoutEngine &&
            agreed?.engine === engine &&
            agreed.changes === lane.changes &&
            agreed.rows === this.#rowSets
        ) {
            engine.keepArrangement();
            return false;
        }

        if (!restoring && wrote && engine instanceof StaticLayoutEngine && this.takeRows(engine)) {
            this.#tookRows = true;
        } else {
            engine.loadArrangement();
            this.putOnPlane(engine);
        }

        this.#agreed = { engine, changes: lane.changes, rows: this.#rowSets };
        return true;
    }

    /**
     * A forward write of a few rows (a dropped node, a script's `positions.set` of some nodes) over a static engine
     * that held the lane before it: the engine takes only the rows changed since it last held it, each through its
     * `Node`, rather than every node. Taking every one was a walk of the whole graph for one drop (issue #10729).
     * @param engine - The current engine.
     * @returns False, taking nothing, when every row has to be taken: the engine has not held the lane since its
     *     graph last changed, the lane cannot name the rows changed since, a row has no `Node` (a removed row, or
     *     one drawn with none under renderPath "batched"), or the layout has a scope.
     */
    private takeRows(engine: StaticLayoutEngine): boolean {
        const lane = this.dataManager[WRITABLE_LANE];
        if (
            engine.stale ||
            engine.heldAt < 0 ||
            layoutEngineInternals.positions(engine) !== lane ||
            this.carriedScope !== undefined
        ) {
            return false;
        }

        const rows = lane.rowsChangedSince(engine.heldAt);
        const nodes = rows?.map((row) => dataManagerInternals.builtNodeAtRow(this.dataManager, row));
        if (nodes === undefined || nodes.includes(undefined)) {
            return false;
        }

        engine.keepArrangement();
        const at = { x: 0, y: 0, z: 0 };
        for (const node of nodes as Node[]) {
            if (engine.readNodePosition(node, at)) {
                layoutEngineInternals.setNodePosition(engine, node, this.onEnginePlane(at));
            }
        }

        engine.holdArray();
        return true;
    }

    /** Whether the last {@link loadArrangement} took only the rows a forward write changed; see {@link takeRows}. */
    #tookRows = false;

    /**
     * Whether the last {@link loadArrangement} took only the rows a forward write changed, so a redraw need place only
     * their nodes; read once, by the redraw that follows it.
     * @returns True once after such a load.
     * @internal
     */
    tookRowsOnly(): boolean {
        const took = this.#tookRows;
        this.#tookRows = false;
        return took;
    }

    /** The engine, the lane's `changes` and the row set when the engine last took the lane; see {@link loadArrangement}. */
    #agreed: { engine: LayoutEngine; changes: number; rows: number } | null = null;

    /** Moves whenever a freeze adds, removes or renumbers node rows, which the engine takes again on a restore. */
    #rowSets = 0;

    /**
     * Under a 2D engine, move every placed node with a Z onto the Z = 0 plane, keeping its X and Y.
     *
     * THE ENGINE IS NOT TRUSTED TO DO IT. An engine that computes a 2D arrangement publishes Z = 0
     * on its own, but one that echoes the stored coordinates back -- `fixed` keeps every placed row
     * exactly as it found it, whatever `dim` it was built with, and a third party's engine may do
     * the same -- carries a 3D Z straight into 2D. The camera hides it; the node's edges, flat
     * quads as long as the 3D distance, do not. Run after anything that can put a Z into the array
     * under a 2D engine: a build (its first publish) and a restore (`loadArrangement`).
     * @param engine - The current engine.
     */
    private putOnPlane(engine: LayoutEngine): void {
        if (this.engineDimension !== 2) {
            return;
        }

        // Walked by row. Under a static engine, a row stored with no `Node` (renderPath "batched") is flattened in
        // the array and the engine takes it by row: getting its `Node` built one for every row with a Z (issue
        // #10031). Any other engine is handed the row's `Node`, as before: reloading a simulation for it restarts
        // its run, and under one only a pinned or held row keeps a Z past its own 2D publish.
        const takesRows = engine instanceof StaticLayoutEngine;
        const lane = this.dataManager[WRITABLE_LANE];
        const { ids, nodeCount } = wholeGraph(this.dataManager);
        const placed = { x: 0, y: 0, z: 0 };
        let rowsWritten = false;
        const rowCount = Math.min(lane.count, nodeCount);
        // Rows already on the plane are skipped straight from the array, which is the whole graph after
        // a 2D engine's own publish, instead of each row asked and read one call at a time (issue #11867).
        // Not while a publish is owed: reading the array would write it.
        const array = lane.owesRows ? null : lane.view(rowCount);
        for (let row = 0; row < rowCount; row++) {
            if ((array !== null && !offPlane(array, row)) || !lane.isPlaced(row)) {
                continue;
            }

            lane.read(row, placed);
            if (placed.z === 0) {
                continue;
            }

            const id = ids.idOf(row);
            const node = takesRows
                ? dataManagerInternals.builtNode(this.dataManager, id)
                : this.dataManager.nodes.get(id);
            if (node !== undefined) {
                layoutEngineInternals.setNodePosition(engine, node, this.onEnginePlane(placed));
            } else if (this.dataManager.nodes.has(id)) {
                lane.write(row, placed.x, placed.y, 0);
                rowsWritten = true;
            }
        }

        if (rowsWritten && takesRows) {
            engine.takeRows();
        }
    }

    /**
     * The dimension the current engine was built for.
     * @returns 2 or 3, or undefined before any engine is built.
     */
    get dimension(): 2 | 3 | undefined {
        return this.engineDimension;
    }

    /**
     * Hand the manager the session it resolves scopes through.
     * @param source - The session's canonicalizer and resolver.
     * @internal
     */
    setScopeSource(source: LayoutScopeSource): void {
        this.scopeSource = source;
    }

    /**
     * The scope layouts run over, as the consumer last set it; undefined for the whole graph.
     * @returns The canonical scope.
     * @internal
     */
    get scope(): Scope | undefined {
        return this.carriedScope;
    }

    /**
     * The layout as a user of the sets it names, for "Used by": present only while a layout
     * is actually holding nodes for its scope.
     * @returns The user and the scope, or undefined.
     * @internal
     */
    scopeUser():
        | {
              readonly user: { readonly kind: "layout"; readonly id?: string; readonly label: string };
              readonly scope: Scope;
          }
        | undefined {
        const scope = this.carriedScope;
        const type = this.layoutType;
        if (this.members === null || scope === undefined || type === undefined) {
            return undefined;
        }

        return { user: { kind: "layout", id: type, label: `Layout (${type})` }, scope };
    }

    /**
     * Let go of every held node when the scope the running layout captured names something that was
     * removed, so the layout runs over the whole graph instead. Nothing throws.
     * @internal
     */
    releaseDetachedScope(): void {
        const scope = this.carriedScope;
        const source = this.scopeSource;
        if (this.members === null || scope === undefined || !source?.detached(scope)) {
            return;
        }

        this.members = null;
        if (this.layoutEngine !== undefined) {
            this.applyHoldMask(this.layoutEngine);
        }

        this.running = true;
    }

    /**
     * The source, or the refusal a manager built without a graph gives for a scope.
     * @returns The source.
     */
    private requireScopeSource(): LayoutScopeSource {
        if (this.scopeSource === null) {
            throw new GraphtyError({
                code: "E_UNSUPPORTED",
                message: "a scope is resolved through the graph's session, and this layout manager has none",
                source: "layout",
                details: { field: "scope" },
            });
        }

        return this.scopeSource;
    }

    /**
     * Capture the members the next layout runs over, or null when it holds nothing.
     * @param scoped - Whether the engine about to be built accepts a scope.
     * @param explicit - Whether the scope came in this call, which is the only case that refuses.
     * @returns The members.
     * @throws The resolver's `GraphtyError` for an explicit scope that cannot be resolved.
     */
    private captureMembers(scoped: boolean, explicit: boolean): ReadonlySet<NodeIdType> | null {
        const scope = this.carriedScope;
        const source = this.scopeSource;
        if (scope === undefined || source === null || !scoped) {
            return null;
        }

        try {
            if (source.detached(scope)) {
                throw new GraphtyError({
                    code: "E_BAD_COMMAND",
                    message:
                        "the scope names a set that was removed or cannot be resolved, so there is nothing to lay out",
                    source: "layout",
                    details: { field: "scope", reason: "detached" },
                });
            }

            const members = new Set(source.members(scope));
            if (members.size === 0 && explicit) {
                // Holding every node would make the layout silently do nothing; a run over the
                // same scope is refused the same way. A carried scope keeps its hold: the members
                // it names may not be loaded yet.
                throw new GraphtyError({
                    code: "E_SCOPE_EMPTY",
                    message: "the scope holds no nodes, so there is nothing to lay out",
                    source: "layout",
                    details: { field: "scope" },
                });
            }

            return members;
        } catch (error) {
            // A CARRIED SCOPE NEVER THROWS: a property setter or the assistant's layout command
            // restarts a layout with it, and a refusal there would reach nobody.
            if (explicit || !isGraphtyError(error)) {
                throw error;
            }

            this.logger.debug("The carried layout scope is inactive", { reason: error.message });
            return null;
        }
    }

    /**
     * A source the reader has been watching is about to grow -- a refresh, a replace, a reload: under
     * `behavior.layout.holdDrawnNodes` the nodes it has drawn are held where they are, and the layout
     * places only what it brings, round them; a seeded layout does not start over from its seed
     * (issue #11626). Off, the default, nothing is held. Held until a layout is built again.
     * @param ids - The nodes the graph holds before the source grows.
     */
    private holdDrawn(ids: ReadonlySet<NodeIdType>): void {
        if (this.styles.config.behavior.layout.holdDrawnNodes !== true || ids.size === 0) {
            return;
        }

        this.grownHeld = ids;
        this.ownArrangement = false;
        if (this.layoutEngine !== undefined) {
            this.applyHoldMask(this.layoutEngine);
        }
    }

    /**
     * Hold some nodes where they are, or let them go: a source draft's preview, so what the draft adds
     * is laid out round the graph the reader has, which stays put. The reader's own scope is untouched.
     * The arrangement is no longer the layout's alone to start over: a seeded start would move them.
     * @param ids - The nodes, or null.
     * @param wake - Whether there are nodes to lay out round them: a layout at rest steps again. One that
     *     settled while a new row waited for its mask would leave it where the engine dropped it.
     */
    private holdDraft(ids: ReadonlySet<NodeIdType> | null, wake: boolean): void {
        if (ids === null && this.draftHeld === null) {
            return;
        }

        this.draftHeld = ids;
        this.ownArrangement = false;
        if (this.layoutEngine !== undefined) {
            this.applyHoldMask(this.layoutEngine);
        }

        // Let go, the nodes the preview held are free to move, but a simulation that settled round them
        // is at rest and would never step again: it steps from where they are once the layout runs
        // (issue #10215). Whether it runs stays the caller's: a Before or a cancel restores at rest.
        if (ids === null) {
            this.layoutEngine?.wakeForLift();
        }

        if (wake) {
            this.takeSeeds();
            this.layoutEngine?.wakeForLift();
            this.running = true;
        }
    }

    /**
     * Put some nodes a held preview does not hold where they are given, and hold them there too: a node the
     * draft adds, moved off one the graph holds, is not laid back over it. A later `holdDraft` lets them go.
     * @param places - The places by id.
     */
    private holdDraftAt(places: ReadonlyMap<NodeIdType, Place>): void {
        if (this.draftHeld === null || places.size === 0) {
            return;
        }

        this.seeds = new Map([...this.seeds, ...places]);
        this.holdDraft(new Set([...this.draftHeld, ...places.keys()]), true);
    }

    /**
     * Say where the next nodes of some ids start.
     * @param places - The places by id; empty for nowhere in particular.
     */
    private seedPlaces(places: ReadonlyMap<NodeIdType, Place>): void {
        this.seeds = new Map(places);
    }

    /** Put each seeded node the graph now holds where it starts, once. */
    private takeSeeds(): void {
        const engine = this.layoutEngine;
        if (engine === undefined) {
            return;
        }

        for (const [id, place] of this.seeds) {
            const node = this.dataManager.nodes.get(id);
            if (node === undefined || !validRow(node.index)) {
                continue;
            }

            try {
                layoutEngineInternals.setNodePosition(engine, node, this.onEnginePlane({ ...place }));
                this.seeds.delete(id);
            } catch {
                // An engine not told of the node yet takes its place at the next pass.
            }
        }
    }

    /**
     * Whether the layout may not move a node: it is outside the running scope, or a draft's preview holds it.
     * @param id - The node.
     * @returns True when it may not.
     */
    private holdsNode(id: NodeIdType): boolean {
        return (
            (this.members !== null && !this.members.has(id)) ||
            this.draftHeld?.has(id) === true ||
            this.grownHeld?.has(id) === true
        );
    }

    /**
     * Whether any node is held: outside the running scope, by a draft's preview, or drawn before the
     * source grew under `behavior.layout.holdDrawnNodes`.
     * @returns True when the engine needs a hold mask.
     */
    private holdsAny(): boolean {
        return this.members !== null || this.draftHeld !== null || this.grownHeld !== null;
    }

    /**
     * Hand an engine the rows it may not move, as the graph now stands: the ones outside the running
     * scope and the ones a draft's preview holds; none when there is neither.
     * @param engine - The engine.
     */
    private applyHoldMask(engine: LayoutEngine): void {
        if (!this.holdsAny()) {
            engine.setHoldMask(null, 0);
        } else {
            engine.setHoldMask(...this.holdMaskOf());
        }
    }

    /**
     * The hold mask for the graph as it stands.
     * @returns The mask and the rows it covers.
     */
    private holdMaskOf(): [NodeMask, number] {
        // Batched: by row from the snapshot, since iterating the nodes builds a `Node` for every
        // row, each read through an engine that does not hold it yet.
        if (this.dataManager.renderLimits?.batched() === true) {
            const { ids, nodeCount } = wholeGraph(this.dataManager);
            const held = makeMask(nodeCount);
            for (let row = 0; row < nodeCount; row++) {
                if (this.holdsNode(ids.idOf(row))) {
                    maskSet(held, row, true);
                }
            }

            return [held, nodeCount];
        }

        let rows = 0;
        for (const node of this.dataManager.nodes.values()) {
            if (validRow(node.index)) {
                rows = Math.max(rows, node.index + 1);
            }
        }

        const mask = makeMask(rows);
        for (const node of this.dataManager.nodes.values()) {
            if (validRow(node.index) && this.holdsNode(node.id)) {
                maskSet(mask, node.index, true);
            }
        }

        return [mask, rows];
    }

    /**
     * Hand a new engine its hold before `init()` as well as after it, so a simulation starting from its seed
     * keeps the held rows where they are (see `SimulationLayoutEngine.load`). `members` is recorded first: the
     * freeze inside `init()` rebuilds the mask from it.
     * @param engine - The engine about to be initialized.
     * @param members - The members it lays out, or null when unscoped.
     */
    private holdBeforeInit(engine: LayoutEngine, members: ReadonlySet<NodeIdType> | null): void {
        this.members = members;
        // A layout built again lays out every node: what an arrival held is let go.
        this.grownHeld = null;
        if (this.holdsAny()) {
            this.applyHoldMask(engine);
        }
    }

    /**
     * Tell a freshly built scoped engine where every held node is, and then hold them.
     *
     * Placed first for the reason `replayPins` places before it pins: a live simulation's own idea
     * of where a node is starts wherever its initialization put it, and d3 fixes a node at that.
     * @param engine - The engine about to become current.
     * @param nodes - The nodes the engine was handed (`nodesWithBodies`); a row stored with no `Node` is placed by row.
     */
    private applyHold(engine: LayoutEngine, nodes: readonly Node[]): void {
        for (const node of nodes) {
            if (this.holdsNode(node.id)) {
                this.handPlace(engine, node);
            }
        }

        if (!this.holdsAny()) {
            engine.setHoldMask(null, 0);
            return;
        }

        const [held, rows] = this.holdMaskOf();
        this.holdRowsOnPlane(engine, held, rows);
        // A simulation's held rows with no `Node` are placed by row as the mask holds them (`holdRowBodies`).
        engine.setHoldMask(held, rows);
    }

    /**
     * Under a 2D static engine, put each held row stored with no `Node` (renderPath "batched") on the plane in the
     * array and have the engine take it by row, as {@link putOnPlane} does: getting its `Node` would build one for
     * every held row (issue #10052). A simulation places its held rows itself as it holds them.
     * @param engine - The engine about to become current.
     * @param held - The hold mask ({@link holdMaskOf}): the rows the layout may not move.
     * @param rows - The rows the mask covers.
     */
    private holdRowsOnPlane(engine: LayoutEngine, held: NodeMask, rows: number): void {
        if (this.engineDimension !== 2 || !(engine instanceof StaticLayoutEngine)) {
            return;
        }

        const lane = this.dataManager[WRITABLE_LANE];
        const placed = { x: 0, y: 0, z: 0 };
        let rowsWritten = false;
        for (let row = 0; row < Math.min(lane.count, rows); row++) {
            if (!maskTest(held, row) || !lane.isPlaced(row)) {
                continue;
            }

            lane.read(row, placed);
            if (placed.z !== 0 && dataManagerInternals.builtNodeAtRow(this.dataManager, row) === undefined) {
                lane.write(row, placed.x, placed.y, 0);
                rowsWritten = true;
            }
        }

        if (rowsWritten) {
            engine.takeRows();
        }
    }

    /**
     * Run the configured number of simulation steps, stopping early if the layout arrives.
     *
     * `preSteps` is what makes a screenshot of a physics layout the same picture twice: an
     * unstepped force layout is a graph in mid-flight, and how far it has flown depends on when
     * the picture was taken.
     *
     * A SIMULATION CANNOT BE STEPPED IN A TIGHT SYNCHRONOUS LOOP, which is why this is
     * asynchronous and why both the path that spends the pre-steps when a layout is built and the
     * path that pays owed ones later come through here rather than each writing their own loop. A
     * simulation's step is a BATCH: an accelerated one is fire-and-forget, and a simulation that
     * already has a few batches in flight returns the oldest of them instead of submitting
     * another, so a loop that calls `step()` a thousand times without waiting has all but the
     * first couple coalesced away and draws a graph the consumer asked to be far more arranged
     * than it is -- silently, because a coalesced batch is not an error. So a simulation is
     * awaited one chunk at a time, the chunk being the largest batch the GPU package takes, and
     * every other engine keeps the plain loop, whose `step()` returns having done the work.
     * @param engine - the engine to settle.
     * @param live - Asked after every await: false once the build that spends them is canceled or
     *     overtaken, or the arrangement was restored since, and then nothing is published.
     * @returns True once every pre-step has been taken and published; false when stopped.
     */
    private async spendPreSteps(engine: LayoutEngine, live: () => boolean): Promise<boolean> {
        const { preSteps } = this.styles.config.behavior.layout;

        // Cleared before the first await, so a frame that arrives while the chunks are still in
        // flight does not order the same count a second time.
        this.preStepsOwed = false;
        // A group that follows its members is held before the first step, so it pushes nothing.
        this.syncFollowers();

        if (engine instanceof SimulationLayoutEngine) {
            for (let remaining = preSteps; remaining > 0 && !engine.isSettled;) {
                const chunk = Math.min(remaining, MAX_ITERATIONS_PER_STEP_CHUNK);
                this.#chunksInFlight++;
                try {
                    await engine.stepAsync(chunk);
                } finally {
                    this.#chunksInFlight--;
                }

                if (!live()) {
                    return false;
                }

                remaining -= chunk;
            }
        } else {
            // An engine stepped here publishes on every step, and a resting one lets its publish
            // scratch go after each publish; so it is held through the loop and let go once, below.
            layoutEngineInternals.rest(engine, false);
            for (let i = 0; i < preSteps; i++) {
                // Stop if layout has settled
                if (engine.isSettled) {
                    break;
                }

                engine.step();
            }
        }

        // Published HERE rather than by each caller, because this is the only place that knows
        // when the steps have actually landed: a caller that published after the call would
        // publish the arrangement of the frame before for an accelerated simulation, and one that
        // published in a `then` would publish a frame late for every other engine.
        engine.publishPositions();
        layoutEngineInternals.rest(engine, !this._running);
        return true;
    }

    /**
     * Whether a layout that keeps nodes apart by their drawn size (`nodeGap`) would spend its pre-steps before
     * every size has been drawn. A style pass arrives, and the object rows build their meshes over several
     * frames, on the clock; pre-steps spent then took whichever sizes had arrived, so the same seed drew a
     * different graph built before the nodes were drawn than after, and on the object rows than on the batch.
     * The pre-steps are owed instead, and paid on the first frame with every size.
     * @param engine - The engine about to spend them.
     * @returns True while a size is still to come.
     */
    private sizesToCome(engine: LayoutEngine): boolean {
        const painter = this.graphContext?.getStylePainter?.();
        return engine.spacesBySize && (painter?.isPainting === true || painter?.hasPendingNodes === true);
    }

    /**
     * Spend the pre-steps a layout built over an empty graph could not spend at the time.
     *
     * WHY THIS EXISTS. `preSteps` promises the simulation is run that many times BEFORE THE FIRST
     * FRAME IS DRAWN, and for the commonest graph there is -- one whose data arrives after it is
     * constructed -- it never ran at all. The element's constructor queues its default layout
     * immediately, so `_setLayoutInternal` reached the pre-step loop holding zero nodes, where an
     * engine's `isSettled` is still its initial `true`; the loop broke on iteration zero and the
     * configured count was simply lost. The graph then arrived in front of the reader over the
     * following seconds instead, and a screenshot taken during them was a graph in mid-flight.
     *
     * So the count is owed rather than spent, and paid here: on the first frame at which there is
     * a node to move. This runs inside the render loop's update, which is called before
     * `scene.render()`, so an engine that steps on the spot really is stepped before the frame is
     * drawn -- and because it waits for a node rather than for a particular call, it does not
     * matter whether the data arrived in one batch, in ten, or from a fetch that finished a
     * second later. A simulation's batches land over the next few frames instead, because no
     * caller inside a render loop can wait for a device; what {@link LayoutManager.spendPreSteps}
     * guarantees for one is that every owed iteration is computed rather than coalesced away.
     */
    private runPreStepsOnceThereIsSomethingToStep(): void {
        const engine = this.layoutEngine;
        if (!this.preStepsOwed || !engine) {
            return;
        }

        // The DataManager adds every node to the engine as it creates it, so this is the same
        // question as "does the engine have anything to move" without walking an iterable on
        // every frame of an empty graph.
        //
        // NOR WHILE ANOTHER GRAPH WRITE IS QUEUED. `nodeData` and `edgeData` are two commands, and
        // a frame that fell between them (a busy machine, issue #10483) paid the pre-steps and
        // stepped over the nodes alone; the edges then reheated an unseeded layout from wherever
        // those steps had got to, so the same data drew another picture. The frame loop does not
        // step either while the payment is owed, so the first step runs over the whole run of
        // writes, however the frames fall between them.
        if (this.dataManager.nodes.size === 0 || this.graphWritesWaiting() || this.sizesToCome(engine)) {
            return;
        }

        const generation = this.#generation;
        const live = (): boolean => this.layoutEngine === engine && this.#generation === generation;
        void this.spendPreSteps(engine, live).catch((error: unknown) => {
            // A rejected batch has to be reported from here: nothing awaits this call, and an
            // unhandled rejection is the one failure shape a consumer cannot see.
            this.reportLayoutFailure(engine.type, error, "stepped");
        });
    }

    /**
     * Whether data that has just arrived starts the running layout over, built over the whole
     * graph as it now stands.
     *
     * A SEEDED LAYOUT DRAWS ITS DATA, NOT THE ORDER IT ARRIVED IN. An incremental engine such as
     * ngraph places newcomers from wherever the graph has got to, so a consumer that set
     * `nodeData` after one fetch and `edgeData` after another got a different picture from one
     * that set both together: the frames between had spent the pre-steps, and stepped, over the
     * nodes alone (issue #650). How far the graph had got depends on how many frames ran, which
     * is the consumer's timing and the machine's speed. Starting over gives the arrangement the
     * same seed draws over the same data in one write.
     *
     * Only while the arrangement is the layout's own work: once a consumer has placed nodes, or a
     * restore has, or a node was removed, newcomers are placed around them. Only a SEEDED layout, which is the one that
     * promises a picture; an unseeded one keeps the graph the reader has been watching. Not while
     * pre-steps are owed, because the first frame spends them over everything there is by then.
     * Not while a new layout waits its turn, which is built over the whole graph anyway, nor while
     * another graph write waits, whose own pass starts the layout over once for the whole run.
     * A static layout reloads over the whole graph at every freeze already. A simulation reloads
     * too, but from the arrangement the frames before had stepped it to, so a seeded one starts
     * over from its seed like any other (issue #3379).
     * @returns True when the layout starts over.
     */
    private restartsForNewData(): boolean {
        const engine = this.layoutEngine;
        return (
            this.ownArrangement &&
            !this.preStepsOwed &&
            !this.replacing() &&
            !this.graphWritesWaiting() &&
            engine !== undefined &&
            !(engine instanceof StaticLayoutEngine) &&
            typeof (this.driverOptions as { seed?: unknown }).seed === "number"
        );
    }

    /**
     * The working graph a layout runs over now, or null for the whole graph: the option is off, or
     * nothing is hidden.
     * @returns The view, or null.
     */
    private shownNow(): WorkingView | null {
        const view = this.scopeSource?.working?.() ?? null;
        return view === null || view.whole ? null : view;
    }

    /**
     * Hand a running engine the working graph of the snapshot that has just replaced its own, and
     * bring what it holds into line: a node an edit added that the filter hides leaves it, and one
     * the edit brought into view joins it. The simulation bridge reads the view itself.
     * ponytail: one walk of the nodes and edges per freeze while a view is in play; a row diff of the
     * two views replaces it if a filtered graph ever streams in large freezes.
     * @param engine - The running engine.
     */
    private followShownRows(engine: LayoutEngine): void {
        const before = layoutEngineInternals.view(engine);
        const now = this.shownNow();
        layoutEngineInternals.setView(engine, now);
        if ((before === null && now === null) || engine instanceof SimulationLayoutEngine) {
            return;
        }

        // The `Node`s and `Edge`s it is handed on a build, so that under renderPath "batched" no
        // row gets a `Node` or an `Edge` built for it here.
        const heldNodes = new Set(engine.nodes);
        for (const node of this.candidateNodes(engine)) {
            const taken = layoutEngineInternals.takesNode(engine, node);
            if (taken && !heldNodes.has(node)) {
                layoutEngineInternals.addNode(engine, node);
            } else if (!taken && heldNodes.has(node)) {
                layoutEngineInternals.removeNode(engine, node);
            }
        }

        const heldEdges = new Set(engine.edges);
        for (const edge of this.edgesWithLinks(engine)) {
            const taken = layoutEngineInternals.takesEdge(engine, edge);
            if (taken && !heldEdges.has(edge)) {
                layoutEngineInternals.addEdge(engine, edge);
            } else if (!taken && heldEdges.has(edge)) {
                layoutEngineInternals.removeEdge(engine, edge);
            }
        }
    }

    /**
     * Whether what is shown is no longer what the running layout was built over, so
     * {@link LayoutManager.followView} would lay the graph out again.
     * @returns True when it would.
     * @internal
     */
    viewChanged(): boolean {
        const engine = this.layoutEngine;
        return engine !== undefined && !sameShown(layoutEngineInternals.view(engine), this.shownNow());
    }

    /**
     * Lay the graph out again when what is shown is no longer what the running layout was built
     * over: a filter change, a time-window commit, or an undo or redo of one, while the session
     * reads the working graph or `layout.visibleOnly` is on (design/working-graph/design.md,
     * section 7); or when either was switched. A restore brings back an arrangement of its own.
     * Hidden nodes keep their last positions; nodes that came back start from theirs; the same
     * layout, with the same options, runs once more over the view, with the animated transition.
     * Queued behind every build already asked for, and counted as a build. An undo or a redo builds
     * it at rest instead: history brings back the arrangement it held, and nothing moves.
     * @param atRest - Whether an undo or a redo changed what is shown.
     * @returns Settles once the layout has been built again, or at once when nothing changed.
     * @internal
     */
    followView(atRest = false): Promise<void> {
        const engine = this.layoutEngine;
        if (
            engine === undefined ||
            (!atRest && this.restoring()) ||
            sameShown(layoutEngineInternals.view(engine), this.shownNow())
        ) {
            return Promise.resolve();
        }

        const generation = this.#generation;
        // A play changes the filter every frame: one relayout waiting to start covers them all, and
        // reads what is shown when it starts.
        const queued = this.#relayoutQueued;
        if (queued?.generation === generation && queued.atRest === atRest) {
            return queued.done;
        }

        this.#building++;
        const rebuild = this.#applying.then(async () => {
            this.#relayoutQueued = null;
            await this.#rebuildOverView(atRest, generation);
        });
        this.#applying = rebuild.catch(() => undefined);
        // A wait for the graph to settle waits for it: it is going to move the nodes.
        const scene = this.graphContext?.getScene();
        const record = scene === undefined ? undefined : pendingWorkOf(scene);
        const tracked = record?.track("layout", WHAT_RELAYOUT_IS, rebuild, "wait") ?? rebuild;
        const done = tracked
            .catch(() => {
                // Reported by `_setLayoutInternal`, which left the running layout in place; a
                // restore that overtook the rebuild is not a failure either.
            })
            .finally(() => {
                this.#building--;
            });
        this.#relayoutQueued = { generation, atRest, done };
        return done;
    }

    /**
     * The rebuild {@link LayoutManager.followView} queues: the running layout, with its options,
     * built again over what is shown now. At rest, for an undo or a redo, it publishes nothing and
     * keeps the arrangement history brought back; otherwise it runs, with the animated transition,
     * unless a restore has come since it was asked for.
     * @param atRest - Whether to build it at rest.
     * @param generation - The restore generation it was asked for under.
     */
    async #rebuildOverView(atRest: boolean, generation: number): Promise<void> {
        const running = this.layoutEngine;
        if (
            running === undefined ||
            (!atRest && this.#generation !== generation) ||
            sameShown(layoutEngineInternals.view(running), this.shownNow())
        ) {
            return;
        }

        const now = this.#generation;
        await this._setLayoutInternal(running.type, this.driverOptions, {
            dimension: this.engineDimension ?? 3,
            restoring: atRest,
            live: () => this.#generation === now,
            explicitScope: false,
            transition: !atRest,
            followsView: true,
        });
    }

    /**
     * Build the running layout again over the graph as it stands, spending its pre-steps there
     * and then: see {@link LayoutManager.restartsForNewData}. Awaited inside the derivation pass
     * that added the data, so every step it takes lands before that step seals, and counted as a
     * build, so no frame steps the engine it replaces meanwhile. Pins survive, as they survive any
     * rebuild (`replayPins`).
     */
    private async restart(): Promise<void> {
        const engine = this.layoutEngine;
        if (engine === undefined) {
            return;
        }

        const generation = this.#generation;
        this.#building++;
        const rebuild = this._setLayoutInternal(engine.type, this.driverOptions, {
            dimension: this.engineDimension ?? 3,
            restoring: false,
            live: () => this.#generation === generation,
            explicitScope: false,
            fromSeed: true,
            // Every node already drawn gets a new place: it travels there under `layoutTransition`
            // like any other new layout, not in one frame (issue #9424).
            transition: true,
        });
        this.#applying = rebuild.catch(() => undefined);
        try {
            await rebuild;
        } catch {
            // Reported by `_setLayoutInternal`, which left the engine that was running in place; a
            // restore that overtook the rebuild is not a failure. Thrown from here, it would abort
            // the derivation pass that added the data.
        } finally {
            this.#building--;
        }
    }

    /**
     * Take the members a scoped layout built over an empty graph owes, once nodes have arrived:
     * the layout starts now, over the nodes its scope names among them.
     */
    private takeOwedMembers(): void {
        const engine = this.layoutEngine;
        if (!this.membersOwed || engine === undefined || this.dataManager.nodes.size === 0) {
            return;
        }

        this.membersOwed = false;
        this.members = this.captureMembers(true, false);
        // The nodes a build hands the engine: every `Node` only where the engine takes no rows (issue #10052).
        this.applyHold(engine, this.members === null ? [] : this.nodesWithBodies(engine));
    }

    /**
     * The groups that follow their members, when the behavior asks for it: see
     * `behavior.layout.groupsFollowMembers`.
     * @returns The groups with no stored position.
     */
    private followingGroups(): readonly NodeGroup[] {
        return this.styles.config.behavior.layout.groupsFollowMembers === false ? [] : this.dataManager.groups;
    }

    /**
     * Tell the engine which rows are groups following their members, when that has changed: a
     * new engine, new groups, or a freeze that renumbered them. Held, they are never moved by a
     * layout step and exert no force.
     */
    private syncFollowers(): void {
        const engine = this.layoutEngine;
        if (engine === undefined) {
            return;
        }

        // The store's row, building no `Node`: under renderPath "batched" one built here, while a layout being tried
        // holds the data manager, would belong to that layout alone, and a refused one would take it away with it.
        const rowOf = (id: NodeIdType): number | undefined => {
            const index = dataManagerInternals.rowOf(this.dataManager, id);
            return validRow(index) ? index : undefined;
        };
        const groups = new Map<number, number[]>();
        for (const { group, members } of this.followingGroups()) {
            const index = rowOf(group);
            if (index !== undefined) {
                groups.set(
                    index,
                    members.map(rowOf).filter((row) => row !== undefined),
                );
            }
        }

        const key = JSON.stringify([...groups]);
        if (engine === this.followersOf && key === this.followersKey) {
            return;
        }

        this.followersOf = engine;
        this.followersKey = key;
        layoutEngineInternals.setFollowers(engine, groups.size === 0 ? null : new Set(groups.keys()), groups);
    }

    /**
     * Place every group with no stored position on its members' bounding box, padded by its
     * largest member's radius: its position is the box's center, written as a placement, and the
     * box is what {@link LayoutManager.groupBox} answers and the node is drawn at. A group inside a
     * group counts with its own box. Called before the nodes are drawn, every frame they are.
     */
    placeGroups(): void {
        this.syncFollowers();
        const engine = this.layoutEngine;
        const groups = this.followingGroups();
        this.groupBoxes.clear();
        this.groupPads.clear();
        if (engine === undefined || groups.length === 0) {
            return;
        }

        const byId = new Map(groups.map((g) => [g.group, g]));
        const at = { x: 0, y: 0, z: 0 };
        const { positions, nodes } = this.dataManager;
        for (const group of groups) {
            const box = this.boxOf(group, byId, new Set());
            const node = nodes.get(group.group);
            if (box === null || node === undefined || !validRow(node.index)) {
                continue;
            }

            const placed = positions.isPlaced(node.index);
            if (placed) {
                positions.read(node.index, at);
            }

            const { center } = box;
            if (!placed || Math.abs(at.x - center.x) + Math.abs(at.y - center.y) + Math.abs(at.z - center.z) > 1e-6) {
                layoutEngineInternals.setNodePosition(engine, node, this.onEnginePlane(center));
            }
        }
    }

    /**
     * One group's box: its members' extents (an inner group's own box), padded by its largest
     * member's radius, or an inner group's margin when that is larger, so a group around another
     * is drawn around it rather than over it, as a nested Graphviz cluster is. Remembered in
     * {@link groupBoxes}.
     * @param group - The group.
     * @param byId - Every following group, by id.
     * @param seen - The groups on the way here, so a cycle ends.
     * @returns The box, or null when no member is placed.
     */
    private boxOf(group: NodeGroup, byId: ReadonlyMap<NodeIdType, NodeGroup>, seen: Set<NodeIdType>): GroupBox | null {
        const known = this.groupBoxes.get(group.group);
        if (known !== undefined || seen.has(group.group)) {
            return known ?? null;
        }

        seen.add(group.group);
        const laid = this.laidBox(group, byId, seen);
        if (laid !== undefined) {
            return laid;
        }

        const sizing = this.dataManager.nodes.get(group.group)?.groupSizing;
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        let pad = 0;
        for (const id of group.members) {
            const inner = byId.get(id);
            const extent = inner === undefined ? this.nodeExtent(id) : this.boxOf(inner, byId, seen);
            if (extent === null) {
                continue;
            }

            const c = [extent.center.x, extent.center.y, extent.center.z];
            const h = [extent.half.x, extent.half.y, extent.half.z];
            for (let axis = 0; axis < 3; axis++) {
                min[axis] = Math.min(min[axis], c[axis] - h[axis]);
                max[axis] = Math.max(max[axis], c[axis] + h[axis]);
            }

            if (sizing?.includeLabels === true) {
                this.growByLabel(id, extent.center, min, max);
            }

            pad = Math.max(pad, inner === undefined ? extent.half.x : (this.groupPads.get(inner.group) ?? 0));
        }

        if (!Number.isFinite(min[0])) {
            return null;
        }

        // A group its style sizes (a Cytoscape.js compound parent) is sized as that style says;
        // any other reaches its largest member's radius, or an inner group's margin, past them.
        const sized = sizing === undefined ? { box: paddedBox(min, max, pad), pad } : sizedGroupBox(min, max, sizing);
        this.groupBoxes.set(group.group, sized.box);
        this.groupPads.set(group.group, sized.pad);
        return sized.box;
    }

    /**
     * Grow a members' box by where a member's label draws its words: the words' rectangle on the
     * label plane's world bounds, taken relative to the member's mesh, around the member's box
     * center now (the plane follows its node, which may have moved since the last frame drew it),
     * bounded as Cytoscape.js bounds a label ({@link labelBounds}).
     * @param id - The member.
     * @param at - The member's center now.
     * @param min - The box's low corner, grown in place.
     * @param max - Its high corner, grown in place.
     */
    private growByLabel(id: NodeIdType, at: GroupBox["center"], min: number[], max: number[]): void {
        const node = this.dataManager.nodes.get(id);
        const label = node?.wordedLabel;
        const plane = label?.labelMesh;
        if (node === undefined || !label || !plane || plane.isDisposed() || !plane.isEnabled()) {
            return;
        }

        plane.computeWorldMatrix(true);
        const { minimumWorld: lo, maximumWorld: hi } = plane.getBoundingInfo().boundingBox;
        const words = label.textBounds;
        const origin = node.drawnWorldPosition;
        // the words' fractions run across from the plane's left and down from its top; y runs up
        const w = hi.x - lo.x;
        const h = hi.y - lo.y;
        const box = labelBounds(
            {
                x0: at.x + lo.x + words.left * w - origin.x,
                x1: at.x + lo.x + words.right * w - origin.x,
                y0: at.y + hi.y - words.bottom * h - origin.y,
                y1: at.y + hi.y - words.top * h - origin.y,
            },
            at.y,
            label.emHeight * h,
            label.pixelHeight * h,
        );
        min[0] = Math.min(min[0], box.x0);
        max[0] = Math.max(max[0], box.x1);
        min[1] = Math.min(min[1], box.y0);
        max[1] = Math.max(max[1], box.y1);
    }

    /**
     * The box of a group its layout laid out itself, as Graphviz lays a cluster: its members' drawn
     * boxes (an inner group's own box), reaching past them on each side as far as the layout drew
     * it past them -- its margin, its label and the edges it routes inside it. So it is drawn where
     * the layout drew it, and still follows its members when one is moved. Remembered as
     * {@link boxOf} remembers a box, its largest margin as its pad.
     * @param group - The group.
     * @param byId - Every following group, by id.
     * @param seen - The groups on the way here, so a cycle ends.
     * @returns The box, or undefined when the layout laid no margins for the group or no member is placed.
     */
    private laidBox(
        group: NodeGroup,
        byId: ReadonlyMap<NodeIdType, NodeGroup>,
        seen: Set<NodeIdType>,
    ): GroupBox | undefined {
        const row = this.dataManager.nodes.get(group.group)?.index;
        const engine = this.layoutEngine;
        const margins = row === undefined || engine === undefined ? undefined : laidGroupMargins.get(engine)?.get(row);
        if (margins === undefined) {
            return undefined;
        }

        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        for (const id of group.members) {
            const inner = byId.get(id);
            const extent = inner === undefined ? this.nodeBox(id) : this.boxOf(inner, byId, seen);
            for (let axis = 0; extent !== null && axis < 3; axis++) {
                const c = [extent.center.x, extent.center.y, extent.center.z][axis];
                const h = [extent.half.x, extent.half.y, extent.half.z][axis];
                min[axis] = Math.min(min[axis], c - h);
                max[axis] = Math.max(max[axis], c + h);
            }
        }

        if (!Number.isFinite(min[0])) {
            return undefined;
        }

        const x0 = min[0] - margins.left;
        const x1 = max[0] + margins.right;
        const y0 = min[1] - margins.bottom;
        const y1 = max[1] + margins.top;
        const box: GroupBox = {
            center: { x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: (min[2] + max[2]) / 2 },
            half: { x: (x1 - x0) / 2, y: (y1 - y0) / 2, z: (max[2] - min[2]) / 2 },
        };
        this.groupBoxes.set(group.group, box);
        this.groupPads.set(group.group, Math.max(margins.left, margins.right, margins.bottom, margins.top));
        return box;
    }

    /**
     * Where a placed node is and how far its drawn surface reaches along each axis: the box a
     * layout that sizes nodes by their drawn extents (Graphviz) lays it out as.
     * @param id - The node.
     * @returns Its center and half extents, or null when it is not placed.
     */
    private nodeBox(id: NodeIdType): GroupBox | null {
        const extent = this.nodeExtent(id);
        const node = this.dataManager.nodes.get(id);
        return extent === null || node === undefined ? extent : { center: extent.center, half: node.drawnHalfExtents };
    }

    /**
     * Where a placed node is and how far its drawn sphere reaches.
     * @param id - The node.
     * @returns Its center and its radius on every axis, or null when it is not placed.
     */
    private nodeExtent(id: NodeIdType): GroupBox | null {
        const node = this.dataManager.nodes.get(id);
        const { positions } = this.dataManager;
        if (node === undefined || !validRow(node.index) || !positions.isPlaced(node.index)) {
            return null;
        }

        const center = { x: 0, y: 0, z: 0 };
        positions.read(node.index, center);
        const r = node.drawnRadius;
        return { center, half: { x: r, y: r, z: r } };
    }

    /**
     * The box a group with no stored position is drawn at, from the last {@link placeGroups}.
     * @param id - The node.
     * @returns Its center and half extents, or undefined for a node that is no such group.
     */
    groupBox(id: NodeIdType): GroupBox | undefined {
        return this.groupBoxes.get(id);
    }

    /**
     * Step the layout engine forward
     */
    step(): void {
        // An engine being built spends its own pre-steps; a frame stepping it meanwhile would
        // publish what a canceled build computed.
        //
        // Nothing steps while undo, redo, a restore or a rollback is on its way to the position
        // array either: the `arrangement` hook places the restored coordinates, and a step before
        // it has run would move the arrangement being restored. The frames after it step again.
        //
        // Nor while a new layout waits its turn: see `replacing`.
        //
        // Nor while a chunk of pre-steps is on the device. Owed pre-steps are paid outside a build,
        // over several frames, and a simulation takes more than one batch in flight: a frame's
        // batch submitted beside a chunk ran iterations the pre-steps did not count and moved where
        // the next chunk read `settled`, so a slow device -- on which frames fall inside a chunk --
        // ended the same seed somewhere else than a fast one (issue #3533). The frames step again
        // once the pre-steps are paid, as they do after a build's.
        if (this.#building > 0 || this.preStepsInFlight || this.restoring() || this.replacing()) {
            return;
        }

        this.runPreStepsOnceThereIsSomethingToStep();
        if (this.preStepsInFlight || (this.preStepsOwed && this.dataManager.nodes.size > 0)) {
            // The payment just started has its first chunk on the device, or it waits for sizes or
            // for the graph writes queued behind this one.
            return;
        }
        this.syncFollowers();

        const engine = this.layoutEngine;
        if (this.running) {
            this.riseStep(engine);
        }

        if (engine && this.running && !engine.isSettled) {
            // Under reduced motion the layout runs unseen and is drawn once, settled: an engine that
            // publishes from its own step (ngraph, d3, a third party's) must not move the rows meanwhile.
            if (this.reducedMotion) {
                layoutEngineInternals.stepUnseen(engine);
            } else {
                engine.step();
            }

            if (this.reducedMotion && !engine.isSettled && ++this.#unseenSteps < MAX_UNSEEN_STEPS) {
                return;
            }

            this.#unseenSteps = 0;
            // See the note in `_setLayoutInternal`: the element publishes, not the engine.
            engine.publishPositions();
            this.steppedPublishes++;
        } else if (engine instanceof SimulationLayoutEngine && this.running) {
            // An accelerated batch lands after the frame that submitted it published, so the batch
            // that settled the simulation is published here, on the frame that finds it settled and
            // stops the layout (issue #3379).
            engine.publishPositions();
            this.steppedPublishes++;
        }
    }

    /**
     * Whether motion is reduced: a running layout is stepped without being drawn until it settles,
     * then drawn once. Set by the graph from its `reducedMotion` setting.
     */
    reducedMotion = false;

    /** Set by a 2D/3D switch that flattened the arrangement, so the next frame draws it unstepped. */
    #holdOneFrame = false;

    /** A 2D drawing rising into 3D: the rows, each one's move per step and the steps left. See `liftIntoDepth`. */
    #rise: { engine: LayoutEngine; rows: number[]; steps: number[]; left: number } | null = null;

    /**
     * Whether this frame takes no layout steps, which is once after a 2D/3D switch flattened the
     * arrangement: that frame draws every node where it was (issue #9279). Asked once per frame.
     * @returns True for the one frame held.
     * @internal
     */
    takeFrameHold(): boolean {
        const held = this.#holdOneFrame;
        this.#holdOneFrame = false;
        return held;
    }

    /** Steps taken unseen under reduced motion since the last publish; see `MAX_UNSEEN_STEPS`. */
    #unseenSteps = 0;

    /**
     * Whether the frame should leave the nodes where they are drawn: motion is reduced and the
     * running layout has stepped since it was last drawn, unsettled.
     * @returns True while the layout runs unseen.
     */
    get drawingHeld(): boolean {
        return this.reducedMotion && this.running && this.#unseenSteps > 0 && this.layoutEngine?.isSettled === false;
    }

    /**
     * How many times {@link LayoutManager.step} has published the engine's answer into the
     * position array. A frame that sees it change knows the array holds the engine's answer, so the
     * rows a batch draws need no `Node.update` to be placed (design/rendering/row-renderer.md 4.2).
     * @internal
     */
    steppedPublishes = 0;

    /**
     * Step the layout ONCE, whatever the frame loop's multiplier is.
     *
     * The name is the difference a reader of `UpdateManager` needs: a simulation layout does its
     * whole frame's work in one call -- the batch it submits computes `iterationsPerStep`
     * iterations -- so stepping it `stepMultiplier` times a frame would queue work the device
     * cannot retire.
     */
    stepBatch(): void {
        this.step();
    }

    /**
     * Get node position from layout engine
     * @param node - Node to get position for
     * @returns Node position as [x, y, z] or undefined if not available
     */
    getNodePosition(node: Node): [number, number, number] | undefined {
        const engine = this.layoutEngine;
        const position = engine === undefined ? undefined : layoutEngineInternals.positionOf(engine, node);
        if (!position) {
            return undefined;
        }

        return [position.x, position.y, position.z ?? 0];
    }

    /**
     * Whether the layout engine has converged: the positions are final.
     *
     * A layout that was stopped part-way is NOT settled; it is {@link LayoutManager.isPaused}. A
     * reader that only needs "positions are not moving right now" asks `!running || isSettled`.
     * @returns True when the engine has converged, or when there is no engine.
     */
    get isSettled(): boolean {
        // A drawing still rising into 3D is not final, whatever the engine says between its steps.
        return (this.layoutEngine?.isSettled ?? true) && this.#rise === null;
    }

    /**
     * Whether the layout was stopped before it converged, so its positions are not final.
     * @returns True when the layout is not running and has not settled.
     */
    get isPaused(): boolean {
        return !this.running && !this.isSettled;
    }

    /**
     * Whether the layout is moving: `running`, `paused` (stopped before it converged) or `settled`.
     * @returns The motion.
     */
    get motion(): LayoutMotion {
        if (this.running) {
            return "running";
        }

        return this.isSettled ? "settled" : "paused";
    }

    /**
     * Tell `onMotion` when the motion differs from what it was last told. Called whenever running
     * starts or stops, and by the frame loop for what changes without that (a new engine built
     * while paused, which may converge at once).
     */
    checkMotion(): void {
        const { motion } = this;
        if (motion !== this.#toldMotion) {
            this.#toldMotion = motion;
            if (motion === "running") {
                this.#runningSince = performance.now();
            }
            this.logger.info(`layout ${motion}`, {
                layoutType: this.layoutType ?? null,
                ...(motion === "running" ? {} : { ms: Math.round(performance.now() - this.#runningSince) }),
            });
            this.onMotion?.(motion);
        }
    }

    /**
     * Get nodes from layout engine
     * @returns Iterable of nodes managed by the layout engine
     */
    get nodes(): Iterable<Node> {
        return this.layoutEngine?.nodes ?? [];
    }

    /**
     * Get edges from layout engine
     * @returns Iterable of edges managed by the layout engine
     */
    get edges(): Iterable<Edge> {
        return this.layoutEngine?.edges ?? [];
    }

    /**
     * Get current layout type
     * @returns Current layout type identifier or undefined if no layout is set
     */
    get layoutType(): string | undefined {
        return this.layoutEngine?.type;
    }

    /**
     * Get layout statistics
     * @returns Object containing layout statistics
     */
    getStats(): {
        /** The engine in force, such as `"ngraph"`, or undefined before a layout is built. */
        layoutType: string | undefined;
        /** Whether the layout is moving the nodes. */
        isRunning: boolean;
        /** Whether the positions are final: the layout converged, or there is none. */
        isSettled: boolean;
        /** Whether the layout was stopped before it converged, so its positions are not final. */
        isPaused: boolean;
        /** How many nodes the layout places. */
        nodeCount: number;
        /** How many edges the layout reads. */
        edgeCount: number;
    } {
        const nodeCount = this.layoutEngine ? Array.from(this.layoutEngine.nodes).length : 0;
        const edgeCount = this.layoutEngine ? Array.from(this.layoutEngine.edges).length : 0;

        return {
            layoutType: this.layoutType,
            isRunning: this.running,
            isSettled: this.isSettled,
            isPaused: this.isPaused,
            nodeCount,
            edgeCount,
        };
    }

    /**
     * Check if layout engine is currently set
     * @returns True if layout engine is set, false otherwise
     */
    hasLayoutEngine(): boolean {
        return this.layoutEngine !== undefined;
    }

    /**
     * Publish the running engine's answer, reporting a refusal as {@link LayoutManager.updatePositions} does
     * instead of throwing it into the frame that asked (planar's E_NOT_PLANAR between a batch's writes).
     * @returns False when the engine refused the graph, and so placed nothing.
     * @internal
     */
    publishOrReport(): boolean {
        const engine = this.layoutEngine;
        if (engine === undefined) {
            return true;
        }

        try {
            engine.publishPositions();
            return true;
        } catch (error) {
            this.reportLayoutFailure(engine.type, error, "stepped");
            return false;
        }
    }

    /**
     * Settle nodes that reached the graph after this layout was already running.
     *
     * Still hands back a promise, because a plugin that has to fetch or recompute something to
     * place a newcomer will need one and the element's callers already await it; the work the
     * engines here do is synchronous.
     * @param nodes - The nodes that have just arrived.
     * @returns A promise that resolves once the newcomers have been placed.
     */
    updatePositions(nodes: Node[]): Promise<void> {
        // An engine being built takes every node there is and spends its own pre-steps.
        // Batched: the graph's size, not the list's, since a row drawn with no `Node` is in no
        // list. Objects keeps master's guard on the list.
        const empty =
            this.dataManager.renderLimits?.batched() === true ? this.dataManager.nodes.size === 0 : nodes.length === 0;
        if (!this.layoutEngine || empty || this.#building > 0) {
            return Promise.resolve();
        }

        // Only a forward add places newcomers; while a restore is on its way, the rows it brings
        // back are placed by the `arrangement` hook, where they were.
        if (this.restoring()) {
            this.reportRestoringStep("newcomers were placed");
            return Promise.resolve();
        }

        // Mark layout as running again (it may have been settled with no nodes)
        this.running = true;

        if (this.restartsForNewData()) {
            return this.restart();
        }

        // A SIMULATION LAYOUT IS TOLD BY THE FREEZE, NOT BY THIS LIST. It runs over the snapshot,
        // so what it needs is for the snapshot to exist: `getSnapshot()` is lazy and is the only
        // place the store freezes, and the freeze emits `snapshot-replaced` synchronously, so the
        // reload above has already happened by the time this returns and the new rows are seeded
        // before the next frame. When nothing changed, the cached snapshot comes back and nothing
        // happens.
        if (this.layoutEngine instanceof SimulationLayoutEngine) {
            wholeGraph(this.dataManager);

            this.eventManager.emit("layout-updated", {
                nodeCount: nodes.length,
            });

            return Promise.resolve();
        }

        // `updatePositions` is declared on the base class and the element's ten blind steps are
        // its default, so the manager no longer has to tell "did not implement it" from
        // "implemented it as a deliberate no-op" by looking for a property.
        // Reported, not thrown. This runs inside the derivation pass of the add, and a throw there
        // would abort the rest of that pass -- its repaint -- over a layout that cannot place the
        // graph as it stands: planar over the edges of K5. A frame that cannot step is reported the same way.
        // A layout built over an empty graph still owes its pre-steps, and the first frame spends
        // them over every node and edge there is by then. Blind steps here would run first, over
        // whatever part of the graph has arrived -- the nodes without their edges, when the edges
        // come in a later pass -- and start the pre-steps from a different arrangement: the same
        // data and seed then settled somewhere else than when the layout was built over it.
        // Batched: a row drawn with no `Node` reaches a static engine only through the freeze, which
        // marks it stale; with no freeze here the engine published its old answer and the add's
        // placement -- and a refusal of it, such as planar over K5 -- fell to a later
        // frame, after the awaited add had resolved. Objects told it by `addNode` and keeps master's path.
        if (this.dataManager.renderLimits?.batched() === true) {
            wholeGraph(this.dataManager);
        }

        try {
            if (!this.preStepsOwed) {
                this.layoutEngine.updatePositions(nodes);
            }

            // NOTHING IS PUBLISHED WHILE STEPS ARE OWED. A stepping engine's coordinates then are its
            // starting scatter, and publishing them made every row read as placed inside the load, before
            // the frame that pays the pre-steps moved them all: a reader that waited for `placedCount` to
            // reach `count` read a picture the layout then threw away (issue #11843). The payment
            // publishes the arrangement itself (`spendPreSteps`). A static layout's answer is final, so
            // it is published (or refused) here as before.
            const stepsOwed =
                this.preStepsOwed &&
                this.styles.config.behavior.layout.preSteps > 0 &&
                !(this.layoutEngine instanceof StaticLayoutEngine);
            if (!stepsOwed) {
                this.layoutEngine.publishPositions();
            }
        } catch (error) {
            this.reportLayoutFailure(this.layoutEngine.type, error, "stepped");
            return Promise.resolve();
        }

        // Emit event that layout was updated
        this.eventManager.emit("layout-updated", {
            nodeCount: nodes.length,
        });

        return Promise.resolve();
    }
}

/** Where a group with no stored position is drawn: its members' padded box, in scene units. */
export interface GroupBox {
    readonly center: { readonly x: number; readonly y: number; readonly z: number };
    readonly half: { readonly x: number; readonly y: number; readonly z: number };
}

/** What a wait names while a layout a device loss interrupted is still owed the rest of its run. */
const WHAT_RECOVERY_IS = "the layout is resuming after the device it ran on was lost";

/** What a wait names while a layout over what the filter shows is being built. */
const WHAT_RELAYOUT_IS = "the layout is being run again over what is shown";

/**
 * Whether a node index is a row of the graph.
 * @param index - `Node.index`, which is `INVALID_INDEX` for a node with no row.
 * @returns True for a row.
 */
function validRow(index: number): boolean {
    return Number.isInteger(index) && index >= 0 && index !== INVALID_INDEX;
}

/**
 * Whether an engine places a row it is never handed a `Node` for, one stored after it started
 * included: a static engine arranges every row of the snapshot, and a simulation steps every row
 * of it. d3 and ngraph take rows only when the layout is swapped.
 * @param engine - The engine, or none.
 * @returns True when it does, or there is no engine.
 */
function placesLateRows(engine: LayoutEngine | undefined): boolean {
    return engine === undefined || laysOutRows(engine) || engine instanceof SimulationLayoutEngine;
}

/**
 * Whether a static engine arranges the rows of the element's snapshot: every one the element
 * ships (a `SnapshotLayoutEngine`, a registered one included), and `defineLayout`'s. A third party's
 * `SimpleLayoutEngine` arranges the `Node`s it holds.
 * @param engine - The engine, or none.
 * @returns True for a static engine that lays out by row.
 */
function laysOutRows(engine: LayoutEngine | null | undefined): engine is StaticLayoutEngine {
    return engine instanceof SnapshotLayoutEngine || (engine instanceof StaticLayoutEngine && isDefinedLayout(engine));
}
