/**
 * @file The layout catalog: the arrangements the element offers, and the engines behind them.
 *
 * A public layout name says what the arrangement IS -- "force", "hierarchical", "circular" --
 * and never which library draws it. The element registers nineteen engines whose registered
 * names ARE their implementations ("ngraph", "d3", "forceatlas2"), and freezing those into the
 * public API makes swapping an implementation a rename every consumer can see. So the engine is
 * data on the descriptor instead: `LayoutDescriptor.engine` names the implementation the element
 * runs today, and replacing it is a catalog edit rather than a breaking change.
 *
 * More than one engine can draw one arrangement. `force` is drawn by ngraph today and could be
 * drawn by any of four others, so each entry lists every engine that can serve it, the default
 * first, with a sentence on each saying why it is the default or what choosing it buys. The
 * descriptor a consumer reads carries the default engine and that engine's options; the rest of
 * the list is there for a consumer that wants to choose.
 *
 * A name in the built-in layout list with no engine behind it would be recorded in
 * {@link UNSERVED_LAYOUT_IDS} (none is, today), and two engines describe an arrangement that list
 * has no name for, which the `spiral` and `planar` entries record -- rather than left for a
 * consumer to discover by asking for a layout that never answers, or by never learning a
 * capability exists.
 *
 * `sizeRating` is the largest graph the default engine is recommended for, read from its cost: a
 * placement that visits each node once rates "any", an iterative all-pairs force rates 2000.
 */

import { GRAPHVIZ_PACKAGE, type GraphvizEngine, graphvizLayoutId } from "../layout/graphviz/engines";
import type { CodedFact } from "../session/shared";
import { layoutFacts } from "./engineFacts";
import { registeredLayoutById } from "./layoutRegistry";
import { withDescriptionIds } from "./options";
import type {
    DEPRECATED_LAYOUT_IDS,
    KNOWN_LAYOUT_IDS,
    LayoutDescriptor,
    LayoutId,
    LayoutRequirements,
    OptionDescriptor,
} from "./types";

// ---------------------------------------------------------------------------------------------
// The shapes this module adds on top of LayoutDescriptor
// ---------------------------------------------------------------------------------------------

/**
 * One engine that can draw a semantic layout. Plain JSON, like every other descriptor: the
 * engine is named, never referenced.
 */
export interface LayoutImplementation {
    /** The registered engine name, exactly as `LayoutEngine.getRegisteredTypes` reports it. */
    engine: string;
    /** The engine's default name for a reader, such as "D3 Force". */
    plainName: string;
    /** The library or algorithm the engine runs, such as "d3-force-3d". */
    technicalName: string;
    /**
     * What this engine draws, in one English sentence.
     * @since 3.37.0
     * @deprecated Word the engine from {@link LayoutImplementation.descriptionId} in the application.
     */
    description: string;
    /**
     * A stable id for what this engine draws, which an application keys its own words on:
     * `layout.<layout id>:<engine>`, such as "layout.force:d3". Present on every built-in engine.
     * @since 3.55.0
     */
    descriptionId?: string;
    /**
     * How the engine places nodes: `"live"` moves them a step each frame until it settles,
     * `"batch"` computes every position at once.
     */
    kind: "live" | "batch";
    /** The most dimensions the engine lays out in: 2 for a flat drawing only, 3 for 2D or 3D. */
    maxDimensions: 2 | 3;
    /** True for the engine the element runs when this layout is asked for by name. */
    isDefault: boolean;
    /**
     * Why this engine is the default, or what choosing it over the default buys, as an English
     * sentence.
     * @deprecated English written by the element. Word {@link LayoutImplementation.fact}
     *   yourself; removed in the next major release.
     */
    reason: string;
    /**
     * Why this engine is the default, or what choosing it over the default buys, as a code for
     * the application to word. See {@link LayoutImplementationCode} for every code.
     * @since 3.20.0
     */
    fact: CodedFact<LayoutImplementationCode>;
    /** The options this engine takes, in the same shape as every other catalog option. */
    options: readonly OptionDescriptor[];
    /**
     * Whether this engine arranges a graph differently when its edges carry weights.
     *
     * Read off the engine class's own `static honorsWeights` rather than written here, so the
     * catalog cannot claim a weight channel an engine does not have.
     */
    honorsWeights: boolean;
    /**
     * The British spelling of {@link LayoutImplementation.honorsWeights}, always the same value.
     * @deprecated Read `honorsWeights`. Removed in the next major.
     */
    honoursWeights: boolean;
    /** Whether this engine accepts a scope, read off the engine class's own `static scoped`. */
    scoped: boolean;
    /**
     * What has to be true before this engine can run at all, in the same shape an algorithm
     * declares it.
     *
     * `accelerator: true` means the engine is computed on hardware and has no processor
     * implementation, so a picker grays the entry out when `capabilities.acceleration.state` says
     * nothing is attached. It belongs to the ENGINE rather than to the arrangement: `force` is
     * drawn by six engines, five of which need nothing.
     */
    requires?: LayoutRequirements;
}

/**
 * Why an engine is the default for its arrangement, or what choosing it buys, as the `code` of
 * its {@link LayoutImplementation.fact}. Every code's `params` is `engine`: the registered engine
 * name. The application words it; graphty-element writes no sentence for it.
 *
 * | Code | What it says |
 * | --- | --- |
 * | `implementation.only` | The only engine that draws this arrangement |
 * | `implementation.only-uncrossed-rows` | The only engine that draws this arrangement; it orders each row by breadth-first arrival and does not reduce edge crossings between rows |
 * | `implementation.default-processor` | The default, run on the processor: a live Barnes-Hut simulation that accepts nodes and edges added while it runs; above `acceleration.minNodes` the element draws the same arrangement on an accelerator when one is attached |
 * | `implementation.d3-tuning` | Offers d3's own tuning vocabulary (alpha, alpha decay, velocity decay), to match a d3 drawing elsewhere |
 * | `implementation.gephi-look` | The Gephi look, and the arrangement an accelerator reproduces first; runs until settled and reheats on a drag or a pin |
 * | `implementation.seed-reproducible` | The same seed gives the same settled shape |
 * | `implementation.accelerator-only` | The default arrangement's force model computed on hardware; asked for by name it needs an accelerator at any size |
 * | `implementation.distance-faithful` | Drawn distances match graph distances; solves over every pair of nodes, so it suits small graphs |
 * | `implementation.two-dimensional` | The only force engine that is two-dimensional by nature |
 * | `implementation.graphviz` | Graphviz's own engine, compiled to WebAssembly and run in a Worker; needs the optional package in `requires.package` |
 *
 * New codes may be added in a minor release: word an unknown one generically.
 * @since 3.20.0
 */
export type LayoutImplementationCode =
    | "implementation.only"
    | "implementation.only-uncrossed-rows"
    | "implementation.default-processor"
    | "implementation.d3-tuning"
    | "implementation.gephi-look"
    | "implementation.seed-reproducible"
    | "implementation.accelerator-only"
    | "implementation.distance-faithful"
    | "implementation.two-dimensional"
    | "implementation.graphviz";

/**
 * An implementation as it is authored here. Which one is the default is decided by position, and
 * its fact is built from its code.
 */
type LayoutImplementationSpec = Omit<LayoutImplementation, "isDefault" | "fact" | "descriptionId"> & {
    code: LayoutImplementationCode;
};

/**
 * Finish one authored implementation.
 * @param layoutId - The arrangement it draws.
 * @param spec - The implementation as authored.
 * @param isDefault - Whether it is the arrangement's default engine.
 * @returns The published implementation.
 */
function implementation(layoutId: string, spec: LayoutImplementationSpec, isDefault: boolean): LayoutImplementation {
    const { code, ...authored } = spec;

    return {
        ...authored,
        descriptionId: `layout.${layoutId}:${spec.engine}`,
        options: withDescriptionIds(`layout.${spec.engine}`, spec.options),
        isDefault,
        fact: { code, params: { engine: spec.engine } },
    };
}

/** One semantic layout, with every engine that can draw it. */
export interface LayoutCatalogEntry {
    /** The descriptor a consumer reads: the default engine, and the default engine's options. */
    descriptor: LayoutDescriptor;
    /** Every engine that can draw this layout, the default first. */
    implementations: readonly LayoutImplementation[];
}

/** A built-in layout name that no registered engine draws yet. */
export interface UnservedLayout {
    /** The built-in layout name. */
    id: (typeof KNOWN_LAYOUT_IDS)[number];
    /** Why no engine draws it, in English for a developer reading a log. */
    reason: string;
}

// ---------------------------------------------------------------------------------------------
// Option emission
// ---------------------------------------------------------------------------------------------

/**
 * A seed is an integer as far as a Zod schema is concerned. Which integers are seeds is a
 * decision for whoever authors the descriptor, which is this file.
 */
const SEED_OVERRIDE: Readonly<Record<string, Partial<OptionDescriptor>>> = {
    seed: { type: "seed" },
};

/** A force layout's `clusterBy` names a node attribute or a run's field whose values partition the nodes. */
const CLUSTER_OVERRIDE: Readonly<Record<string, Partial<OptionDescriptor>>> = {
    clusterBy: { type: "partition", on: "node" },
};

/** A seeded force layout's options. */
const FORCE_OVERRIDE: Readonly<Record<string, Partial<OptionDescriptor>>> = { ...SEED_OVERRIDE, ...CLUSTER_OVERRIDE };

/** A layout's `groupBy` names a node attribute or a run's field whose values partition the nodes. */
const GROUP_BY_OVERRIDE: Readonly<Record<string, Partial<OptionDescriptor>>> = {
    groupBy: { type: "partition", on: "node" },
};

/** The location map's location options name node attributes, as an algorithm's `weight` names an edge one. */
const LOCATION_OVERRIDE: Readonly<Record<string, Partial<OptionDescriptor>>> = {
    location: { type: "attribute", on: "node" },
    latitude: { type: "attribute", on: "node" },
    longitude: { type: "attribute", on: "node" },
};

/** Everything about a layout that is not its default engine, as an entry is authored. */
interface LayoutBase extends Omit<
    LayoutDescriptor,
    "engine" | "options" | "honorsWeights" | "honoursWeights" | "scoped" | "description" | "descriptionId"
> {
    /** What the layout does, in English: written to the published descriptor's deprecated field. */
    description: string;
}

/**
 * Assemble one catalog entry, taking the published descriptor's engine and options from the
 * default implementation so the two can never drift apart.
 * @param base - Everything about the layout that is not the implementation.
 * @param primary - The engine the element runs when this layout is asked for by name.
 * @param alternates - The other engines that can draw the same arrangement.
 * @returns The finished entry.
 */
function entry(
    base: LayoutBase,
    primary: LayoutImplementationSpec,
    alternates: readonly LayoutImplementationSpec[] = [],
): LayoutCatalogEntry {
    return {
        descriptor: {
            ...base,
            descriptionId: `layout.${base.id}`,
            engine: primary.engine,
            options: withDescriptionIds(`layout.${primary.engine}`, primary.options),
            honorsWeights: primary.honorsWeights,
            honoursWeights: primary.honorsWeights,
            scoped: primary.scoped,
            ...(primary.requires === undefined ? {} : { requires: primary.requires }),
        },
        implementations: [
            implementation(base.id, primary, true),
            ...alternates.map((alternate) => implementation(base.id, alternate, false)),
        ],
    };
}

// ---------------------------------------------------------------------------------------------
// The engines, as implementations
// ---------------------------------------------------------------------------------------------

const ngraph: LayoutImplementationSpec = {
    engine: "ngraph",
    plainName: "NGraph Force",
    technicalName: "ngraph.forcelayout",
    kind: "live",
    maxDimensions: 3,
    description: "A live Barnes-Hut force simulation: connected nodes pull together, every pair pushes apart.",
    reason:
        "The default, and the processor half of it: a Barnes-Hut simulation that runs live and " +
        "accepts nodes and edges added while it is running. One step costs 2.6 ms at a thousand " +
        "nodes and 1.8 seconds at a hundred thousand, so from two thousand nodes the element " +
        "draws this same arrangement on an accelerator instead, whenever one is attached.",
    code: "implementation.default-processor",
    ...layoutFacts("ngraph", FORCE_OVERRIDE),
};

const d3: LayoutImplementationSpec = {
    engine: "d3",
    plainName: "D3 Force",
    technicalName: "d3-force-3d",
    kind: "live",
    maxDimensions: 3,
    description: "d3's force simulation, tuned with alpha, alpha decay and velocity decay.",
    reason:
        "Choose it for d3's own tuning vocabulary -- alpha, alpha decay, velocity decay -- when " +
        "the arrangement has to match a d3 drawing elsewhere in the product.",
    code: "implementation.d3-tuning",
    ...layoutFacts("d3", CLUSTER_OVERRIDE),
};

const forceAtlas2: LayoutImplementationSpec = {
    engine: "forceatlas2",
    plainName: "ForceAtlas2",
    technicalName: "ForceAtlas2 (Gephi)",
    kind: "live",
    maxDimensions: 3,
    description: "Gephi's force model: hubs push apart strongly, so groups and their hubs stand out.",
    reason:
        "Choose it for the Gephi look, and for the arrangement an accelerator reproduces first. " +
        "It keeps running until the layout settles and reheats on a drag or a pin.",
    code: "implementation.gephi-look",
    ...layoutFacts("forceatlas2", FORCE_OVERRIDE),
};

const spring: LayoutImplementationSpec = {
    engine: "spring",
    plainName: "Spring",
    technicalName: "Fruchterman-Reingold",
    kind: "live",
    maxDimensions: 3,
    description: "Fruchterman-Reingold springs: connected nodes attract, all nodes repel, cooling to a still shape.",
    reason:
        "Choose it when the arrangement must be reproducible from a seed: the same seed gives " +
        "the same settled shape.",
    code: "implementation.seed-reproducible",
    ...layoutFacts("spring", FORCE_OVERRIDE),
};

const springElectrical: LayoutImplementationSpec = {
    engine: "spring-electrical",
    plainName: "Spring Electrical",
    technicalName: "ngraph.forcelayout (spring-electrical)",
    kind: "live",
    maxDimensions: 3,
    description: "ngraph's spring-electrical force model, computed on an accelerator.",
    reason:
        "ngraph's own force model computed on hardware, which is what the default arrangement " +
        "routes to on a graph big enough to need it. Ask for it by name to have it at any size: " +
        "it then needs an accelerator and says so when there is none.",
    code: "implementation.accelerator-only",
    ...layoutFacts("spring-electrical", FORCE_OVERRIDE),
    requires: { accelerator: true },
};

const kamadaKawai: LayoutImplementationSpec = {
    engine: "kamada-kawai",
    plainName: "Kamada-Kawai",
    technicalName: "Kamada-Kawai stress majorization",
    kind: "batch",
    maxDimensions: 3,
    description: "Moves nodes until their drawn distances match their graph distances.",
    reason:
        "Choose it for a small graph whose drawn distances should match its graph distances. It " +
        "solves over every pair of nodes, so it is slow well before the other force engines are.",
    code: "implementation.distance-faithful",
    ...layoutFacts("kamada-kawai", SEED_OVERRIDE),
};

const arf: LayoutImplementationSpec = {
    engine: "arf",
    plainName: "ARF",
    technicalName: "Attractive and Repulsive Forces",
    kind: "batch",
    maxDimensions: 2,
    description: "Attractive and repulsive forces in two dimensions, spreading nodes evenly over a disc.",
    reason:
        "The only registered force engine that is two-dimensional by nature, so a flat result " +
        "is what it computes rather than what it is flattened into afterwards. Every pair of " +
        "nodes is pulled together and pushed apart, and an edge pulls only slightly harder, so " +
        "it spreads nodes evenly over a disc and groups show faintly if at all. The deprecated " +
        "layout name `force-2d` is this engine.",
    code: "implementation.two-dimensional",
    ...layoutFacts("arf", SEED_OVERRIDE),
};

const circular: LayoutImplementationSpec = {
    engine: "circular",
    plainName: "Circular",
    technicalName: "Circular layout",
    kind: "batch",
    maxDimensions: 3,
    description: "Places every node on one circle, in the order the nodes were loaded.",
    reason: "The only engine that draws this arrangement.",
    code: "implementation.only",
    ...layoutFacts("circular"),
};

const shell: LayoutImplementationSpec = {
    engine: "shell",
    plainName: "Shell",
    technicalName: "Shell layout",
    kind: "batch",
    maxDimensions: 2,
    description: "Places each group of nodes on its own ring, around a shared center.",
    reason: "The only engine that draws this arrangement.",
    code: "implementation.only",
    ...layoutFacts("shell", GROUP_BY_OVERRIDE),
};

const radial: LayoutImplementationSpec = {
    engine: "radial",
    plainName: "Radial",
    technicalName: "Radial layout",
    kind: "batch",
    maxDimensions: 2,
    description: "Places a root at the center and every other node on a ring by its distance from it.",
    reason: "The only engine that draws this arrangement.",
    code: "implementation.only",
    ...layoutFacts("radial"),
};

const grid: LayoutImplementationSpec = {
    engine: "grid",
    plainName: "Grid",
    technicalName: "Grid layout",
    kind: "batch",
    maxDimensions: 2,
    description: "Places nodes in evenly spaced rows and columns, in the order the nodes were loaded.",
    reason: "The only engine that draws this arrangement.",
    code: "implementation.only",
    ...layoutFacts("grid"),
};

const spiral: LayoutImplementationSpec = {
    engine: "spiral",
    plainName: "Spiral",
    technicalName: "Archimedean spiral layout",
    kind: "batch",
    maxDimensions: 3,
    description: "Places nodes one after another along a spiral winding out from the center.",
    reason: "The only engine that draws this arrangement.",
    code: "implementation.only",
    ...layoutFacts("spiral"),
};

const spectral: LayoutImplementationSpec = {
    engine: "spectral",
    plainName: "Spectral",
    technicalName: "Laplacian eigenvector layout",
    kind: "batch",
    maxDimensions: 2,
    description: "Places nodes by the eigenvectors of the graph's Laplacian, so close-knit groups sit together.",
    reason: "The only engine that draws this arrangement.",
    code: "implementation.only",
    ...layoutFacts("spectral"),
};

const planar: LayoutImplementationSpec = {
    engine: "planar",
    plainName: "Planar",
    technicalName: "Planar embedding",
    kind: "batch",
    maxDimensions: 2,
    description: "Places nodes so that no two edges cross, for the graphs where that is possible.",
    reason: "The only engine that draws this arrangement.",
    code: "implementation.only",
    ...layoutFacts("planar", SEED_OVERRIDE),
};

const bfs: LayoutImplementationSpec = {
    engine: "bfs",
    plainName: "BFS Tree",
    technicalName: "Breadth-first tree layout",
    kind: "batch",
    maxDimensions: 2,
    description: "Places nodes in layers by their breadth-first distance from a root.",
    reason:
        "The only engine that draws this arrangement. It orders each layer by breadth-first " +
        "arrival and does not reduce edge crossings between layers.",
    code: "implementation.only-uncrossed-rows",
    ...layoutFacts("bfs"),
};

const bipartite: LayoutImplementationSpec = {
    engine: "bipartite",
    plainName: "Bipartite",
    technicalName: "Bipartite layout",
    kind: "batch",
    maxDimensions: 2,
    description: "Places the two groups of nodes in two facing columns.",
    reason: "The only engine that draws this arrangement.",
    code: "implementation.only",
    ...layoutFacts("bipartite", GROUP_BY_OVERRIDE),
};

const multipartite: LayoutImplementationSpec = {
    engine: "multipartite",
    plainName: "Multipartite",
    technicalName: "Multipartite layout",
    kind: "batch",
    maxDimensions: 2,
    description: "Places each group of nodes in its own column, in the order the groups are given.",
    reason: "The only engine that draws this arrangement.",
    code: "implementation.only",
    ...layoutFacts("multipartite", GROUP_BY_OVERRIDE),
};

const fixed: LayoutImplementationSpec = {
    engine: "fixed",
    plainName: "Fixed",
    technicalName: "Fixed layout",
    kind: "batch",
    maxDimensions: 3,
    description: "Leaves every node exactly where the loaded data placed it.",
    reason: "The only engine that draws this arrangement.",
    code: "implementation.only",
    ...layoutFacts("fixed"),
};

const random: LayoutImplementationSpec = {
    engine: "random",
    plainName: "Random",
    technicalName: "Random layout",
    kind: "batch",
    maxDimensions: 3,
    description: "Places every node at a random point.",
    reason: "The only engine that draws this arrangement.",
    code: "implementation.only",
    ...layoutFacts("random", SEED_OVERRIDE),
};

const locationMap: LayoutImplementationSpec = {
    engine: "location-map",
    plainName: "Map",
    technicalName: "Geographic layout",
    kind: "batch",
    maxDimensions: 3,
    description: "Places every node at the place its data names, on a flat map or a globe.",
    reason: "The only engine that draws this arrangement.",
    code: "implementation.only",
    ...layoutFacts("location-map", LOCATION_OVERRIDE),
};

/** The map projection's latitude and longitude options name node attributes. */
const COORDINATES_OVERRIDE: Readonly<Record<string, Partial<OptionDescriptor>>> = {
    latitude: { type: "attribute", on: "node" },
    longitude: { type: "attribute", on: "node" },
};

const geographic: LayoutImplementationSpec = {
    engine: "geographic",
    plainName: "Map Projection",
    technicalName: "Map projection layout",
    kind: "batch",
    maxDimensions: 2,
    description: "Places every node at its latitude and longitude, projected onto a flat map, with no map drawn.",
    reason: "The only engine that draws this arrangement.",
    code: "implementation.only",
    ...layoutFacts("geographic", COORDINATES_OVERRIDE),
};

/** What each Graphviz engine is, as the catalog describes it. */
const GRAPHVIZ_ENTRIES: Readonly<
    Record<
        GraphvizEngine,
        {
            readonly plainName: string;
            readonly technicalName: string;
            readonly description: string;
            readonly family: string;
            readonly sizeRating: LayoutDescriptor["sizeRating"];
        }
    >
> = {
    dot: {
        plainName: "Layered",
        technicalName: "Graphviz dot (layered)",
        description:
            "Puts nodes in ranks so edges point one way, and orders each rank to cross as few edges as it can.",
        family: "hierarchical",
        sizeRating: 500,
    },
    neato: {
        plainName: "Stress",
        technicalName: "Graphviz neato (stress majorization)",
        description: "Places nodes so their drawn distances match their graph distances.",
        family: "force",
        sizeRating: 2000,
    },
    fdp: {
        plainName: "Spring embedder",
        technicalName: "Graphviz fdp (force-directed)",
        description: "Pulls connected nodes together and pushes the rest apart, with spring forces.",
        family: "force",
        sizeRating: 500,
    },
    sfdp: {
        plainName: "Multilevel spring",
        technicalName: "Graphviz sfdp (multiscale force-directed)",
        description: "The force-directed drawing for large graphs, settled from coarse to fine.",
        family: "force",
        sizeRating: 10000,
    },
    circo: {
        plainName: "Circles",
        technicalName: "Graphviz circo (circular)",
        description: "Puts each tightly connected part of the graph on its own circle.",
        family: "geometric",
        sizeRating: 500,
    },
    twopi: {
        plainName: "Rings",
        technicalName: "Graphviz twopi (radial)",
        description: "Puts a root at the center and every other node on a ring by its distance from it.",
        family: "geometric",
        sizeRating: 10000,
    },
    osage: {
        plainName: "Clusters",
        technicalName: "Graphviz osage (clustered array)",
        description: "Packs the nodes into a tight array of rows and columns.",
        family: "special",
        sizeRating: 10000,
    },
    patchwork: {
        plainName: "Treemap",
        technicalName: "Graphviz patchwork (squarified treemap)",
        description: "Tiles the nodes as squares packed into one rectangle.",
        family: "special",
        sizeRating: 10000,
    },
};

/**
 * One Graphviz engine as a catalog entry: the arrangement and its only engine share the id.
 * @param engine - the engine
 * @returns the entry
 */
function graphvizEntry(engine: GraphvizEngine): LayoutCatalogEntry {
    const id = graphvizLayoutId(engine);
    const { plainName, technicalName, description, family, sizeRating } = GRAPHVIZ_ENTRIES[engine];
    return entry(
        {
            id,
            plainName,
            technicalName,
            description,
            family,
            kind: "batch",
            maxDimensions: 2,
            sizeRating,
            structuralInputs: [],
        },
        {
            engine: id,
            plainName,
            technicalName,
            kind: "batch",
            maxDimensions: 2,
            reason: "Graphviz's own engine, compiled to WebAssembly and run in a Worker.",
            code: "implementation.graphviz",
            ...layoutFacts(id, SEED_OVERRIDE),
            description,
            requires: { package: GRAPHVIZ_PACKAGE },
        },
    );
}

// ---------------------------------------------------------------------------------------------
// The catalog
// ---------------------------------------------------------------------------------------------

/** Every arrangement the element can place a graph with, and every engine that can draw it. */
export const LAYOUT_CATALOG: readonly LayoutCatalogEntry[] = [
    entry(
        {
            id: "force",
            plainName: "Spread Out",
            technicalName: "Force-directed layout",
            description:
                "Pulls connected nodes together and pushes unconnected ones apart until the " +
                "shape stops moving, in three dimensions or flat.",
            family: "force",
            kind: "live",
            maxDimensions: 3,
            sizeRating: "any",
            structuralInputs: [],
        },
        ngraph,
        [d3, forceAtlas2, spring, kamadaKawai, springElectrical, arf],
    ),
    entry(
        {
            id: "circular",
            plainName: "Ring",
            technicalName: "Circular layout",
            description: "Places every node on one circle, in the order the nodes were loaded.",
            family: "geometric",
            kind: "batch",
            maxDimensions: 3,
            sizeRating: "any",
            structuralInputs: [],
        },
        circular,
    ),
    entry(
        {
            id: "radial",
            plainName: "Rings from a Node",
            technicalName: "Radial layout",
            description:
                "Puts one node at the center and every other node on a ring by how many steps away " +
                "it is, so the rings read outward as distance from that node.",
            family: "geometric",
            kind: "batch",
            maxDimensions: 2,
            sizeRating: "any",
            structuralInputs: [],
        },
        radial,
    ),
    entry(
        {
            id: "grid",
            plainName: "Grid",
            technicalName: "Grid layout",
            description: "Places nodes in evenly spaced rows and columns, in the order the nodes were loaded.",
            family: "geometric",
            kind: "batch",
            maxDimensions: 2,
            sizeRating: "any",
            structuralInputs: [],
        },
        grid,
    ),
    entry(
        {
            id: "shell",
            plainName: "Concentric Rings",
            technicalName: "Shell layout",
            description: "Places each group of nodes on its own ring, around a shared center.",
            family: "geometric",
            kind: "batch",
            maxDimensions: 2,
            sizeRating: "any",
            structuralInputs: ["partition"],
        },
        shell,
    ),
    entry(
        {
            id: "spiral",
            plainName: "Spiral",
            technicalName: "Archimedean spiral layout",
            description: "Places nodes one after another along a spiral winding out from the center.",
            family: "geometric",
            kind: "batch",
            maxDimensions: 3,
            sizeRating: "any",
            structuralInputs: [],
        },
        spiral,
    ),
    entry(
        {
            id: "spectral",
            plainName: "Natural Grouping",
            technicalName: "Spectral layout",
            description:
                "Places nodes from the graph's own structure, so densely connected groups land " +
                "near each other without any grouping being named.",
            family: "geometric",
            kind: "batch",
            maxDimensions: 2,
            sizeRating: 2000,
            structuralInputs: [],
        },
        spectral,
    ),
    entry(
        {
            id: "planar",
            plainName: "No Crossings",
            technicalName: "Planar embedding",
            description: "Places nodes so that no two edges cross, for the graphs where that is possible.",
            family: "geometric",
            kind: "batch",
            maxDimensions: 2,
            sizeRating: 2000,
            structuralInputs: [],
        },
        planar,
    ),
    entry(
        {
            id: "random",
            plainName: "Scattered",
            technicalName: "Random layout",
            description: "Puts every node somewhere at random, which is where a live layout starts.",
            family: "geometric",
            kind: "batch",
            maxDimensions: 3,
            sizeRating: "any",
            structuralInputs: [],
        },
        random,
    ),
    entry(
        {
            id: "hierarchical",
            plainName: "Tree",
            technicalName: "Layered layout",
            description:
                "Puts nodes in layers by how many steps they are from a starting node, so the " +
                "graph reads as a tree growing away from it.",
            family: "hierarchical",
            kind: "batch",
            maxDimensions: 2,
            sizeRating: "any",
            structuralInputs: ["node"],
        },
        bfs,
    ),
    entry(
        {
            id: "bipartite",
            plainName: "Two Columns",
            technicalName: "Bipartite layout",
            description:
                "Puts one named set of nodes in one column and everything else in a second, for " +
                "a graph whose edges only ever run between the two.",
            family: "hierarchical",
            kind: "batch",
            maxDimensions: 2,
            sizeRating: "any",
            structuralInputs: ["partition"],
        },
        bipartite,
    ),
    entry(
        {
            id: "layers",
            plainName: "Columns by Group",
            technicalName: "Multipartite layout",
            description: "Puts each group of nodes in its own column, in the order the groups are given.",
            family: "hierarchical",
            kind: "batch",
            maxDimensions: 2,
            sizeRating: "any",
            structuralInputs: ["partition"],
        },
        multipartite,
    ),
    entry(
        {
            id: "fixed",
            plainName: "Keep Positions",
            technicalName: "Fixed layout",
            description: "Leaves every node exactly where the loaded data placed it.",
            family: "special",
            kind: "batch",
            maxDimensions: 3,
            sizeRating: "any",
            structuralInputs: [],
        },
        fixed,
    ),
    entry(
        {
            id: "location-map",
            plainName: "Map",
            technicalName: "Geographic layout",
            description: "Puts every node at the place its data names, on a flat map or a globe drawn under the graph.",
            family: "special",
            kind: "batch",
            maxDimensions: 3,
            sizeRating: "any",
            structuralInputs: [],
        },
        locationMap,
    ),
    entry(
        {
            id: "geographic",
            plainName: "Map Projection",
            technicalName: "Map projection layout",
            description:
                "Places every node at its latitude and longitude, projected onto a flat map (equirectangular, " +
                "Web Mercator or Equal Earth), north up, with no map drawn under it.",
            family: "special",
            kind: "batch",
            maxDimensions: 2,
            sizeRating: "any",
            structuralInputs: [],
        },
        geographic,
    ),
    ...(["dot", "neato", "fdp", "sfdp", "circo", "twopi", "osage", "patchwork"] as const).map(graphvizEntry),
];

/** The descriptors alone, which is what `catalog.layouts()` publishes. */
export const LAYOUT_DESCRIPTORS: readonly LayoutDescriptor[] = LAYOUT_CATALOG.map((e) => e.descriptor);

/**
 * The built-in layout names no registered engine draws yet. Listed rather than omitted, because
 * a name that is in the type and missing from the catalog is otherwise discovered by asking
 * for it and getting an error. Empty today: every built-in name has an engine.
 */
export const UNSERVED_LAYOUT_IDS: readonly UnservedLayout[] = [];

/**
 * What each deprecated layout name now asks for: a layout id and the engine that draws it. See
 * `DEPRECATED_LAYOUT_IDS`; removed with it at the next major release.
 */
const LAYOUT_ALIASES: Readonly<Record<(typeof DEPRECATED_LAYOUT_IDS)[number], { id: LayoutId; engine: string }>> = {
    "force-2d": { id: "force", engine: "arf" },
};

// ---------------------------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------------------------

/**
 * What a deprecated layout name now asks for.
 * @param id - A layout name.
 * @returns The layout id and engine it stands for, or undefined when it is not a deprecated name.
 */
export function layoutAlias(id: string): { id: LayoutId; engine: string } | undefined {
    return Object.hasOwn(LAYOUT_ALIASES, id) ? LAYOUT_ALIASES[id as keyof typeof LAYOUT_ALIASES] : undefined;
}

/**
 * How many dimensions a layout choice actually places nodes in, which is not the view's
 * dimension: a 2D view draws every layout flat, a 2D-only engine is flat in a 3D view, and so is
 * an engine with a `dim` option set to 2.
 * @param choice - The engine, its options and the view's dimension.
 * @param choice.engine - The registered engine name.
 * @param choice.options - The options it was chosen with.
 * @param choice.dimension - The view's dimension.
 * @returns "2d" or "3d".
 */
export function arrangedDimension(choice: {
    readonly engine: string;
    readonly options: Readonly<Record<string, unknown>>;
    readonly dimension: "2d" | "3d";
}): "2d" | "3d" {
    if (choice.dimension === "2d") {
        return "2d";
    }

    const implementation = LAYOUT_CATALOG.flatMap((e) => e.implementations).find((i) => i.engine === choice.engine);
    const maxDimensions =
        implementation?.maxDimensions ?? registeredLayoutById(choice.engine)?.descriptor.maxDimensions;
    if (maxDimensions === 2) {
        return "2d";
    }

    // An engine with a `dim` option defaults it to the view's dimension, which here is 3.
    const hasDim = implementation?.options.some((option) => option.name === "dim") === true;
    return hasDim && Number(choice.options.dim) === 2 ? "2d" : "3d";
}

/**
 * Find one layout's descriptor by its public name.
 *
 * The element's own arrangements first, then whatever a third party registered. A lookup that
 * missed registered layouts would leave the extension point half built: the entry would be
 * visible in a picker -- `catalog.layouts()` composes both halves -- and then be unrecognized the
 * moment a reader chose it.
 * @param id - The layout name.
 * @returns The descriptor, or undefined when nothing answers to that name.
 */
export function layoutDescriptor(id: LayoutId): LayoutDescriptor | undefined {
    return LAYOUT_DESCRIPTORS.find((descriptor) => descriptor.id === id) ?? registeredLayoutById(id)?.descriptor;
}

/**
 * Find one layout's whole entry, including the engines that are not the default.
 * @param id - The layout name.
 * @returns The entry, or undefined when nothing in the catalog answers to that name.
 */
export function layoutEntry(id: LayoutId): LayoutCatalogEntry | undefined {
    return LAYOUT_CATALOG.find((candidate) => candidate.descriptor.id === id);
}

/**
 * The options a layout takes on one of its engines: each engine has its own vocabulary.
 * @param descriptor - The layout.
 * @param engine - The engine, or its default when absent.
 * @returns The engine's options.
 */
export function engineOptionsOf(descriptor: LayoutDescriptor, engine?: string): readonly OptionDescriptor[] {
    const wanted = engine ?? descriptor.engine;
    return (
        layoutEntry(descriptor.id)?.implementations.find((each) => each.engine === wanted)?.options ??
        descriptor.options
    );
}

/**
 * Find the public layout name an engine serves, which is the question a consumer holding a
 * 1.x engine name needs answered to migrate.
 * @param engine - A registered engine name, such as "ngraph".
 * @returns The layout name, or undefined when no catalog entry lists that engine.
 */
export function layoutIdForEngine(engine: string): LayoutId | undefined {
    const found = LAYOUT_CATALOG.find((candidate) =>
        candidate.implementations.some((implementation) => implementation.engine === engine),
    );

    if (found !== undefined) {
        return found.descriptor.id;
    }

    // A plugin declares ONE key: its descriptor's id IS the name `setLayout` takes, so the
    // question this function answers for the element's own engines -- which public arrangement
    // does this implementation serve -- answers itself for a registered one.
    return registeredLayoutById(engine)?.descriptor.id;
}

// ---------------------------------------------------------------------------------------------
// The names a save file gives layout options (spec/README.md 5 rule 9)
// ---------------------------------------------------------------------------------------------

/**
 * The options a saved force layout keeps as its own, by name: the ones that mean the same on
 * every engine that draws `force`. Everything else an engine takes is that engine's, and a file
 * records it only as provenance.
 */
export const FORCE_SAVED_OPTIONS: readonly string[] = [
    "seed",
    "dim",
    "clusterBy",
    "clusterStrength",
    "nodeGap",
    "nodeGapFront",
];

/**
 * The option names a save file writes in a layout record's own `options` for one arrangement.
 * @param id - The arrangement.
 * @returns Its option names: the force set for `force`, the one engine's names for an arrangement
 *   drawn by a single engine, a registered layout's declared names, or none when nothing answers.
 */
export function savedLayoutOptions(id: string): readonly string[] {
    if (id === "force") {
        return FORCE_SAVED_OPTIONS;
    }

    const implementations = layoutEntry(id)?.implementations;
    if (implementations?.length === 1) {
        return implementations[0].options.map((option) => option.name);
    }

    return registeredLayoutById(id)?.descriptor.options.map((option) => option.name) ?? [];
}

/**
 * The option names an engine takes when it draws an arrangement.
 * @param id - The arrangement.
 * @param engine - The registered engine name.
 * @returns The names, or undefined when that engine does not draw that arrangement.
 */
export function engineOptionNames(id: string, engine: string): readonly string[] | undefined {
    const implementation = layoutEntry(id)?.implementations.find((each) => each.engine === engine);
    if (implementation !== undefined) {
        return implementation.options.map((option) => option.name);
    }

    const registered = registeredLayoutById(engine);
    return registered?.descriptor.id === id ? registered.descriptor.options.map((option) => option.name) : undefined;
}
