import "../../src/data/index";
import "../../src/layout/index";

import { assert, describe, it } from "vitest";

import { unknownFormat } from "../../src/catalog/detect";
import {
    FORMAT_DESCRIPTORS,
    formatDescriptor,
    formatsForExtension,
    UNSERVED_FORMAT_IDS,
} from "../../src/catalog/formats";
import {
    arrangedDimension,
    LAYOUT_CATALOG,
    LAYOUT_DESCRIPTORS,
    layoutAlias,
    layoutDescriptor,
    layoutEntry,
    layoutIdForEngine,
    UNSERVED_LAYOUT_IDS,
} from "../../src/catalog/layouts";
import { PALETTE_DESCRIPTORS, paletteDescriptor, palettesOfKind } from "../../src/catalog/palettes";
import { SCALE_DESCRIPTORS, scaleDescriptor, scalesForDomain } from "../../src/catalog/scales";
import { DEPRECATED_LAYOUT_IDS, KNOWN_FORMAT_IDS, KNOWN_LAYOUT_IDS, KNOWN_PALETTE_IDS } from "../../src/catalog/types";
import { BLUE_HIGHLIGHT, GREEN_SUCCESS, ORANGE_WARNING } from "../../src/config/palettes/binary";
import {
    CARBON_COLORS,
    KELLY_COLORS,
    OKABE_ITO_COLORS,
    PASTEL_COLORS,
    TOL_MUTED_COLORS,
    TOL_VIBRANT_COLORS,
} from "../../src/config/palettes/categorical";
import { BLUE_ORANGE_COLORS, PURPLE_GREEN_COLORS, RED_BLUE_COLORS } from "../../src/config/palettes/diverging";
import {
    BLUES_COLORS,
    GREENS_COLORS,
    INFERNO_COLORS,
    ORANGES_COLORS,
    PLASMA_COLORS,
    VIRIDIS_COLORS,
    YLORBR_COLORS,
} from "../../src/config/palettes/sequential";
import { DataSource } from "../../src/data/DataSource";
import { LayoutEngine } from "../../src/layout/LayoutEngine";

const registeredEngines = LayoutEngine.getRegisteredTypes();
const registeredFormats = DataSource.getRegisteredTypes();

/**
 * Collect every place a value stops being plain JSON: a function, a class instance, a Map, a
 * Date, an undefined. Reported as paths rather than as one boolean, because "a descriptor is not
 * serializable" is useless without the field that made it so.
 */
function nonJsonPaths(value: unknown, path: string, found: string[]): string[] {
    if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        return found;
    }

    if (Array.isArray(value)) {
        value.forEach((item, index) => nonJsonPaths(item, `${path}[${index}]`, found));

        return found;
    }

    if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
        for (const [key, item] of Object.entries(value)) {
            nonJsonPaths(item, `${path}.${key}`, found);
        }

        return found;
    }

    found.push(`${path} is ${typeof value}`);

    return found;
}

const catalogues: readonly [string, readonly unknown[]][] = [
    ["layouts", LAYOUT_DESCRIPTORS],
    ["layout implementations", LAYOUT_CATALOG],
    ["formats", FORMAT_DESCRIPTORS],
    ["palettes", PALETTE_DESCRIPTORS],
    ["scales", SCALE_DESCRIPTORS],
];

describe("catalogue descriptors are data", () => {
    it.each(catalogues)("has nothing but plain JSON in the %s catalogue", (_name, entries) => {
        assert.deepEqual(nonJsonPaths(entries, "root", []), []);
    });

    it.each(catalogues)("round-trips the %s catalogue through JSON unchanged", (_name, entries) => {
        assert.deepEqual(JSON.parse(JSON.stringify(entries)) as unknown, entries);
    });
});

describe("layout catalogue", () => {
    it("gives every registered engine exactly one semantic layout", () => {
        const homes = new Map<string, string[]>();
        for (const entry of LAYOUT_CATALOG) {
            for (const implementation of entry.implementations) {
                const ids = homes.get(implementation.engine) ?? [];
                ids.push(String(entry.descriptor.id));
                homes.set(implementation.engine, ids);
            }
        }

        const unmapped = registeredEngines.filter((engine) => !homes.has(engine));
        assert.deepEqual(unmapped, []);

        const shared = registeredEngines.filter((engine) => (homes.get(engine) ?? []).length !== 1);
        assert.deepEqual(shared, []);
    });

    it("lists no engine the element does not register", () => {
        const named = LAYOUT_CATALOG.flatMap((entry) =>
            entry.implementations.map((implementation) => implementation.engine),
        );

        assert.deepEqual(
            named.filter((engine) => !registeredEngines.includes(engine)),
            [],
        );
    });

    it("covers all nineteen registered engines", () => {
        const named = new Set(
            LAYOUT_CATALOG.flatMap((entry) => entry.implementations.map((implementation) => implementation.engine)),
        );

        assert.strictEqual(named.size, registeredEngines.length);
    });

    it("gives every built-in layout name a descriptor, a stated reason or an alias, never two", () => {
        // A deprecated name answers through the layout it is an alias for.
        const served = new Set([
            ...LAYOUT_DESCRIPTORS.map((descriptor) => String(descriptor.id)),
            ...DEPRECATED_LAYOUT_IDS.filter((id) => layoutAlias(id) !== undefined),
        ]);
        const unserved = new Set<string>(UNSERVED_LAYOUT_IDS.map((entry) => entry.id));

        for (const id of KNOWN_LAYOUT_IDS) {
            assert.deepEqual([id, served.has(id) || unserved.has(id)], [id, true]);
            assert.deepEqual([id, served.has(id) && unserved.has(id)], [id, false]);
        }
    });

    it("serves every built-in layout name, so none is listed as unserved", () => {
        assert.deepEqual(
            UNSERVED_LAYOUT_IDS.map((entry) => entry.id),
            [],
        );
        for (const entry of UNSERVED_LAYOUT_IDS) {
            assert.isTrue((KNOWN_LAYOUT_IDS as readonly string[]).includes(entry.id));
            assert.isAbove(entry.reason.length, 20);
        }
    });

    it("publishes ten arrangements the built-in name list has no name for: spiral, planar and the Graphviz engines", () => {
        const extra = LAYOUT_DESCRIPTORS.map((descriptor) => String(descriptor.id)).filter(
            (id) => !(KNOWN_LAYOUT_IDS as readonly string[]).includes(id),
        );

        assert.deepEqual(extra, [
            "spiral",
            "planar",
            "graphviz-dot",
            "graphviz-neato",
            "graphviz-fdp",
            "graphviz-sfdp",
            "graphviz-circo",
            "graphviz-twopi",
            "graphviz-osage",
            "graphviz-patchwork",
        ]);
    });

    it("takes the published engine, options, kind and dimensions from the default implementation", () => {
        for (const entry of LAYOUT_CATALOG) {
            const [primary, ...alternates] = entry.implementations;

            assert.isTrue(primary.isDefault);
            assert.deepEqual(
                alternates.map((alternate) => alternate.isDefault),
                alternates.map(() => false),
            );
            assert.strictEqual(entry.descriptor.engine, primary.engine);
            assert.deepEqual(entry.descriptor.options, primary.options);
            assert.strictEqual(entry.descriptor.kind, primary.kind);
            assert.strictEqual(entry.descriptor.maxDimensions, primary.maxDimensions);
        }
    });

    it("says why each engine is the default, or what choosing it instead buys", () => {
        for (const entry of LAYOUT_CATALOG) {
            for (const implementation of entry.implementations) {
                assert.deepEqual(
                    [implementation.engine, implementation.reason.length > 20],
                    [implementation.engine, true],
                );
                assert.deepEqual(
                    [
                        implementation.engine,
                        implementation.fact.code.startsWith("implementation."),
                        implementation.fact.params,
                    ],
                    [implementation.engine, true, { engine: implementation.engine }],
                );
            }
        }
    });

    it("names each layout plainly as well as technically, and describes it", () => {
        for (const descriptor of LAYOUT_DESCRIPTORS) {
            assert.deepEqual([descriptor.id, descriptor.plainName.length > 0], [descriptor.id, true]);
            assert.deepEqual([descriptor.id, descriptor.technicalName.length > 0], [descriptor.id, true]);
            assert.deepEqual([descriptor.id, descriptor.description.length > 20], [descriptor.id, true]);
        }
    });

    it("never publishes a layout under a library's or an algorithm's name", () => {
        const ids = new Set(LAYOUT_DESCRIPTORS.map((descriptor) => String(descriptor.id)));

        for (const name of ["ngraph", "d3", "forceatlas2", "arf", "kamada-kawai", "spring", "bfs", "multipartite"]) {
            assert.deepEqual([name, ids.has(name)], [name, false]);
        }
    });

    it("uses each layout name once", () => {
        const ids = LAYOUT_DESCRIPTORS.map((descriptor) => String(descriptor.id));

        assert.strictEqual(new Set(ids).size, ids.length);
    });

    it("hands a consumer holding an engine name the semantic name it moved to", () => {
        assert.strictEqual(layoutIdForEngine("ngraph"), "force");
        assert.strictEqual(layoutIdForEngine("d3"), "force");
        assert.strictEqual(layoutIdForEngine("forceatlas2"), "force");
        assert.strictEqual(layoutIdForEngine("kamada-kawai"), "force");
        assert.strictEqual(layoutIdForEngine("arf"), "force");
        assert.strictEqual(layoutIdForEngine("bfs"), "hierarchical");
        assert.strictEqual(layoutIdForEngine("multipartite"), "layers");
        assert.isUndefined(layoutIdForEngine("nothing-like-this"));
    });

    it("runs force on ngraph, and offers six other engines for it", () => {
        const force = layoutEntry("force");

        assert.strictEqual(force?.descriptor.engine, "ngraph");
        assert.deepEqual(
            force?.implementations.map((implementation) => implementation.engine),
            ["ngraph", "d3", "forceatlas2", "spring", "kamada-kawai", "spring-electrical", "arf"],
        );
    });

    it("folds force-2d into force: no catalogue entry, kept as an alias for force drawn by arf", () => {
        assert.notInclude(
            LAYOUT_DESCRIPTORS.map((descriptor) => String(descriptor.id)),
            "force-2d",
        );
        assert.deepEqual(layoutAlias("force-2d"), { id: "force", engine: "arf" });
        assert.isUndefined(layoutAlias("force"));
        assert.isUndefined(layoutAlias("toString"));
        assert.include(DEPRECATED_LAYOUT_IDS, "force-2d");
        assert.include(KNOWN_LAYOUT_IDS, "force-2d", "the name stays reserved until the next major");
    });

    it("gives d3 a dim option, so it can be drawn flat", () => {
        const d3 = layoutEntry("force")?.implementations.find((implementation) => implementation.engine === "d3");
        assert.include(d3?.options.map((option) => option.name) ?? [], "dim");
    });

    it("says how many dimensions a choice places nodes in, which the view alone cannot", () => {
        const flat = (engine: string, options: Record<string, unknown>, dimension: "2d" | "3d"): string =>
            arrangedDimension({ engine, options, dimension });

        assert.strictEqual(flat("ngraph", {}, "3d"), "3d");
        assert.strictEqual(flat("ngraph", { dim: 2 }, "3d"), "2d");
        assert.strictEqual(flat("ngraph", { dim: 3 }, "2d"), "2d", "the 2D view wins over dim");
        assert.strictEqual(flat("arf", {}, "3d"), "2d", "a flat-only engine is flat in the 3D view");
        assert.strictEqual(flat("d3", { dim: 2 }, "3d"), "2d");
        assert.strictEqual(flat("arf-unknown", {}, "3d"), "3d");
    });

    it("carries each engine's own options, emitted from its schema", () => {
        const force = layoutDescriptor("force");
        const names = force?.options.map((option) => option.name) ?? [];

        assert.include(names, "springLength");
        assert.strictEqual(force?.options.find((option) => option.name === "seed")?.type, "seed");
        assert.strictEqual(force?.options.find((option) => option.name === "dim")?.type, "integer");
    });

    it("declares the structural input a layout cannot run without", () => {
        assert.deepEqual(layoutDescriptor("hierarchical")?.structuralInputs, ["node"]);
        assert.deepEqual(layoutDescriptor("bipartite")?.structuralInputs, ["partition"]);
        assert.deepEqual(layoutDescriptor("layers")?.structuralInputs, ["partition"]);
        assert.deepEqual(layoutDescriptor("shell")?.structuralInputs, ["partition"]);
        assert.deepEqual(layoutDescriptor("force")?.structuralInputs, []);
    });

    it("answers nothing for a layout name it does not have", () => {
        assert.isUndefined(layoutDescriptor("no-such-layout"));
        assert.isUndefined(layoutEntry("no-such-layout"));
    });
});

describe("format catalogue", () => {
    it("gives every registered data source a descriptor", () => {
        const described = new Set(FORMAT_DESCRIPTORS.map((descriptor) => String(descriptor.id)));

        assert.deepEqual(
            registeredFormats.filter((format) => !described.has(format)),
            [],
        );
    });

    it("describes no format the element cannot read", () => {
        // The project file is written, never imported: project.open reads it.
        const ids = FORMAT_DESCRIPTORS.filter((descriptor) => descriptor.canImport).map((descriptor) =>
            String(descriptor.id),
        );

        assert.deepEqual(
            ids.filter((id) => !registeredFormats.includes(id)),
            [],
        );
    });

    it("gives every built-in format name a descriptor or a stated reason", () => {
        const served = new Set(FORMAT_DESCRIPTORS.map((descriptor) => String(descriptor.id)));
        const unserved = new Set<string>(UNSERVED_FORMAT_IDS.map((entry) => entry.id));

        for (const id of KNOWN_FORMAT_IDS) {
            assert.deepEqual([id, served.has(id) || unserved.has(id)], [id, true]);
        }

        assert.deepEqual(
            UNSERVED_FORMAT_IDS.map((entry) => entry.id),
            [],
        );
    });

    it("reports that every built-in format but the project file can be read, and all but OBO, SIF and workbooks written", () => {
        assert.deepEqual(
            FORMAT_DESCRIPTORS.filter((descriptor) => !descriptor.canImport).map((descriptor) => descriptor.id),
            ["graphty"],
        );
        assert.deepEqual(
            FORMAT_DESCRIPTORS.filter((descriptor) => !descriptor.canExport).map((descriptor) => descriptor.id),
            ["obo", "sif", "xlsx"],
        );
    });

    it("gives every format lower-case dotted extensions and at least one media type", () => {
        for (const descriptor of FORMAT_DESCRIPTORS) {
            assert.isAbove(descriptor.extensions.length, 0);
            assert.isAbove(descriptor.mimeTypes.length, 0);
            for (const extension of descriptor.extensions) {
                assert.strictEqual(extension, extension.toLowerCase());
                assert.isTrue(extension.startsWith("."));
            }
        }
    });

    it("finds a format from a file name's extension", () => {
        assert.deepEqual(
            formatsForExtension(".GRAPHML").map((descriptor) => descriptor.id),
            ["graphml"],
        );
        // Both XML formats claim ".xml", and a real ambiguity being answered with two entries is
        // the point: a drop target offers the reader both, and detection asks each format's own
        // content sniffer which of them the file is instead of a private branch comparing two
        // hard-coded namespace strings.
        assert.deepEqual(
            formatsForExtension(".xml").map((descriptor) => descriptor.id),
            ["graphml", "gexf", "xgmml"],
        );
        assert.deepEqual(formatsForExtension(".nope"), []);
    });

    it("publishes the options that decide how a CSV is read", () => {
        const csv = formatDescriptor("csv");
        const variant = csv?.options.find((option) => option.name === "variant");

        assert.deepEqual(
            csv?.options.map((option) => option.name),
            ["delimiter", "variant", "idColumn", "missing", "edgeSource", "edgeTarget"],
        );
        assert.strictEqual(variant?.type, "enum");
        assert.include(variant?.values?.map((choice) => choice.value) ?? [], "edge-list");
    });

    it("offers the endpoint options for every format, under one pair of names", () => {
        // They used to be `edgeSrcIdPath`/`edgeDstIdPath` for JSON, `sourceColumn`/`targetColumn`
        // for CSV, and absent for the other five -- so a reader could not name the endpoint
        // columns of a GraphML or a DOT file from a picker at all, even though the element could
        // perfectly well read them.
        for (const id of ["json", "csv", "graphml", "gexf", "gml", "dot", "pajek"]) {
            const names = formatDescriptor(id)?.options.map((option) => option.name) ?? [];
            assert.include(names, "edgeSource", `${id} lets a reader name the edge start field`);
            assert.include(names, "edgeTarget", `${id} lets a reader name the edge end field`);
        }
    });

    it("answers nothing for a format it does not know", () => {
        assert.isUndefined(formatDescriptor("no-such-format"));
    });

    it("refuses a deprecated unserved format name with the reason it is unserved", () => {
        // A built-in name with no reader stays in FormatId, so autocomplete offers it. A load that
        // names one must say why it cannot be read, not claim the name is unknown.
        for (const entry of UNSERVED_FORMAT_IDS) {
            const error = unknownFormat(entry.id);

            assert.strictEqual(error.code, "E_UNKNOWN_FORMAT");
            assert.include(error.message, entry.reason);
            assert.notInclude(error.message, "no format is named");
        }
    });
});

const paletteAnchors: readonly [string, readonly string[]][] = [
    ["viridis", VIRIDIS_COLORS],
    ["ylorbr", YLORBR_COLORS],
    ["plasma", PLASMA_COLORS],
    ["inferno", INFERNO_COLORS],
    ["blues", BLUES_COLORS],
    ["greens", GREENS_COLORS],
    ["oranges", ORANGES_COLORS],
    ["okabe-ito", OKABE_ITO_COLORS],
    ["tol-vibrant", TOL_VIBRANT_COLORS],
    ["tol-muted", TOL_MUTED_COLORS],
    ["pastel", PASTEL_COLORS],
    ["carbon", CARBON_COLORS],
    ["kelly", KELLY_COLORS],
    ["purple-green", PURPLE_GREEN_COLORS],
    ["blue-orange", BLUE_ORANGE_COLORS],
    ["red-blue", RED_BLUE_COLORS],
    ["blue-highlight", [BLUE_HIGHLIGHT.highlighted, BLUE_HIGHLIGHT.muted]],
    ["green-highlight", [GREEN_SUCCESS.highlighted, GREEN_SUCCESS.muted]],
    ["orange-highlight", [ORANGE_WARNING.highlighted, ORANGE_WARNING.muted]],
];

describe("palette catalogue", () => {
    it.each(paletteAnchors)("carries the element's own %s anchors, not a copy of them", (id, colors) => {
        assert.deepEqual(paletteDescriptor(id)?.colors, colors);
    });

    it("describes every palette the element defines, and nothing else", () => {
        assert.deepEqual(
            PALETTE_DESCRIPTORS.map((descriptor) => String(descriptor.id)),
            paletteAnchors.map(([id]) => id),
        );
    });

    it("gives every built-in palette name a descriptor", () => {
        const described = new Set(PALETTE_DESCRIPTORS.map((descriptor) => String(descriptor.id)));

        for (const id of KNOWN_PALETTE_IDS) {
            assert.deepEqual([id, described.has(id)], [id, true]);
        }
    });

    it("writes every anchor as a six-digit hex colour", () => {
        for (const descriptor of PALETTE_DESCRIPTORS) {
            for (const color of descriptor.colors) {
                assert.match(color, /^#[0-9a-fA-F]{6}$/u);
            }
        }
    });

    it("counts a categorical palette's capacity and leaves a ramp's open", () => {
        for (const descriptor of PALETTE_DESCRIPTORS) {
            if (descriptor.kind === "categorical") {
                assert.deepEqual([descriptor.id, descriptor.capacity], [descriptor.id, descriptor.colors.length]);
            } else {
                assert.deepEqual([descriptor.id, descriptor.capacity], [descriptor.id, null]);
            }
        }
    });

    it("claims colourblind safety only in the three named forms", () => {
        for (const descriptor of PALETTE_DESCRIPTORS) {
            for (const claim of descriptor.colorblindSafe) {
                assert.include(["deuteranopia", "protanopia", "tritanopia"], claim);
            }
        }

        assert.deepEqual(paletteDescriptor("red-blue")?.colorblindSafe, []);
        assert.deepEqual(paletteDescriptor("viridis")?.colorblindSafe, ["deuteranopia", "protanopia", "tritanopia"]);
    });

    it("offers the palettes of one kind to a picker that knows what it is encoding", () => {
        assert.deepEqual(
            palettesOfKind("diverging").map((descriptor) => descriptor.id),
            ["purple-green", "blue-orange", "red-blue"],
        );
    });

    it("puts every diverging palette's neutral color on its middle stop, so a midpoint paints neutral", () => {
        for (const descriptor of palettesOfKind("diverging")) {
            assert.strictEqual(descriptor.colors.length % 2, 1, `${descriptor.id} has an odd number of stops`);
            assert.strictEqual(descriptor.colors[(descriptor.colors.length - 1) / 2], "#f7f7f7", descriptor.id);
        }
    });

    it("answers nothing for a palette it does not know", () => {
        assert.isUndefined(paletteDescriptor("chartreuse"));
    });
});

describe("scale catalogue", () => {
    it("describes every scale a binding can name", () => {
        assert.deepEqual(
            SCALE_DESCRIPTORS.map((descriptor) => descriptor.name),
            ["linear", "log", "neglog10", "sqrt", "pow", "bins", "quantile", "ordinal", "passthrough", "index"],
        );
    });

    it("names each scale plainly as well as technically", () => {
        for (const descriptor of SCALE_DESCRIPTORS) {
            assert.isAbove(descriptor.plainName.length, 0);
            assert.notStrictEqual(descriptor.plainName, descriptor.name);
        }
    });

    it("separates the scales that need numbers from the scales that do not", () => {
        assert.deepEqual(
            scalesForDomain("categorical").map((descriptor) => descriptor.name),
            ["ordinal", "passthrough", "index"],
        );
        assert.lengthOf(scalesForDomain("numeric"), 7);
        assert.deepEqual(scalesForDomain("boolean"), []);
    });

    it("publishes the options each scale reads, with no name used twice", () => {
        for (const descriptor of SCALE_DESCRIPTORS) {
            const names = descriptor.options.map((option) => option.name);
            assert.deepEqual([descriptor.name, new Set(names).size], [descriptor.name, names.length]);
        }

        assert.deepEqual(
            scaleDescriptor("pow")?.options.map((option) => option.name),
            ["exponent", "reverse", "midpoint"],
        );
        assert.strictEqual(scaleDescriptor("quantile")?.options.find((option) => option.name === "bins")?.default, 4);
        assert.deepEqual(scaleDescriptor("passthrough")?.options, []);
    });

    it("answers nothing for a scale it does not know", () => {
        assert.isUndefined(scaleDescriptor("logit"));
    });
});
