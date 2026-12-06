/**
 * The renderer's door onto the session's style stack.
 *
 * Two things are asserted here. WHAT the channels a pass resolved turn into, which is the parsed
 * style the mesh, the label and the effects are built from. And what an element is drawn from
 * BEFORE any pass has resolved anything for it -- the bootstrap paints, which fill the gap
 * between a Node being constructed and the store handing it the dense index a session's paint is
 * addressed by.
 *
 * The third thing, that two instances of one source mesh really are drawn in two colors, needs
 * pixels and lives in `test/browser/node-instance-color.test.ts`.
 */

import cloneDeep from "lodash/cloneDeep.js";
import defaultsDeep from "lodash/defaultsDeep.js";
import { assert, describe, it } from "vitest";

import type { LayerSpec, Path } from "../../src/catalog/types";
import { defaultEdgeStyle, defaultNodeStyle, EdgeStyle, NodeStyle, type NodeStyleConfig } from "../../src/config";
import {
    batchableOf,
    bootstrapEdgePaint,
    bootstrapNodePaint,
    fillDefaults,
    StylePainter,
} from "../../src/managers/StylePainter";
import {
    createStylesApi,
    type ElementLayerSpec,
    type RepaintContext,
    type SessionStylesApi,
} from "../../src/session/styles/index";
import type { SelectorSource } from "../../src/session/styles/predicate";
import { createLayerRepaint, type ElementPaint, type RepaintEngine } from "../../src/session/styles/repaint";

/** One element's columns, keyed by the path a selector or a binding names. */
type Row = Readonly<Record<Path, unknown>>;

/** Four nodes carrying one metric, so a continuous encoding has something to ramp over. */
const NODES: readonly Row[] = [
    { "data.kind": "host", "results.degree.value": 0 },
    { "data.kind": "host", "results.degree.value": 1 },
    { "data.kind": "switch", "results.degree.value": 2 },
    { "data.kind": "switch", "results.degree.value": 3 },
];

/** Two edges, enough to tell an edge's key from a node's. */
const EDGES: readonly Row[] = [{ "data.kind": "wire" }, { "data.kind": "wire" }];

/** The elements the degree run measured, which is every node here. */
const MEASURED: Readonly<Record<Path, readonly number[]>> = { "results.degree.value": [0, 1, 2, 3] };

/**
 * The element's default node color, as a string.
 *
 * `texture.color` accepts an advanced color object as well as a string, and only the string form
 * is a channel value -- so the default is read through a check rather than stringified blind.
 */
const NODE_DEFAULT_COLOR =
    typeof defaultNodeStyle.texture?.color === "string" ? defaultNodeStyle.texture.color : "#6366F1";

/**
 * The element's own layer, written the way `elementBaseLayers` derives it from the defaults.
 *
 * The three channels are exactly the ones `defaultNodeStyle` settles: a shape, a size and a
 * color. Taken from the default object rather than retyped, so a change to the element's default
 * appearance moves this test with it.
 */
const NODE_BASE: ElementLayerSpec = {
    name: "Node defaults",
    kind: "base",
    source: { by: "element", reason: "default" },
    target: "node",
    selector: { match: "everything" },
    set: {
        "node.shape": defaultNodeStyle.shape?.type ?? "icosphere",
        "node.size": defaultNodeStyle.shape?.size ?? 1,
        "node.color": NODE_DEFAULT_COLOR,
    },
};

/** A context that never cancels and reports to nobody. */
function quietContext(): RepaintContext {
    return { signal: new AbortController().signal, report: () => undefined };
}

/** What a test drives: the stack, the engine behind it, and the painter over both. */
interface Harness {
    /** The stack to edit. */
    readonly styles: SessionStylesApi;
    /** The engine the painter reads. */
    readonly engine: RepaintEngine;
    /** The painter under test. */
    readonly painter: StylePainter;
    /** Paint every element from the whole stack, as a first draw does. */
    paintAll(): Promise<void>;
}

/**
 * Build a stack, an engine and a painter over four nodes and two edges.
 * @param directed - Whether the graph behind the painter is directed, or each edge row's own direction.
 * @returns The harness.
 */
function harness(directed: boolean | ((row: number) => boolean) = true): Harness {
    const elements: SelectorSource = {
        nodeValue: (index, path) => NODES[index]?.[path],
        edgeValue: (index, path) => EDGES[index]?.[path],
    };
    const engine = createLayerRepaint({
        nodeCount: () => NODES.length,
        edgeCount: () => EDGES.length,
        elements,
        measured: (path, target) => (target === "node" ? MEASURED[path] : undefined),
    });
    const styles = createStylesApi({
        elements,
        base: [NODE_BASE],
        repaint: engine.repaint,
    });
    const painter = new StylePainter(typeof directed === "function" ? directed : () => directed);
    painter.bind(engine);

    return {
        styles,
        engine,
        painter,
        paintAll: async (): Promise<void> => {
            await engine.repaintAll(styles.compiled(), quietContext());
            painter.markPainted();
        },
    };
}

/**
 * Who paints an element.
 *
 * THERE IS ONE STACK NOW, so the question this answers is no longer "which of the two systems
 * owns this graph" but the much smaller "has a style pass been bound at all". The tests that
 * used to live here pinned the old rule -- that one 1.x template layer took the whole graph back
 * from every session layer on it -- and that rule is gone with the template. What replaces it is
 * unconditional and is pinned below: a bound session always paints, and the only thing that
 * paints when one is not bound is the element's own bootstrap.
 */
describe("StylePainter ownership", () => {
    it("paints nothing until a session is bound", () => {
        const painter = new StylePainter();

        assert.isFalse(painter.owns, "an unbound painter has nothing to say about any element");
        assert.isNull(painter.nodePaint(0));
        assert.isNull(painter.edgePaint(0));
    });

    it("paints as soon as a session is bound, whatever else the element is carrying", () => {
        assert.isTrue(harness().painter.owns);
    });

    it("stops painting when the session is unbound", () => {
        const { painter } = harness();
        painter.bind(null);

        assert.isFalse(painter.owns);
    });
});

/**
 * What an element is drawn from before the first style pass has reached it.
 *
 * A Node is constructed and only then does the store hand it the dense row index a session's
 * paint is addressed by, so for the length of that gap there is no index to ask the painter
 * about -- and a Node with no mesh cannot be positioned, picked or given an edge. These two are
 * what fill the gap.
 */
describe("StylePainter bootstrap paint", () => {
    it("keeps the node colour out of the material and beside it, exactly as a pass does", () => {
        const paint = bootstrapNodePaint();

        // The same split a resolved paint produces. A bootstrap built straight from the default
        // style would put the color in the source mesh's material, which is a material the
        // session's own neutral one can never match -- so the first pass would rebuild every
        // node's mesh instead of writing one buffer value per node.
        assert.strictEqual(paint.style.texture?.color, "#FFFFFF");
        assert.deepStrictEqual(paint.color, { r: 99, g: 102, b: 241, a: 1 }, "#6366F1, the element's own default");
    });

    it("builds the node from the element's own default shape and size", () => {
        const paint = bootstrapNodePaint();

        assert.strictEqual(paint.style.shape?.type, defaultNodeStyle.shape?.type);
        assert.strictEqual(paint.style.shape?.size, defaultNodeStyle.shape?.size);
    });

    it("keeps the edge colour IN its style, because an edge has no per-instance state", () => {
        const paint = bootstrapEdgePaint();

        // The element's own default edge color, as the schema normalizes it: `defaultEdgeStyle`
        // writes the CSS name `darkgrey` and parsing turns every color into hex -- and then as the
        // SESSION spells it, lowercase, because `Edge.paintFrom` decides whether the first pass has
        // to rebuild an edge by comparing the two styles, and `#A9A9A9` against `#a9a9a9` rebuilt
        // every edge of every load once at the size of the scene each (issue #388).
        assert.strictEqual(paint.style.line?.color, "#a9a9a9");
        assert.strictEqual(defaultEdgeStyle.line?.color, "darkgrey", "which is the same colour, unparsed");
    });

    it("is deep-equal to what a pass hands an edge no layer touched, so the first pass rebuilds nothing", async () => {
        const held = harness();
        await held.paintAll();

        // The key differs by design (the bootstrap's is reserved); the STYLE must not, because a
        // style that differs in any spelling is a placeholder mesh disposed and built again for
        // every edge of a load, and Babylon's dispose costs the size of the scene.
        const painted = held.painter.edgePaint(0);

        assert.isNotNull(painted);
        assert.deepStrictEqual(painted?.style, bootstrapEdgePaint().style);
    });

    it("reserves a mesh key the session's interner can never mint", async () => {
        // The interner's keys are `s0`, `s1` and so on in first-seen order, and they are
        // session-local: a bootstrap that borrowed `s0` would be handed back out of the mesh
        // cache under whatever style the session happened to intern first, which is a graph
        // silently drawn at the wrong size.
        const held = harness();
        await held.paintAll();

        const key = bootstrapNodePaint().meshKey;

        assert.strictEqual(key, bootstrapEdgePaint().meshKey, "one reserved key covers both halves");
        assert.notStrictEqual(held.painter.nodePaint(0)?.meshKey, key);
        assert.notMatch(key, /^s\d/, "and it is not spelled the way an interned key is");
    });

    it("hands back one shared object rather than a copy per element", () => {
        // An edge asks what it looks like on nearly every frame, so an allocation here would be
        // one per edge per frame. Nothing on the drawing path writes to a resolved style.
        assert.strictEqual(bootstrapNodePaint(), bootstrapNodePaint());
        assert.strictEqual(bootstrapEdgePaint(), bootstrapEdgePaint());
    });
});

describe("StylePainter channels", () => {
    it("turns the element's own base layer into the element's own default style", async () => {
        const held = harness();
        await held.paintAll();

        const paint = held.painter.nodePaint(0);

        assert.isNotNull(paint);
        assert.strictEqual(paint?.style.shape?.type, defaultNodeStyle.shape?.type);
        assert.strictEqual(paint?.style.shape?.size, defaultNodeStyle.shape?.size);
    });

    it("keeps the colour out of the material and beside it", async () => {
        const held = harness();
        await held.paintAll();

        const paint = held.painter.nodePaint(0);

        // Neutral, so that what shows is the instance's own color rather than the material's.
        assert.strictEqual(paint?.style.texture?.color, "#FFFFFF");
        assert.deepStrictEqual(paint?.color, { r: 99, g: 102, b: 241, a: 1 }, "#6366F1, parsed once");
    });

    it("gives two colours of one shape ONE source mesh", async () => {
        const held = harness();
        await held.paintAll();

        const flat = held.painter.meshCount("node");

        const spec: LayerSpec = {
            name: "degree ramp",
            target: "node",
            selector: { match: "has", path: "results.degree.value" },
            encode: { "node.color": { by: "results.degree.value", scale: "linear", palette: "viridis" } },
        };
        await held.styles.add(spec);
        await held.paintAll();

        const first = held.painter.nodePaint(0);
        const last = held.painter.nodePaint(3);

        assert.notDeepEqual(first?.color, last?.color, "the ramp painted two different colours");
        assert.strictEqual(first?.meshKey, last?.meshKey, "and both nodes are drawn from one mesh");
        assert.strictEqual(held.painter.meshCount("node"), flat, "a ramp mints no new source meshes");
    });

    it("fills a node with a gradient from its colour into node.gradientColor, drawn from its own mesh", async () => {
        const held = harness();
        await held.paintAll();
        const flat = held.painter.nodePaint(2);

        const spec: LayerSpec = {
            name: "gradient hosts",
            target: "node",
            selector: { match: "expression", where: 'data.kind == `"host"`' },
            set: { "node.color": "#E8EEF7", "node.gradientColor": "#B7C9E3", "node.gradientDirection": 45 },
        };
        await held.styles.add(spec);
        await held.paintAll();

        const filled = held.painter.nodePaint(0);
        assert.deepStrictEqual(filled?.style.texture?.color, {
            colorType: "gradient",
            direction: 45,
            colors: ["#E8EEF7", "#B7C9E3"],
        });
        // The ramp is the fill: no instance color is drawn over it.
        assert.isNull(filled?.color);
        assert.notStrictEqual(filled?.meshKey, held.painter.nodePaint(2)?.meshKey, "a gradient is its own mesh");
        assert.deepStrictEqual(held.painter.nodePaint(2), flat, "a node the layer does not select is untouched");

        // The ramp starts at the node's own color, so two starts are two meshes.
        await held.styles.add({
            name: "another start",
            target: "node",
            selector: { match: "expression", where: 'data.kind == `"host"`' },
            encode: { "node.color": { by: "results.degree.value", scale: "linear", palette: "viridis" } },
        });
        await held.paintAll();
        assert.notStrictEqual(held.painter.nodePaint(0)?.meshKey, held.painter.nodePaint(1)?.meshKey);
    });

    it("fills a node with a radial gradient through every listed colour at its stops", async () => {
        const held = harness();
        await held.styles.add({
            name: "radial three",
            target: "node",
            selector: { match: "everything" },
            set: {
                "node.gradientKind": "radial",
                "node.gradientColors": "cyan rgb(255, 0, 255) #ffff00",
                "node.gradientStops": "0 0.2 1",
            },
        });
        await held.paintAll();
        assert.deepStrictEqual(held.painter.nodePaint(0)?.style.texture?.color, {
            colorType: "radial-gradient",
            colors: ["#00FFFF", "#FF00FF", "#FFFF00"],
            stops: [0, 0.2, 1],
        });

        // a radial gradient's middle and reach (issue #4515)
        await held.styles.add({
            name: "radial circle",
            target: "node",
            selector: { match: "everything" },
            set: { "node.gradientCenterX": 0.25, "node.gradientCenterY": 0.75, "node.gradientRadius": 1.5 },
        });
        await held.paintAll();
        assert.deepStrictEqual(held.painter.nodePaint(0)?.style.texture?.color, {
            colorType: "radial-gradient",
            colors: ["#00FFFF", "#FF00FF", "#FFFF00"],
            stops: [0, 0.2, 1],
            centerX: 0.25,
            centerY: 0.75,
            radius: 1.5,
        });

        // stops that are not one per color are left out, so the colors are evenly spaced
        await held.styles.add({
            name: "linear two stops",
            target: "node",
            selector: { match: "everything" },
            set: { "node.gradientKind": "linear", "node.gradientStops": "0 1" },
        });
        await held.paintAll();
        assert.deepStrictEqual(held.painter.nodePaint(0)?.style.texture?.color, {
            colorType: "gradient",
            direction: 0,
            colors: ["#00FFFF", "#FF00FF", "#FFFF00"],
        });
    });

    it("fills a node flat with its colour when only a gradient direction is painted", async () => {
        const held = harness();
        const spec: LayerSpec = {
            name: "direction only",
            target: "node",
            selector: { match: "everything" },
            set: { "node.gradientDirection": 90 },
        };
        await held.styles.add(spec);
        await held.paintAll();

        assert.deepStrictEqual(held.painter.nodePaint(0)?.style.texture?.color, {
            colorType: "gradient",
            direction: 90,
            colors: ["#6366F1"],
        });
    });

    it("puts a size change in the mesh key, because a size is geometry", async () => {
        const held = harness();
        const before = (await held.paintAll(), held.painter.nodePaint(0));

        const spec: LayerSpec = {
            name: "bigger",
            target: "node",
            selector: { match: "everything" },
            set: { "node.size": 9 },
        };
        await held.styles.add(spec);
        held.painter.markPainted();

        const after = held.painter.nodePaint(0);

        assert.strictEqual(after?.style.shape?.size, 9);
        assert.notStrictEqual(after?.meshKey, before?.meshKey);
    });

    it("switches a label on when a layer paints its words", async () => {
        const held = harness();
        const spec: LayerSpec = {
            name: "labels",
            target: "node",
            selector: { match: "everything" },
            set: { "node.label": "hello" },
        };
        await held.styles.add(spec);
        await held.paintAll();

        const paint = held.painter.nodePaint(0);

        assert.strictEqual(paint?.style.label?.text, "hello");
        assert.isTrue(paint?.style.label?.enabled, "a label nobody switched on is never drawn");
    });

    it("switches an arrow caption on beside its words, not on the arrow the words hang from", async () => {
        // THE DEFECT THIS CLOSES, and it was silent. A layer that writes a text channel also
        // writes the `enabled` flag of the block the words land in, because text nobody switched
        // on is resolved, carried and never drawn. That flag used to be derived from the FIRST
        // segment of the channel's style path, which was right for every text channel published
        // before the arrow captions -- `label.text` and `tooltip.text` are two segments, so the
        // first segment and the words' own block are the same thing. A caption's words are three
        // segments deep, so the first segment named `arrowHead.enabled`, which is not a field of
        // an arrow style at all: the paint is merged into the defaults rather than re-parsed, so
        // nothing would have rejected it and the caption would simply never have been drawn.
        const held = harness();
        const spec: LayerSpec = {
            name: "captions",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.arrowHeadText": "callee" },
        };
        await held.styles.add(spec);
        await held.paintAll();

        const paint = held.painter.edgePaint(0);

        assert.strictEqual(paint?.style.arrowHead?.text?.text, "callee");
        assert.isTrue(paint?.style.arrowHead?.text?.enabled, "a caption nobody switched on is never drawn");
        assert.notProperty(
            paint?.style.arrowHead ?? {},
            "enabled",
            "and the flag goes beside the words rather than onto the arrow style, which has no such field",
        );
    });

    it("keeps an edge's colour in its style, because an edge has no per-instance state", async () => {
        const held = harness();
        const spec: LayerSpec = {
            name: "edge colour",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.color": "#FF0000" },
        };
        await held.styles.add(spec);
        await held.paintAll();

        const paint = held.painter.edgePaint(0);

        // Lower case, because a channel's color carries the hex the encoding produced rather
        // than the string an author typed.
        assert.strictEqual(paint?.style.line?.color, "#ff0000");
        assert.include(paint?.meshKey ?? "", "#ff0000", "the colour has to key the mesh, so it is in the key");
    });
});

describe("StylePainter shared edge paints", () => {
    it("hands every edge of one look the same paint, built once (#6026)", async () => {
        // A time window's Ghost row moves thousands of edges a frame between two looks; building
        // each one's paint afresh was a third of the frame.
        const held = harness();
        await held.paintAll();

        const first = held.painter.edgePaint(0);
        assert.isNotNull(first);
        assert.isTrue(held.painter.edgePaint(1) === first, "the other edge of the same look shares it");
        assert.isTrue(held.painter.edgePaint(0) === first, "and asking again builds nothing");
    });

    it("builds a new paint once the look changes", async () => {
        const held = harness();
        await held.paintAll();
        const before = held.painter.edgePaint(0);

        await held.styles.add({
            name: "edge colour",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.color": "#FF0000" },
        });
        await held.paintAll();

        const after = held.painter.edgePaint(0);
        assert.isFalse(after === before);
        assert.strictEqual(after?.style.line?.color, "#ff0000");
        assert.isTrue(held.painter.edgePaint(1) === after);
    });

    it("shares the paint of edges whose words are the same (#10323)", async () => {
        // A tooltip layer over every edge made each edge build, and each built Edge deep-compare, a style of its own.
        const held = harness();
        await held.styles.add({
            name: "labels",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.label": "wire", "edge.tooltip": "a wire" },
        });
        await held.paintAll();

        const first = held.painter.edgePaint(0);
        assert.strictEqual(first?.style.label?.text, "wire");
        assert.strictEqual(first?.style.tooltip?.text, "a wire");
        assert.isTrue(held.painter.edgePaint(1) === first, "the same words paint the same");
    });
});

describe("StylePainter row paints, one look per mesh key", () => {
    const RAMP: LayerSpec = {
        name: "degree ramp",
        target: "node",
        selector: { match: "has", path: "results.degree.value" },
        encode: { "node.color": { by: "results.degree.value", scale: "linear", palette: "viridis" } },
    };

    it("paints a row with no Node exactly as its Node would be painted", async () => {
        const held = harness();
        await held.styles.add(RAMP);
        await held.paintAll();

        for (let index = 0; index < NODES.length; index++) {
            assert.deepStrictEqual(held.painter.rowPaint(index), held.painter.nodePaint(index));
        }
    });

    it("builds one style per mesh key, not one per row, whatever color each row has", async () => {
        const held = harness();
        await held.styles.add(RAMP);
        await held.paintAll();

        const paints = NODES.map((_, index) => held.painter.rowPaint(index));
        const styles = new Set(paints.map((paint) => paint?.style));
        assert.strictEqual(styles.size, 1, "four rows of one shape share one style");
        assert.strictEqual(new Set(paints.map((paint) => paint?.color?.r)).size, NODES.length, "each keeps its color");
    });

    it("hands rows of one look and one color the same paint object, not one per row (G11)", async () => {
        const held = harness();
        await held.paintAll();

        const paints = NODES.map((_, index) => held.painter.rowPaint(index));
        assert.isNotNull(paints[0]?.color, "the default style paints a color");
        assert.strictEqual(new Set(paints).size, 1, "a paint and its color object per row was 52 MB at 1M rows");
    });

    it("builds a style per size when the size is data-driven", async () => {
        const held = harness();
        await held.styles.add({
            name: "size by degree",
            target: "node",
            selector: { match: "has", path: "results.degree.value" },
            encode: { "node.size": { by: "results.degree.value", scale: "linear", range: [1, 4] } },
        });
        await held.paintAll();

        const styles = new Set(NODES.map((_, index) => held.painter.rowPaint(index)?.style));
        assert.strictEqual(styles.size, NODES.length);
    });

    it("shares the style of rows whose words are the same, and never of rows with words of their own", async () => {
        const held = harness();
        await held.styles.add({
            name: "labels",
            target: "node",
            selector: { match: "everything" },
            encode: { "node.label": { by: "data.kind" } },
        });
        await held.paintAll();

        const first = held.painter.rowPaint(0);
        assert.strictEqual(first?.style.label?.text, "host");
        assert.isTrue(held.painter.rowPaint(1)?.style === first?.style, "another host row shares it (#10323)");
        const other = held.painter.rowPaint(2);
        assert.strictEqual(other?.style.label?.text, "switch");
        assert.isFalse(other?.style === first?.style, "a row with other words has a style of its own");
    });

    it("hands rows of one halo one style, and rows of two halos two (#10048)", async () => {
        const held = harness();
        await held.styles.add({
            name: "halo",
            target: "node",
            selector: { match: "everything" },
            set: { "node.halo": true, "node.haloColor": "#ffcc00" },
        });
        await held.paintAll();

        const styles = new Set(NODES.map((_, index) => held.painter.rowPaint(index)?.style));
        assert.strictEqual(styles.size, 1, "a halo restyle built one style per row");
        for (let index = 0; index < NODES.length; index++) {
            assert.deepStrictEqual(held.painter.rowPaint(index), held.painter.nodePaint(index));
        }

        await held.styles.add({
            name: "switch halo",
            target: "node",
            selector: { match: "expression", where: 'data.kind == `"switch"`' },
            set: { "node.haloColor": "#0000ff" },
        });
        await held.paintAll();
        const [host, otherHost, switchRow, otherSwitch] = NODES.map((_, index) => held.painter.rowPaint(index)?.style);
        assert.isFalse(host === switchRow, "a row with another halo color shares no style");
        assert.strictEqual(host, otherHost);
        assert.strictEqual(switchRow, otherSwitch);
    });

    it("hands rows that differ only in their tooltip one style, and answers each tooltip on demand (#11206)", async () => {
        const held = harness();
        await held.styles.add({
            name: "tooltips",
            target: "node",
            selector: { match: "everything" },
            encode: { "node.tooltip": { by: "data.kind", scale: "passthrough" } },
            set: { "node.tooltipStyle": { color: "#00ff00" } },
        });
        await held.paintAll();

        // A tooltip is drawn only on hover, so it is no part of the row's look: a tooltip on every
        // row built a style per row and compared each one deep in its Node (3.1 s at 50,000 rows).
        const styles = new Set(NODES.map((_, index) => held.painter.rowPaint(index)?.style));
        assert.strictEqual(styles.size, 1, "a tooltip restyle built one style per row");
        assert.isUndefined(held.painter.rowPaint(0)?.style.tooltip?.text, "a row's paint carries no tooltip");

        const host = held.painter.nodeTooltip(0);
        const switchRow = held.painter.nodeTooltip(2);
        assert.strictEqual(host?.text, "host");
        assert.strictEqual(switchRow?.text, "switch");
        assert.strictEqual(host?.textColor, "#00ff00");
        assert.isDefined(host?.fontSize, "the tooltip is filled from the element's defaults");
        assert.isUndefined(harness().painter.nodeTooltip(0), "no layer wrote a tooltip");
    });

    it("gives nodes of one look one style through nodePaint too, so a Node compares it by reference (#7966)", async () => {
        const held = harness();
        await held.paintAll();

        assert.strictEqual(held.painter.nodePaint(0)?.style, held.painter.nodePaint(1)?.style);
        assert.strictEqual(held.painter.nodePaint(0)?.style, held.painter.rowPaint(0)?.style);
    });
});

describe("StylePainter arrowheads", () => {
    it("draws the default head only on the directed edges of a graph that mixes both (#309)", async () => {
        const mixed = harness((row) => row === 0);
        await mixed.paintAll();

        assert.strictEqual(mixed.painter.edgePaint(0)?.style.arrowHead?.type, "normal");
        assert.isUndefined(mixed.painter.edgePaint(1)?.style.arrowHead, "the undirected edge draws no head");
    });

    it("draws a head on a directed graph's edges and none on an undirected graph's", async () => {
        const directed = harness(true);
        const undirected = harness(false);
        await directed.paintAll();
        await undirected.paintAll();

        assert.strictEqual(directed.painter.edgePaint(0)?.style.arrowHead?.type, "normal");
        assert.isUndefined(undirected.painter.edgePaint(0)?.style.arrowHead, "a marriage has no direction");
        assert.notStrictEqual(
            directed.painter.edgePaint(0)?.meshKey,
            undirected.painter.edgePaint(0)?.meshKey,
            "the head is geometry, so it keys the mesh",
        );
    });

    it("lets a reader's own head type win in either direction", async () => {
        const undirected = harness(false);
        const directed = harness(true);
        await undirected.styles.add({
            name: "arrows",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.arrowHead": "diamond" },
        });
        await directed.styles.add({
            name: "no arrows",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.arrowHead": "none" },
        });
        await undirected.paintAll();
        await directed.paintAll();

        assert.strictEqual(undirected.painter.edgePaint(0)?.style.arrowHead?.type, "diamond");
        assert.strictEqual(directed.painter.edgePaint(0)?.style.arrowHead?.type, "none");
    });

    it("bootstraps an undirected edge deep-equal to its first pass, so the pass rebuilds nothing", async () => {
        const held = harness(false);
        await held.paintAll();

        assert.deepStrictEqual(held.painter.edgePaint(0)?.style, bootstrapEdgePaint(false).style);
    });
});

describe("StylePainter dirty set", () => {
    it("queues what a pass painted and empties when it is taken", async () => {
        const held = harness();
        await held.paintAll();

        assert.isTrue(held.painter.hasPending);
        assert.deepStrictEqual([...held.painter.takeNodes()].sort(), [0, 1, 2, 3]);
        assert.deepStrictEqual([...held.painter.takeEdges()].sort(), [0, 1]);
        assert.isFalse(held.painter.hasPending);
    });

    // A frame applies a big repaint in batches, so a take may be bounded and leaves the rest queued.
    it("hands out a bounded batch and keeps the rest queued", async () => {
        const held = harness();
        await held.paintAll();

        const first = held.painter.takeNodes(3);
        assert.strictEqual(first.length, 3, "one batch of three");
        assert.isTrue(held.painter.hasPendingNodes, "the fourth node is still queued");
        const rest = held.painter.takeNodes(3);
        assert.deepStrictEqual([...first, ...rest].sort(), [0, 1, 2, 3], "every node once, across the batches");
        assert.isFalse(held.painter.hasPendingNodes);
        assert.isTrue(held.painter.hasPendingEdges, "the edges were not touched");
        assert.isFalse(held.painter.isNodePending(0), "a node taken is no longer pending");
        assert.isTrue(held.painter.hasPending, "while the edges still are");
    });

    it("takes rows queued between two batches, oldest first and each once", async () => {
        const held = harness();
        await held.paintAll();
        held.painter.takeNodes();
        for (const row of [0, 1, 2]) {
            held.painter.queue("node", row);
        }

        assert.deepStrictEqual(held.painter.takeNodes(2), [0, 1]);
        held.painter.queue("node", 0);
        held.painter.queue("node", 3);
        assert.deepStrictEqual(held.painter.takeNodes(2), [2, 0], "a row taken and queued again goes to the back");
        assert.deepStrictEqual(held.painter.takeNodes(2), [3]);
        held.painter.queue("node", 1);
        assert.deepStrictEqual(held.painter.takeNodes(2), [1], "a queue that ran dry takes again");
        assert.isFalse(held.painter.hasPendingNodes);
    });

    it("queues ONLY the elements one edit touched", async () => {
        const held = harness();
        await held.paintAll();
        held.painter.takeNodes();
        held.painter.takeEdges();

        const spec: LayerSpec = {
            name: "switches only",
            target: "node",
            selector: { match: "expression", where: 'data.kind == `"switch"`' },
            set: { "node.size": 4 },
        };
        await held.styles.add(spec);
        held.painter.markPainted();

        assert.deepStrictEqual([...held.painter.takeNodes()].sort(), [2, 3]);
        assert.deepStrictEqual([...held.painter.takeEdges()], [], "a node layer repaints no edges");
    });

    it("puts every element back when the render objects have changed under it", () => {
        const { painter } = harness();
        painter.invalidate(4, 2);

        assert.deepStrictEqual([...painter.takeNodes()].sort(), [0, 1, 2, 3]);
        assert.deepStrictEqual([...painter.takeEdges()].sort(), [0, 1]);
    });
});

/**
 * A painter over a pass that announces whatever it is told to.
 * @returns The painter and the announcement.
 */
function announcing(): {
    painter: StylePainter;
    announce(rows: { node?: number[]; edge?: number[] }, rowsOnly: boolean): void;
} {
    let last: { rows: { node?: number[]; edge?: number[] }; rowsOnly: boolean } = { rows: {}, rowsOnly: false };
    const painter = new StylePainter();
    const paint: Partial<ElementPaint> = {
        onPainted: () => () => undefined,
        lastPainted: (target) => last.rows[target] ?? [],
        lastPaintRowsOnly: () => last.rowsOnly,
    };
    painter.bind(paint as ElementPaint);

    return {
        painter,
        announce(rows, rowsOnly) {
            last = { rows, rowsOnly };
            painter.markPainted();
        },
    };
}

describe("StylePainter rows-only passes", () => {
    it("says so once, for what a rows-only pass painted", () => {
        const { painter, announce } = announcing();
        announce({ node: [0], edge: [1] }, true);

        assert.isTrue(painter.takeNodesRowsOnly());
        assert.isTrue(painter.takeEdgesRowsOnly());
        assert.isFalse(painter.takeNodesRowsOnly(), "asked again");
        assert.isFalse(painter.takeEdgesRowsOnly(), "asked again");
    });

    it("says no for a pass that is not rows-only, and with nothing painted", () => {
        const { painter, announce } = announcing();
        assert.isFalse(painter.takeNodesRowsOnly());
        assert.isFalse(painter.takeEdgesRowsOnly());

        announce({ node: [0], edge: [1] }, false);
        assert.isFalse(painter.takeNodesRowsOnly());
        assert.isFalse(painter.takeEdgesRowsOnly());
    });

    it("says no when a plain pass is pending beside a rows-only one, in either order", () => {
        const after = announcing();
        after.announce({ node: [0], edge: [1] }, true);
        after.announce({ node: [2], edge: [3] }, false);
        assert.isFalse(after.painter.takeNodesRowsOnly());
        assert.isFalse(after.painter.takeEdgesRowsOnly());

        const before = announcing();
        before.announce({ node: [2], edge: [3] }, false);
        before.announce({ node: [0], edge: [1] }, true);
        assert.isFalse(before.painter.takeNodesRowsOnly());
        assert.isFalse(before.painter.takeEdgesRowsOnly());
    });

    it("leaves one kind alone when a plain pass paints only the other", () => {
        const { painter, announce } = announcing();
        announce({ node: [0], edge: [1] }, true);
        announce({ edge: [3] }, false);
        assert.isTrue(painter.takeNodesRowsOnly());
        assert.isFalse(painter.takeEdgesRowsOnly());
    });

    it("says no for a row queued after a rows-only pass, of that kind only", () => {
        const { painter, announce } = announcing();
        announce({ node: [0], edge: [1] }, true);
        painter.queue("edge", 5);
        assert.isTrue(painter.takeNodesRowsOnly());
        assert.isFalse(painter.takeEdgesRowsOnly());

        announce({ node: [0], edge: [1] }, true);
        painter.queue("node", 5);
        assert.isFalse(painter.takeNodesRowsOnly());
    });

    it("says no once every element is put back", () => {
        const { painter, announce } = announcing();
        announce({ node: [0], edge: [1] }, true);
        painter.invalidate(4, 2);
        assert.isFalse(painter.takeNodesRowsOnly());
        assert.isFalse(painter.takeEdgesRowsOnly());
    });

    it("forgets a rows-only pass when it is bound again", () => {
        const { painter, announce } = announcing();
        announce({ node: [0], edge: [1] }, true);
        painter.bind(null);
        assert.isFalse(painter.takeNodesRowsOnly());
        assert.isFalse(painter.takeEdgesRowsOnly());
    });
});

/** Every object reachable from a value, so two results can be checked for a shared one. */
function objectsIn(value: unknown, into = new Set<object>()): Set<object> {
    if (value !== null && typeof value === "object" && !into.has(value)) {
        into.add(value);
        for (const child of Object.values(value)) {
            objectsIn(child, into);
        }
    }

    return into;
}

describe("fillDefaults", () => {
    const bases = { node: NodeStyle.parse(defaultNodeStyle), edge: EdgeStyle.parse(defaultEdgeStyle) };
    const bags: readonly (() => Record<string, unknown>)[] = [
        () => ({}),
        () => ({ texture: { color: "#ff0000" }, shape: { type: "box", size: 3 } }),
        () => ({ line: { color: "#00ff00cc", width: 2 }, arrowHead: { type: "dot" } }),
        () => ({ label: { enabled: true, text: "a", backgroundGradientColors: ["#000"] } }),
        () => ({ texture: null, shape: undefined, extra: [1, { a: 2 }] }),
        () => ({ line: "not an object", arrowTail: [1, 2] }),
    ];

    for (const [kind, base] of Object.entries(bases)) {
        it(`fills a ${kind} style exactly as lodash defaultsDeep over a clone of the base did`, () => {
            for (const bag of bags) {
                assert.deepEqual(fillDefaults(bag(), base), defaultsDeep(bag(), cloneDeep(base)));
            }
        });

        it(`shares no object between the ${kind} base and a filled style, or between two filled styles`, () => {
            const baseObjects = objectsIn(base);
            const first = objectsIn(fillDefaults({}, base));
            const second = objectsIn(fillDefaults({}, base));

            for (const object of first) {
                assert.isFalse(baseObjects.has(object));
                assert.isFalse(second.has(object));
            }
        });
    }

    it("never writes through a key that reaches a prototype", () => {
        const base = JSON.parse('{"__proto__": {"polluted": true}, "kept": 1}') as Record<string, unknown>;
        const filled = fillDefaults<Record<string, unknown>>({}, base);

        assert.strictEqual(filled.kept, 1);
        assert.isUndefined(({} as Record<string, unknown>).polluted);
    });
});

describe("batchableOf", () => {
    const plain = { flatOutline: false, sizeSpace: "scene" } as const;
    const style = (over: object): NodeStyleConfig =>
        defaultsDeep({}, over, NodeStyle.parse(defaultNodeStyle)) as NodeStyleConfig;

    it.each<[string, object, boolean]>([
        ["the default style", {}, true],
        ["a shape, a size and a detail", { shape: { type: "box", size: 2, detail: 8 } }, true],
        ["the geometry and material effects", { effect: { wireframe: true, flatShaded: true, unlit: true } }, true],
        ["a plain color", { texture: { color: "#ff0000" } }, true],
        ["a solid opaque color", { texture: { color: { colorType: "solid", value: "#ff0000", opacity: 1 } } }, true],
        ["an option left undefined", { texture: { image: undefined } }, true],
        ["a label switched off", { label: { enabled: false } }, true],
        [
            "a solid color with transparency",
            { texture: { color: { colorType: "solid", value: "#f00", opacity: 0.5 } } },
            true,
        ],
        [
            "a gradient, in its source's material",
            { texture: { color: { colorType: "gradient", colors: ["#f00", "#00f"] } } },
            true,
        ],
        ["a radial gradient", { texture: { color: { colorType: "radial-gradient", colors: ["#f00", "#00f"] } } }, true],
        ["a picture, in its source's material", { texture: { image: "a.png" } }, true],
        ["an icon", { texture: { icon: "star" } }, false],
        ["a glow", { effect: { glow: { color: "#ff0000", strength: 1 } } }, false],
        ["a z order, baked into the source's vertices", { shape: { zIndex: -3, drawOrder: 20 } }, true],
        [
            "extents, a rotation and corners, built into the source's geometry",
            { shape: { width: 2, height: 1, rotation: 30, points: "0,1 1,-1 -1,-1" } },
            true,
        ],
        ["a shape option no batch draws", { shape: { onTop: true } }, false],
        ["a polygon drawn against its box", { shape: { type: "polygon", points: "-1,0 -1+1,0 -1+1,0+1" } }, false],
        ["a label, which hangs from the row's anchor", { label: { enabled: true } }, true],
        ["a tooltip", { tooltip: { enabled: true } }, true],
        [
            "a flat shape's border, by a border batch (issue #10928)",
            { shape: { type: "round-rectangle" }, border: { color: "#000", width: 0.13, position: "center" } },
            true,
        ],
        ["a round rectangle's corners, in its source", { shape: { type: "round-rectangle", cornerRadius: 3 } }, true],
        ["a solid's border, which turns with the camera", { shape: { type: "box" }, border: { width: 1 } }, false],
        ["a border in screen pixels", { shape: { type: "ellipse" }, border: { width: 1, screenWidth: 2 } }, false],
        ["a dashed border", { shape: { type: "ellipse" }, border: { width: 1, style: "dashed" } }, false],
        [
            "a database's border, which draws its rim as a decoration",
            { shape: { type: "database" }, border: { width: 1 } },
            false,
        ],
        ["a style option added later", { laterOption: true }, false],
    ])("%s", (_name, over, batchable) => {
        assert.equal(batchableOf({ style: style(over) }, plain), batchable);
    });

    it("a flat outline keeps every row an object", () => {
        assert.isFalse(batchableOf({ style: style({}) }, { flatOutline: true, sizeSpace: "scene" }));
    });
});
