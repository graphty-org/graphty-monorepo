import { assert, describe, it } from "vitest";

import type { Channel, LayerId, LayerSpec, Path } from "../../../src/catalog/types";
import { isGraphtyError } from "../../../src/errors";
import { asColorValue, CHANNEL_DESCRIPTORS } from "../../../src/session/styles/channels";
import { prepareBinding, type PreparedBinding } from "../../../src/session/styles/encoding";
import {
    type ChannelExplanation,
    type ExplainSources,
    explainStyle,
    type ExplainTarget,
    resolveToStatic,
    type StaticResolution,
    type StyleContribution,
    type StyleExplanation,
    type UnboundLayer,
    unboundLayers,
} from "../../../src/session/styles/explain";
import { checkLayerSpec, type CompiledLayer, type Layer, type PathDirectory } from "../../../src/session/styles/Layer";
import {
    buildLegend,
    type FieldWords,
    type LegendBlock,
    type LegendSources,
    type LegendSwatch,
} from "../../../src/session/styles/legend";
import type { SelectorSource } from "../../../src/session/styles/predicate";
import { createScaleRegistry, type ScaleRegistry } from "../../../src/session/styles/scales";

/** One element's columns, keyed by the path a layer names. */
type Row = Readonly<Record<Path, unknown>>;

/**
 * Five nodes: four a run measured and one it did not.
 *
 * The zero matters -- it is what a logarithmic scale has no place for, and betweenness has zeros
 * on every real graph -- and so does the missing row, which is what "not measured" counts.
 */
const NODES: readonly Row[] = [
    { "results.betweenness.value": 0, "results.louvain.group": "a" },
    { "results.betweenness.value": 4, "results.louvain.group": "a" },
    { "results.betweenness.value": 16, "results.louvain.group": "b" },
    { "results.betweenness.value": 100, "results.louvain.group": "c" },
    {},
];

/** Everything one harness holds: the stack in both forms, and the prepared encodings. */
interface Fixture {
    /** The layers, bottom first. */
    readonly layers: readonly Layer[];
    /** The same layers with their selectors compiled, bottom first. */
    readonly compiled: readonly CompiledLayer[];
    /** What a legend reads. */
    readonly legend: LegendSources;
    /** What an explanation reads. */
    readonly explain: ExplainSources;
}

/**
 * Everything one column carries, and how many elements carry nothing.
 *
 * The same reading the repaint takes for a run-bound layer: the column holds what the run
 * MEASURED, and the elements it never measured are counted rather than included, so a domain is a
 * property of the measurement and not of the graph.
 * @param rows - The elements.
 * @param path - The column path.
 * @returns The values and the count of elements carrying none.
 */
function columnOf(rows: readonly Row[], path: Path): { column: unknown[]; unmeasured: number } {
    const column: unknown[] = [];
    let unmeasured = 0;

    for (const row of rows) {
        const value = row[path];

        if (value === undefined || value === null) {
            unmeasured++;
            continue;
        }

        column.push(value);
    }

    return { column, unmeasured };
}

/**
 * Prepare every binding one layer writes, in the order a repaint applies them.
 * @param layer - The layer.
 * @param rows - The elements its columns are read from.
 * @param scales - The session's scales.
 * @returns The prepared bindings, fixed values first and rules second.
 */
function prepareLayer(layer: Layer, rows: readonly Row[], scales: ScaleRegistry): readonly PreparedBinding[] {
    const prepared: PreparedBinding[] = [];

    for (const [name, value] of Object.entries(layer.set ?? {})) {
        prepared.push(prepareBinding({ channel: name as Channel, binding: { value }, scales }));
    }

    for (const [name, binding] of Object.entries(layer.encode ?? {})) {
        if (binding === undefined) {
            continue;
        }

        const column = "by" in binding ? columnOf(rows, binding.by) : undefined;
        prepared.push(prepareBinding({ channel: name as Channel, binding, scales, ...column }));
    }

    return prepared;
}

/**
 * Build a stack out of specifications, refusing to run on one the element would not accept.
 * @param specs - The layers, bottom first.
 * @param rows - The elements.
 * @param paths - Which paths the session answers, when the test supplies a directory.
 * @returns The fixture.
 */
function harness(specs: readonly LayerSpec[], rows: readonly Row[] = NODES, paths?: PathDirectory): Fixture {
    const scales = createScaleRegistry();
    const elements: SelectorSource = {
        nodeValue: (index, path) => rows[index]?.[path],
        edgeValue: () => undefined,
        nodeIdOf: (index) => `n${String(index)}`,
        edgeIdOf: (index) => `e${String(index)}`,
    };

    const compiled = specs.map((spec, at): CompiledLayer => {
        const checked = checkLayerSpec(spec, { id: `l${String(at)}`, elements, scales });

        if (checked.layer === null) {
            throw new Error(`the fixture layer "${spec.name}" was refused: ${JSON.stringify(checked.result.errors)}`);
        }

        return checked.layer;
    });

    const layers = compiled.map((entry) => entry.layer);
    const prepared = new Map<LayerId, readonly PreparedBinding[]>(
        layers.map((layer) => [layer.id, prepareLayer(layer, rows, scales)]),
    );
    const encoding = (layerId: LayerId): readonly PreparedBinding[] => prepared.get(layerId) ?? [];

    return {
        layers,
        compiled,
        legend: { layers: () => layers, encoding },
        explain: {
            stack: () => compiled,
            encoding,
            elements,
            nodeIndex: (id) => {
                const at = Number(String(id).slice(1));

                return Number.isInteger(at) && at >= 0 && at < rows.length ? at : undefined;
            },
            edgeIndex: () => undefined,
            ...(paths === undefined ? {} : { paths }),
        },
    };
}

/** A layer that colors by betweenness, scoped the way `encode()` scopes one. */
function betweennessColor(extra: Partial<LayerSpec> = {}): LayerSpec {
    return {
        name: "Betweenness - Node Color",
        kind: "encoding",
        selector: { match: "has", path: "results.betweenness.value" },
        encode: { "node.color": { by: "results.betweenness.value", palette: "viridis" } },
        source: { by: "run", runId: "betweenness", algorithm: "betweenness", params: {} },
        ...extra,
    };
}

/** The one block a single-layer stack produces. */
function onlyBlock(specs: readonly LayerSpec[], rows: readonly Row[] = NODES): LegendBlock {
    const blocks = buildLegend(harness(specs, rows).legend);

    assert.strictEqual(blocks.length, 1, "expected exactly one block");

    return blocks[0];
}

/** One swatch of a block, by position, so a missing one fails where it is asked for. */
function swatchAt(block: LegendBlock, at: number): LegendSwatch {
    const swatch = block.swatches[at];

    assert.isDefined(swatch, `expected a swatch at ${String(at)}`);

    return swatch;
}

/** One layer's share of an explanation, by the name the layer goes by. */
function contributionOf(why: StyleExplanation, name: string): StyleContribution {
    const found = why.contributions.find((entry) => entry.name === name);

    assert.isDefined(found, `expected a contribution from ${name}`);

    return found;
}

/** The error code a call threw, so a test names the contract rather than the message. */
function codeOf(call: () => unknown): string {
    try {
        call();
    } catch (error) {
        return isGraphtyError(error) ? error.code : `threw something else: ${String(error)}`;
    }

    return "did not throw";
}

describe("a legend block names everything the picture does not say for itself", () => {
    it("names the channel, the layer, the run, the field, the scale, the domain and the palette", () => {
        const block = onlyBlock([betweennessColor()]);

        assert.strictEqual(block.channel, "node.color");
        assert.strictEqual(block.layerId, "l0");
        assert.strictEqual(block.runId, "betweenness");
        assert.strictEqual(block.kind, "sequential");
        assert.deepEqual(block.field, {
            technicalName: "results.betweenness.value",
            path: "results.betweenness.value",
        });
        assert.deepEqual(block.scale, { kind: "linear" });
        assert.deepEqual(block.domain, { min: 0, max: 100 });
        assert.deepEqual(block.palette, { name: "viridis", reversed: false });
    });

    it("takes the field's words from the session when the session has them", () => {
        const fixture = harness([betweennessColor()]);
        const blocks = buildLegend({
            ...fixture.legend,
            field: (): FieldWords => ({ plainName: "Betweenness", technicalName: "betweenness_centrality" }),
        });

        assert.deepEqual(blocks[0].field, {
            technicalName: "betweenness_centrality",
            path: "results.betweenness.value",
        });
    });

    it("reads the blocks bottom first, the same order the layer list is in", () => {
        const blocks = buildLegend(
            harness([
                betweennessColor(),
                {
                    name: "Highlight",
                    kind: "highlight",
                    selector: { match: "everything" },
                    set: { "node.borderColor": "#ff9900" },
                },
            ]).legend,
        );

        assert.deepEqual(
            blocks.map((block) => block.layerId),
            ["l0", "l1"],
        );
    });
});

describe("the departures are what stop a legend implying something the picture does not say", () => {
    it("prints the percentiles a clamp cut the extent at, in the domain and in the departures", () => {
        const block = onlyBlock([
            betweennessColor({
                encode: { "node.color": { by: "results.betweenness.value", clamp: [2, 98], palette: "viridis" } },
            }),
        ]);

        assert.deepEqual(block.domain?.clamped, { from: "p2", to: "p98" });
    });

    it("counts the elements the run never measured", () => {
        const block = onlyBlock([betweennessColor()]);

        assert.deepInclude(block.facts, { code: "legend.not-measured", params: { count: 1 } });
    });

    it("says how many values a logarithmic scale has no place for", () => {
        const block = onlyBlock([
            betweennessColor({
                encode: { "node.color": { by: "results.betweenness.value", scale: "log", palette: "viridis" } },
            }),
        ]);

        assert.deepInclude(block.facts, { code: "legend.not-plottable", params: { count: 1, scale: "log" } });
    });

    it("says when a layer above paints the same channel over everything", () => {
        const blocks = buildLegend(
            harness([
                betweennessColor(),
                {
                    name: "Washout",
                    kind: "custom",
                    selector: { match: "everything" },
                    set: { "node.color": "#cccccc" },
                },
            ]).legend,
        );

        assert.include(
            blocks[0].facts.map((fact) => fact.code),
            "legend.painted-over",
        );
        assert.deepEqual(blocks[1].facts, []);
    });

    it("says nothing about a layer above that paints the same channel over only some elements", () => {
        const blocks = buildLegend(
            harness([
                betweennessColor(),
                {
                    name: "Chosen",
                    kind: "highlight",
                    selector: { match: "ids", nodes: ["n0"] },
                    set: { "node.color": "#cccccc" },
                },
            ]).legend,
        );

        assert.deepEqual(blocks[0].facts, [{ code: "legend.not-measured", params: { count: 1 } }]);
    });
});

describe("a column with no spread", () => {
    const flat: readonly Row[] = [1, 2, 3].map(() => ({ "results.betweenness.value": 3 }));
    const spread: readonly Row[] = [{ "results.betweenness.value": 0 }, { "results.betweenness.value": 6 }];

    it("paints the middle of the palette, and the legend shows that same colour and says there is no spread", () => {
        const fixture = harness([betweennessColor()], flat);
        const [block] = buildLegend(fixture.legend);
        const painted = fixture.legend.encoding(block.layerId)[0].paint(3);
        const middle = harness([betweennessColor()], spread).legend.encoding("l0")[0].paint(3);

        assert.deepEqual(painted, middle);
        assert.strictEqual(block.swatches.length, 1);
        assert.strictEqual(block.swatches[0].color, asColorValue(painted)?.hex);
        assert.deepInclude(block.facts, { code: "legend.no-spread", params: { value: 3 } });
    });
});

describe("the swatches are read out of the encoding, whatever shape it has", () => {
    it("samples a continuous ramp across its domain", () => {
        const block = onlyBlock([betweennessColor()]);

        assert.strictEqual(block.swatches.length, 7);
        assert.strictEqual(swatchAt(block, 0).value, 0);
        assert.strictEqual(swatchAt(block, 6).value, 100);
        assert.notStrictEqual(swatchAt(block, 0).color, swatchAt(block, 6).color);

        for (const swatch of block.swatches) {
            assert.match(String(swatch.color), /^#[\da-f]{6}$/u);
        }
    });

    it("gives a grouping by equal counts one swatch per group, labelled with the values in it", () => {
        const block = onlyBlock([
            betweennessColor({
                encode: { "node.color": { by: "results.betweenness.value", scale: "quantile", palette: "viridis" } },
            }),
        ]);

        assert.strictEqual(block.swatches.length, 4);
        assert.strictEqual(block.swatches[0].extent?.min, 0);
        assert.strictEqual(new Set(block.swatches.map((swatch) => swatch.color)).size, 4);
    });

    it("gives a categorical encoding one swatch per category, largest group first", () => {
        const block = onlyBlock([
            {
                name: "Communities",
                kind: "encoding",
                selector: { match: "has", path: "results.louvain.group" },
                encode: { "node.color": { by: "results.louvain.group", scale: "ordinal", palette: "okabe-ito" } },
            },
        ]);

        assert.strictEqual(block.kind, "categorical");
        assert.deepEqual(
            block.swatches.map((swatch) => swatch.value),
            ["a", "b", "c"],
        );
        assert.isUndefined(block.overflow);
    });

    it("caps the swatches at twelve and counts the rest", () => {
        const rows: readonly Row[] = Array.from({ length: 14 }, (_unused, at) => ({
            "results.louvain.group": `g${String(at)}`,
        }));
        const block = onlyBlock(
            [
                {
                    name: "Communities",
                    kind: "encoding",
                    selector: { match: "has", path: "results.louvain.group" },
                    encode: { "node.color": { by: "results.louvain.group", scale: "ordinal", palette: "viridis" } },
                },
            ],
            rows,
        );

        assert.strictEqual(block.swatches.length, 12);
        assert.deepEqual(block.overflow, { hidden: 2 });
    });

    it("carries a size encoding's numbers rather than pretending they are colours", () => {
        const block = onlyBlock([
            betweennessColor({
                encode: { "node.size": { by: "results.betweenness.value", range: [1, 5] } },
            }),
        ]);

        assert.isUndefined(block.palette);
        assert.strictEqual(block.swatches[0].size, 1);
        assert.strictEqual(block.swatches[block.swatches.length - 1].size, 5);
        assert.isUndefined(block.swatches[0].color);
    });

    it("carries the shape a shape encoding paints, which is neither a colour nor a size", () => {
        const block = onlyBlock([
            {
                name: "Shapes",
                kind: "encoding",
                selector: { match: "has", path: "results.louvain.group" },
                encode: { "node.shape": { by: "results.louvain.group", scale: "ordinal" } },
            },
        ]);

        assert.strictEqual(block.swatches.length, 3);

        for (const swatch of block.swatches) {
            assert.strictEqual(typeof swatch.paints, "string");
        }

        assert.strictEqual(new Set(block.swatches.map((swatch) => swatch.paints)).size, 3);
    });
});

describe("a channel that holds a list of colors gives each row its colors one by one", () => {
    // Every list-of-colors channel, so one added later is covered without a new test.
    const listChannels = Object.values(CHANNEL_DESCRIPTORS).filter((descriptor) => descriptor.listOf === "color");

    it("covers the stripe colors", () => {
        assert.include(
            listChannels.map((descriptor) => descriptor.channel),
            "node.stripeColors",
        );
    });

    for (const { channel, target } of listChannels) {
        it(`${channel}: a chip per color, in order`, () => {
            const block = onlyBlock([
                {
                    name: "Bands",
                    kind: "custom",
                    target,
                    selector: { match: "everything" },
                    set: { [channel]: "#ff0000 rgb(0, 128, 0) blue" },
                },
            ]);

            assert.deepEqual(swatchAt(block, 0).colors, ["#ff0000", "#008000", "#0000ff"]);
        });
    }

    it("leaves a channel that holds one color or a name without a list", () => {
        const block = onlyBlock([
            {
                name: "Shape",
                kind: "custom",
                selector: { match: "everything" },
                set: { "node.shape": "box" },
            },
        ]);

        assert.isUndefined(swatchAt(block, 0).colors);
    });
});

describe("a block states what a higher value means, and the range a number is bound to", () => {
    it("says a higher value is lighter on a ramp that runs from dark to light", () => {
        const block = onlyBlock([betweennessColor()]);

        assert.deepEqual(block.reading, {
            code: "legend.higher",
            params: { channel: "node.color", direction: "lighter", field: "results.betweenness.value" },
        });
        assert.isUndefined(block.range, "a colour has no numeric range");
    });

    it("says darker when the ramp is reversed", () => {
        const block = onlyBlock([
            betweennessColor({
                encode: { "node.color": { by: "results.betweenness.value", palette: "viridis", reverse: true } },
            }),
        ]);

        assert.strictEqual(block.reading?.params.direction, "darker");
    });

    it("states a size binding's range and says a higher value is larger", () => {
        const block = onlyBlock([
            betweennessColor({ encode: { "node.size": { by: "results.betweenness.value", range: [1, 3] } } }),
        ]);

        assert.deepEqual(block.range, { min: 1, max: 3 });
        assert.strictEqual(block.reading?.params.direction, "larger");
        assert.strictEqual(block.reading?.params.channel, "node.size");
    });

    it("reads a reversed range low to high, and says a higher value is smaller", () => {
        const block = onlyBlock([
            betweennessColor({
                encode: { "node.size": { by: "results.betweenness.value", range: [1, 3], reverse: true } },
            }),
        ]);

        assert.deepEqual(block.range, { min: 1, max: 3 });
        assert.strictEqual(block.reading?.params.direction, "smaller");
    });

    it("states the range of a binding that steps through it in groups", () => {
        const block = onlyBlock([
            betweennessColor({
                encode: { "edge.width": { by: "results.betweenness.value", range: [0.5, 4], scale: "quantile" } },
            }),
        ]);

        assert.deepEqual(block.range, { min: 0.5, max: 4 });
        assert.strictEqual(block.reading?.params.direction, "larger");
    });

    it("states no reading for categories, a diverging palette, a fixed value or a domain of one value", () => {
        const categorical = onlyBlock([
            {
                name: "Communities",
                kind: "encoding",
                selector: { match: "has", path: "results.louvain.group" },
                encode: { "node.color": { by: "results.louvain.group", scale: "ordinal", palette: "okabe-ito" } },
            },
        ]);
        const diverging = onlyBlock([
            betweennessColor({
                encode: { "node.color": { by: "results.betweenness.value", palette: "blue-orange", midpoint: 50 } },
            }),
        ]);
        const fixed = onlyBlock([
            { name: "Red", kind: "encoding", selector: { match: "everything" }, set: { "node.color": "#ff0000" } },
        ]);
        const flat = onlyBlock(
            [betweennessColor()],
            [{ "results.betweenness.value": 7 }, { "results.betweenness.value": 7 }],
        );

        for (const block of [categorical, diverging, fixed, flat]) {
            assert.isUndefined(block.reading);
            assert.isUndefined(block.range);
        }
    });

    it("states no reading for a numeric domain grouped through a qualitative palette", () => {
        for (const scale of ["bins", "quantile"] as const) {
            const block = onlyBlock([
                betweennessColor({
                    encode: { "node.color": { by: "results.betweenness.value", scale, palette: "okabe-ito" } },
                }),
            ]);

            assert.strictEqual(block.kind, "categorical", scale);
            assert.isUndefined(block.reading, scale);
        }
    });

    it("states no range when a map paints the sizes itself", () => {
        const block = onlyBlock([
            {
                name: "Communities",
                kind: "encoding",
                selector: { match: "has", path: "results.louvain.group" },
                encode: {
                    "node.size": { by: "results.louvain.group", scale: "ordinal", map: { a: 5, b: 10, c: 20 } },
                },
            },
        ]);

        assert.isUndefined(block.range);
        assert.isUndefined(block.reading);
    });
});

describe("what a legend leaves out, and why", () => {
    it("leaves out the base layers, which are what the picture looks like before anything is said", () => {
        const blocks = buildLegend(
            harness([
                {
                    name: "Default",
                    kind: "base",
                    source: { by: "element", reason: "default" },
                    selector: { match: "everything" },
                    set: { "node.color": "#333333" },
                },
                betweennessColor(),
            ]).legend,
        );

        assert.deepEqual(
            blocks.map((block) => block.layerId),
            ["l1"],
        );
        assert.strictEqual(blocks[0].channel, "node.color");
    });

    it("leaves out a disabled layer, which paints nothing", () => {
        const blocks = buildLegend(harness([betweennessColor({ enabled: false })]).legend);

        assert.deepEqual(blocks, []);
    });

    it("describes a fixed value with no field, no scale and no domain, because it has none", () => {
        const block = onlyBlock([
            {
                name: "Selected",
                selector: { match: "ids", nodes: ["n0"] },
                set: { "node.color": "#ff9900" },
            },
        ]);

        assert.strictEqual(block.kind, "literal");
        assert.isUndefined(block.field);
        assert.isUndefined(block.scale);
        assert.isUndefined(block.domain);
        assert.deepEqual(block.swatches, [{ value: "#ff9900", color: "#ff9900" }]);
    });

    it("calls a fixed value on the elements a run chose a highlight, whatever the layer's kind", () => {
        for (const kind of [undefined, "custom", "encoding", "highlight"] as const) {
            const block = onlyBlock([
                {
                    name: "Route",
                    ...(kind === undefined ? {} : { kind }),
                    selector: { match: "expression", where: 'results."shortest-path".onPath == `true`' },
                    set: { "node.color": "#ff9900" },
                    source: { by: "run", runId: "shortest-path", algorithm: "shortest-path", params: {} },
                },
            ]);

            assert.strictEqual(block.kind, "highlight", `kind ${String(kind)}`);
        }
    });

    it("gives one block per channel a layer paints, fixed values first and rules second", () => {
        const blocks = buildLegend(
            harness([
                betweennessColor({
                    set: { "node.borderColor": "#ffffff" },
                    encode: { "node.color": { by: "results.betweenness.value", palette: "viridis" } },
                }),
            ]).legend,
        );

        assert.deepEqual(
            blocks.map((block) => [block.channel, block.kind]),
            [
                ["node.borderColor", "literal"],
                ["node.color", "sequential"],
            ],
        );
    });
});

describe("explain answers why one element looks the way it does", () => {
    const stack: readonly LayerSpec[] = [
        {
            name: "Default",
            kind: "base",
            source: { by: "element", reason: "default" },
            selector: { match: "everything" },
            set: { "node.color": "#333333", "node.size": 1 },
        },
        betweennessColor(),
        {
            name: "My border",
            kind: "custom",
            selector: { match: "everything" },
            set: { "node.borderColor": "#ff9900" },
        },
    ];

    it("merges the stack for one element, topmost writer of each channel standing", () => {
        const { explain } = harness(stack);
        const why = explainStyle({ node: "n3" }, explain);

        assert.strictEqual(why.merged["node.size"], 1);
        assert.strictEqual(why.merged["node.borderColor"]?.hex, "#ff9900");
        assert.notStrictEqual(why.merged["node.color"]?.hex, "#333333");
    });

    it("says which layer contributed which properties, bottom first", () => {
        const { explain } = harness(stack);
        const why = explainStyle({ node: "n3" }, explain);

        assert.deepEqual(
            why.contributions.map((entry) => entry.name),
            ["Default", "Betweenness - Node Color", "My border"],
        );
        assert.deepEqual(contributionOf(why, "Default").properties, ["node.color", "node.size"]);
        assert.deepEqual(contributionOf(why, "Betweenness - Node Color").properties, ["node.color"]);
        assert.deepEqual(contributionOf(why, "My border").properties, ["node.borderColor"]);
    });

    it("leaves out a layer whose selector does not match the element", () => {
        const { explain } = harness(stack);
        const why = explainStyle({ node: "n4" }, explain);

        assert.deepEqual(
            why.contributions.map((entry) => entry.name),
            ["Default", "My border"],
        );
        assert.strictEqual(why.merged["node.color"]?.hex, "#333333");
    });

    it("refuses an element this session does not hold", () => {
        const { explain } = harness(stack);

        assert.strictEqual(
            codeOf(() => explainStyle({ node: "n99" }, explain)),
            "E_BAD_COMMAND",
        );
        assert.strictEqual(
            codeOf(() => explainStyle({ edge: "e0" }, explain)),
            "E_BAD_COMMAND",
        );
    });

    it("answers nothing at all for an element no layer paints", () => {
        const { explain } = harness([betweennessColor()]);
        const why = explainStyle({ node: "n4" }, explain);

        assert.deepEqual(why.merged, {});
        assert.deepEqual(why.contributions, []);
        assert.deepEqual(why.channels, []);
    });
});

describe("explain says whether a channel can be edited where it is, and why not", () => {
    /** The entry for one channel of an explanation. */
    function channelOf(why: StyleExplanation, channel: Channel): ChannelExplanation {
        const found = why.channels.find((entry) => entry.channel === channel);

        assert.isDefined(found, `expected an entry for ${channel}`);

        return found;
    }

    const stack: readonly LayerSpec[] = [
        {
            name: "Default",
            kind: "base",
            source: { by: "element", reason: "default" },
            selector: { match: "everything" },
            set: { "node.size": 1 },
        },
        betweennessColor(),
        {
            name: "My border",
            kind: "custom",
            selector: { match: "everything" },
            set: { "node.borderColor": "#ff9900" },
        },
    ];

    it("offers a control for a fixed value on a layer the consumer owns", () => {
        const why = explainStyle({ node: "n3" }, harness(stack).explain);
        const outline = channelOf(why, "node.borderColor");

        assert.strictEqual(outline.mode, "static");
        assert.strictEqual(outline.editable, true);
        assert.isUndefined(outline.fact);
    });

    it("refuses a control for a channel the layer works out from the data, and names the path", () => {
        const why = explainStyle({ node: "n3" }, harness(stack).explain);
        const color = channelOf(why, "node.color");

        assert.strictEqual(color.mode, "encoded");
        assert.strictEqual(color.editable, false);
        assert.strictEqual(color.fact?.code, "channel.encoded");
        assert.strictEqual(color.fact?.params.path, "results.betweenness.value");
    });

    it("refuses a control on an element-owned layer, whatever the channel is", () => {
        const why = explainStyle({ node: "n3" }, harness(stack).explain);
        const size = channelOf(why, "node.size");

        assert.strictEqual(size.mode, "static");
        assert.strictEqual(size.editable, false);
        assert.strictEqual(size.fact?.code, "layer.locked");
    });

    it("lists the channels in the channel table's order, not in paint order", () => {
        const why = explainStyle({ node: "n3" }, harness(stack).explain);

        assert.deepEqual(
            why.channels.map((entry) => entry.channel),
            ["node.color", "node.size", "node.borderColor"],
        );
    });
});

describe("resolveToStatic turns a rule into a fixed value a person can then edit", () => {
    const rule: LayerSpec = betweennessColor({
        encode: {
            "node.color": { by: "results.betweenness.value", palette: "viridis" },
            "node.size": { by: "results.betweenness.value", range: [1, 5] },
        },
    });

    it("answers the value the rule paints for the element it is asked about", () => {
        const { explain } = harness([rule]);
        const at: ExplainTarget = { node: "n3" };
        const resolved: StaticResolution = resolveToStatic("l0", "node.color", explain, at);
        const why = explainStyle(at, explain);

        assert.strictEqual(resolved.value, why.merged["node.color"]?.hex);
        assert.strictEqual(resolved.channel, "node.color");
        assert.strictEqual(resolved.layerId, "l0");
    });

    it("answers a value the rule really measured when no element is named", () => {
        const { explain } = harness([rule]);
        const resolved = resolveToStatic("l0", "node.size", explain);

        assert.strictEqual(resolved.value, 3);
    });

    it("hands back a patch that moves the channel from the rules to the fixed values", () => {
        const { explain } = harness([rule]);
        const resolved = resolveToStatic("l0", "node.color", explain, { node: "n3" });

        assert.deepEqual(resolved.patch.set, { "node.color": resolved.value });
        assert.deepEqual(Object.keys(resolved.patch.encode ?? {}), ["node.size"]);
    });

    it("clears the rules entirely when it took the last one", () => {
        const { explain } = harness([betweennessColor()]);
        const resolved = resolveToStatic("l0", "node.color", explain, { node: "n3" });

        assert.strictEqual("encode" in resolved.patch, true);
        assert.isUndefined(resolved.patch.encode);
    });

    it("refuses a layer the element owns", () => {
        const { explain } = harness([
            {
                name: "Default",
                kind: "base",
                source: { by: "element", reason: "default" },
                selector: { match: "everything" },
                set: { "node.color": "#333333" },
            },
        ]);

        assert.strictEqual(
            codeOf(() => resolveToStatic("l0", "node.color", explain)),
            "E_PROTECTED",
        );
    });

    it("refuses a channel that is already a fixed value, and a layer that is not there", () => {
        const { explain } = harness([
            {
                name: "Mine",
                kind: "custom",
                selector: { match: "everything" },
                set: { "node.color": "#ff9900" },
            },
        ]);

        assert.strictEqual(
            codeOf(() => resolveToStatic("l0", "node.color", explain)),
            "E_BAD_COMMAND",
        );
        assert.strictEqual(
            codeOf(() => resolveToStatic("l9", "node.color", explain)),
            "E_UNKNOWN_LAYER",
        );
    });
});

describe("a layer that reads what this session cannot answer is reported, never swallowed", () => {
    const directory: PathDirectory = { answers: (path: Path) => path === "results.betweenness.value" };

    /** A layer reading a column this session does not hold. */
    const missing: LayerSpec = {
        name: "Publication",
        kind: "encoding",
        selector: { match: "has", path: "data.logFC" },
        encode: { "node.color": { by: "data.logFC", palette: "blue-orange" } },
    };

    it("names the layer, the reason and the paths it needs", () => {
        const { explain } = harness([betweennessColor(), missing], NODES, directory);
        const unbound: readonly UnboundLayer[] = unboundLayers(explain);

        assert.strictEqual(unbound.length, 1);
        assert.strictEqual(unbound[0].layerId, "l1");
        assert.deepEqual(unbound[0].needs, ["data.logFC"]);
        assert.strictEqual(unbound[0].fact.code, "layer.unanswered");
    });

    it("reports nothing at all when the session has no directory, rather than reporting everything", () => {
        const { explain } = harness([betweennessColor(), missing]);

        assert.deepEqual(unboundLayers(explain), []);
    });

    it("leaves alone a layer that reads nothing", () => {
        const { explain } = harness(
            [{ name: "Mine", kind: "custom", selector: { match: "everything" }, set: { "node.color": "#ff9900" } }],
            NODES,
            directory,
        );

        assert.deepEqual(unboundLayers(explain), []);
    });
});

describe("the legend's facts are codes and values, worded by the application", () => {
    it("carries every departure as a coded fact", () => {
        const block = onlyBlock([
            betweennessColor({
                encode: { "node.color": { by: "results.betweenness.value", clamp: [2, 98], palette: "viridis" } },
            }),
        ]);

        assert.deepInclude(block.facts, { code: "legend.clamped", params: { from: 2, to: 98 } });
        assert.deepInclude(block.facts, { code: "legend.not-measured", params: { count: 1 } });
    });

    it("names the scale and the count a logarithmic scale cannot place", () => {
        const block = onlyBlock([
            betweennessColor({
                encode: { "node.color": { by: "results.betweenness.value", scale: "log", palette: "viridis" } },
            }),
        ]);

        assert.deepInclude(block.facts, { code: "legend.not-plottable", params: { count: 1, scale: "log" } });
    });

    it("names the run field a block reads by algorithm key and field name, and nothing for a data column", () => {
        const fixture = harness([betweennessColor()]);
        const blocks = buildLegend({
            ...fixture.legend,
            field: (): FieldWords => ({
                plainName: "Bridging",
                technicalName: "betweenness",
                result: { algorithm: "betweenness", field: "value" },
            }),
        });

        assert.deepEqual(blocks[0].field?.result, { algorithm: "betweenness", field: "value" });
        assert.isUndefined(onlyBlock([betweennessColor()]).field?.result);
    });

    it("names the explicit domain a scale cannot place", () => {
        const block = onlyBlock([
            betweennessColor({
                encode: {
                    "node.color": {
                        by: "results.betweenness.value",
                        scale: "log",
                        domain: [-5, -1],
                        palette: "viridis",
                    },
                },
            }),
        ]);

        assert.deepInclude(block.facts, { code: "legend.no-value-in-domain", params: { min: -5, max: -1 } });
    });

    it("names the layer that paints over a block by id and name", () => {
        const blocks = buildLegend(
            harness([
                betweennessColor(),
                {
                    name: "Washout",
                    kind: "custom",
                    selector: { match: "everything" },
                    set: { "node.color": "#cccccc" },
                },
            ]).legend,
        );

        assert.deepInclude(blocks[0].facts, {
            code: "legend.painted-over",
            params: { layerId: "l1", name: "Washout" },
        });
        assert.deepEqual(blocks[1].facts, []);
    });

    it("gives a stepped numeric row the extent of values it stands for", () => {
        const block = onlyBlock([
            betweennessColor({
                encode: { "node.color": { by: "results.betweenness.value", scale: "quantile", palette: "viridis" } },
            }),
        ]);

        const [first] = block.swatches;
        assert.strictEqual(first.extent?.min, 0);
        assert.strictEqual(first.value, first.extent?.min);
        assert.isAbove(first.extent?.max ?? 0, 0);
        assert.isUndefined(onlyBlock([betweennessColor()]).swatches[0].extent, "a ramp stop is one value");
    });
});

describe("a binding that names its values with a map", () => {
    const COLORS = { a: "#ff0000", b: "#00ff00", c: "#0000ff" } as const;

    /** A layer that paints the louvain groups through `map`, with the scale given or left out. */
    function mapped(channel: Channel, map: Record<string, unknown>, scale?: string): LayerSpec {
        const by = "results.louvain.group";
        return {
            name: "Communities",
            kind: "encoding",
            selector: { match: "has", path: by },
            encode: { [channel]: { by, map, ...(scale === undefined ? {} : { scale }) } },
        } as LayerSpec;
    }

    /** What the canvas paints one value, through the same preparation a repaint takes. */
    function canvasOf(spec: LayerSpec, channel: Channel, value: unknown): unknown {
        const fixture = harness([spec]);
        const [prepared] = fixture.legend.encoding(fixture.layers[0].id);
        assert.strictEqual(prepared.channel, channel);
        const painted = prepared.paint(value);
        return painted === undefined ? undefined : (asColorValue(painted)?.hex ?? painted);
    }

    for (const scale of [undefined, "ordinal", "passthrough"]) {
        it(`lists each mapped colour, as the canvas paints it, with scale ${String(scale)}`, () => {
            const spec = mapped("node.color", COLORS, scale);
            const block = onlyBlock([spec]);

            assert.strictEqual(block.kind, "categorical");
            assert.deepEqual(
                block.swatches.map((swatch) => [swatch.value, swatch.color]),
                Object.entries(COLORS),
            );
            for (const swatch of block.swatches) {
                assert.strictEqual(canvasOf(spec, "node.color", swatch.value), swatch.color, String(swatch.value));
            }
        });

        it(`lists each mapped size, as the canvas paints it, with scale ${String(scale)}`, () => {
            const spec = mapped("node.size", { a: 5, b: 10, c: 20 }, scale);
            const block = onlyBlock([spec]);

            assert.strictEqual(block.kind, "categorical");
            assert.deepEqual(
                block.swatches.map((swatch) => [swatch.value, swatch.size]),
                [
                    ["a", 5],
                    ["b", 10],
                    ["c", 20],
                ],
            );
            for (const swatch of block.swatches) {
                assert.strictEqual(canvasOf(spec, "node.size", swatch.value), swatch.size, String(swatch.value));
            }
        });
    }

    it("gives no row to a value the map leaves out and the canvas does not paint", () => {
        const spec = mapped("node.color", { a: COLORS.a, b: COLORS.b });
        const block = onlyBlock([spec]);

        assert.strictEqual(canvasOf(spec, "node.color", "c"), undefined);
        assert.deepEqual(
            block.swatches.map((swatch) => [swatch.value, swatch.color]),
            [
                ["a", COLORS.a],
                ["b", COLORS.b],
            ],
        );
    });
});
