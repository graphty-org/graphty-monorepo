/**
 * @file Version 1 files to version 2 (spec 9.1).
 *
 * Called by `project.open` only with `migrate: true`; each function returns
 * undefined for anything it does not migrate, and the file is then read as before. Pure: it reads
 * the file it is given, and what the open read beside it (its references read again, its
 * catalogs), never a session.
 *
 * Known gaps -- what the migration leaves out, because a version 1 file does not hold it or holds
 * it in a form that cannot be carried over truthfully:
 *
 * - Data. Each version 1 load is an embedded `derived` source of its own, holding the rows it
 *   supplied first, keyed by node id in the one space `source:reader`; rows no load supplied are
 *   the reader's `add` operations; its edits are already in its rows. What the version 1 open
 *   restores of each load (its key, record, provenance, facts, network record) and beside them
 *   goes in the source's `metadata` and `version1Sources` (spec 4.1.12). The ids are ULIDs derived
 *   from the file, so migrating one file twice writes the same ids. `kindIds`, `idPrefix` and
 *   `kind:` respellings stay in the key. The `edgeIdPath` known field and the weight, time and
 *   location known fields (codecs/roles.ts) become mapping roles where the rows hold the column;
 *   the whole `config.data` is carried as the data section's `dataSettings`, which an open applies
 *   as version 1 did. A `label` role is not written as a style layer. The section's node-link `graph`
 *   keeps the version 1 row order, which a migrated open restores, so rows the reader added
 *   before a load stay first. Drawn annotations go in `version1Sources`.
 * - Algorithm names. A run keeps the key version 1 wrote (`scc`); the version 2 read upgrades a
 *   former key or option name to the current one (spec 10.1 rule 2, `src/session/document2/algorithmNames.ts`).
 * - Runs. Every run becomes a view run record; a hand-started run keeps its id, a recipe-made one
 *   its namespace and name; its outputs go to results. A run started with no scope is written
 *   `"defaultScope": true`; one saved over the selection or the visible graph is written over the
 *   whole graph and `"replayable": false`, reported; a filter- or window-narrowed run is
 *   `"replayable": false`. `engine` lists only the file's
 *   generator, at its version, with no accelerator (a seeded run record carries it too); a caveat
 *   member version 1 lacks takes a stated default; `shape`, `measured` and `sample` are dropped.
 * - Sets. Every set goes to the view; an element-minted `set_<slug>` id becomes `set_` plus a ULID
 *   derived from it, and every `set` member naming it is rewritten.
 * - Visibility. Filter steps are written as the keep conditions they are; `windowRaw` is not written.
 * - Members. A member of a kind this migration does not read, a second member of one kind, an
 *   assets member with no style, a value label on a path that is neither `data.` nor `results.`,
 *   and `styleVersion` and `recipeVersion` are left out and reported `W_MEMBER_LEFT_OUT`.
 * - Style. Edges a version 1 `ids` selector named (session edge ids) bind to the link a version 1
 *   open numbered with that id; built-in palettes are not carried (that needs the catalog).
 * - Cameras. A saved view's camera is written as the neutral pose (spec 4.7 rule 2), with no
 *   `fov` when version 1 had none, and the state the file saved beside it as `cameraState`.
 * - Layer kind. A version 2 layer has no `kind` (spec 4.2 rule 1), so a layer an encoding or a
 *   highlight made opens as `custom`.
 * - Bare members. A version 1 notes, results, arrangement, view-state, sources or assets member
 *   alone has no data to bind to and is not migrated; neither is a version 1 notes, results or
 *   view section met inside a version 2 file. A version 1 recipe snapshot (`session.recipe()`)
 *   keeps only its style. A session member gives no recipe: opening restores the view.
 */

import { isCameraViewName } from "../../camera/names";
import { layoutAlias, layoutDescriptor, layoutIdForEngine, savedLayoutOptions } from "../../catalog/layouts";
import type { FilterStep } from "../../catalog/types";
import { isGraphtyError } from "../../errors/GraphtyError";
import { withParentIds } from "../parentIds";
import { withAddedDefaults } from "../project/addedSettings";
import { ELEMENT_VERSION } from "../runs/engine";
import { readRemovedChannels } from "../styles/channels";
import { rewriteOldPaths } from "../styles/fileStyles/oldLooks";
import { documentLayerIds } from "../styles/Layer";
import { renameRunInPath, v1Expression } from "../styles/predicate";
import { CONDITIONS_VERSION, conditionsOfSteps, readSavedConditions } from "../visibility/conditions";
import { assertVisibility } from "../visibility/filter";
import { assertSteps } from "../visibility/steps";
import { addedColumns, canonicalJson, READER } from "./codecs/dataRefs";
import { asName, PATH_MEMBERS, renameRuns, runsRead } from "./codecs/recipeCommands";
import { DERIVED_COLUMNS, NOT_SETTINGS, SETTINGS, WRITTEN_ONCE } from "./codecs/settings";
import { cameraJson } from "./codecs/viewParts";
import {
    decodeColumn,
    documentValue,
    isObject,
    keyText,
    migrateData,
    type MigratedData,
    objectsOf,
    ulidOf,
    type Version1Opened,
} from "./migrationParts";
import type { DocumentProblem, DocumentSection, EdgeRef, JsonObject, NodeRef } from "./types";

/** The version each section is migrated to. */
const VERSIONS: Readonly<Record<DocumentSection, number>> = {
    data: 2,
    style: 2,
    recipe: 2,
    settings: 1,
    results: 2,
    notes: 2,
    view: 1,
};

/** The sections in the order a full file writes them (types.ts `DOCUMENT_SECTIONS`). */
const ORDER: readonly DocumentSection[] = ["data", "style", "recipe", "settings", "results", "notes", "view"];

/** The members of a version 1 `graphty-document`, and the bare version 1 documents. */
const MEMBER_KINDS = new Set([
    "graphty-data",
    "graphty-session",
    "graphty-arrangement",
    "graphty-results",
    "graphty-style",
    "graphty-notes",
    "graphty-view-state",
    "graphty-assets",
    "graphty-sources",
    "graphty-recipe",
]);

/** A set id as the schema spells it: `set_` plus a ULID, under a recipe namespace or not. */
const SET_ID = /^set_([a-z][a-z0-9_]*\.)?[0-9A-HJKMNP-TV-Z]{26}$/;

/** A run namespace and name (common schema `namespace`, `runName`). */
const NAMESPACE = /^[a-z](?:[a-z0-9]|_(?!_))*$/;
const RUN_NAME = /^[a-z][a-z0-9_]*$/;

/** What every section builder reads. */
interface Context {
    readonly members: ReadonlyMap<string, JsonObject>;
    readonly generator: JsonObject;
    readonly data: MigratedData | undefined;
    /** Each version 1 run id's `derived` flag. */
    readonly derived: ReadonlyMap<string, boolean>;
    /** The session's sets, by id. */
    readonly sets: ReadonlyMap<string, JsonObject>;
    /** A version 1 set id's version 2 id (`set_` plus a ULID). */
    setId(id: string): string;
    readonly problems: DocumentProblem[];
    /** The type of an algorithm's option, from the opening session's catalog. */
    readonly optionType: NonNullable<Version1Opened["optionType"]>;
}

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

/**
 * A section's header members, in the order HEADER_MEMBERS gives, the empty ones left out.
 * @param section - The section.
 * @param context - For the generator.
 * @param own - The `id`, `name`, `description`, `dependencies`, `bindsTo` and `extensions`.
 * @returns The header.
 */
function header(section: DocumentSection, context: Context, own: JsonObject = {}): JsonObject {
    const kind = `graphty-${section}`;
    const version = VERSIONS[section];
    const pick = (...names: string[]): JsonObject =>
        Object.fromEntries(names.flatMap((name) => (own[name] === undefined ? [] : [[name, own[name]]])));
    return {
        $schema: `https://graphty.app/schema/documents/${kind}/v${String(version)}.json`,
        kind,
        version,
        ...pick("id", "name", "description"),
        generator: context.generator,
        ...pick("dependencies", "bindsTo", "extensions"),
    };
}

/**
 * The header members a version 1 style or recipe names itself with. Its `styleVersion` or
 * `recipeVersion` has no version 2 member: it is dropped and reported.
 * @param value - The version 1 document.
 * @param versionKey - `styleVersion` or `recipeVersion`.
 * @param kind - The version 1 member, for the report.
 * @param problems - Collects the dropped version.
 * @returns `id`, `name` and `description`, as present.
 */
function identityOf(value: JsonObject, versionKey: string, kind: string, problems: DocumentProblem[]): JsonObject {
    const text = (name: string): JsonObject =>
        typeof value[name] === "string" && value[name] !== "" ? { [name]: value[name] } : {};
    if (value[versionKey] !== undefined) {
        problems.push(leftOut(kind, `/${versionKey}`));
    }

    return {
        ...text("id"),
        ...text("name"),
        ...text("description"),
        ...(isObject(value.extensions) ? { extensions: value.extensions } : {}),
    };
}

/** A run id the schema takes (common `runId`). */
const RUN_ID = /^[A-Za-z0-9_:-]{1,128}$/;

/**
 * A run's id in a version 2 file, and a recipe-made run's namespace and name (spec 4.3 rule 1,
 * 4.5 rule 1), as the results codec spells them (codecs/results.ts `runNameOf`): an id holding
 * `__` that splits into a valid namespace and name is a recipe-made run's; any other id the
 * schema takes is a hand-started run's, kept as it is, with no namespace or name. An id the schema
 * rejects becomes a valid recipe-style one: the element's own runs under `session`, the reader's
 * under `reader`.
 * @param id - The version 1 run id.
 * @param derived - Whether the element minted it.
 * @returns The id, and the namespace and name of a recipe-style one.
 */
function runKey(id: string, derived: boolean): { id: string; namespace?: string; as?: string } {
    const at = id.indexOf("__");
    const [namespace, as] = at < 0 ? [derived ? "session" : "reader", id] : [id.slice(0, at), id.slice(at + 2)];
    const nsFits = namespace.length <= 32 && NAMESPACE.test(namespace) && !namespace.endsWith("_");
    const asFits = as.length <= 64 && RUN_NAME.test(as) && !as.includes("__");
    if (at >= 0 && nsFits && asFits) {
        return { id, namespace, as };
    }

    if (at < 0 && RUN_ID.test(id)) {
        return { id };
    }

    const name = { namespace: nsFits ? namespace : "reader", as: asFits ? as : asName(as) };
    return { id: `${name.namespace}__${name.as}`, ...name };
}

/**
 * The name a style layer reads a run by: a recipe-made run's `as`, else its id.
 * @param id - The version 1 run id.
 * @param derived - Whether the element minted it.
 * @returns The name.
 */
function runAs(id: string, derived: boolean): string {
    const key = runKey(id, derived);
    return key.as ?? key.id;
}

/**
 * The members naming a run in a version 2 record: a recipe-made run's `namespace` and `as`.
 * @param key - The run's key.
 * @param key.namespace - Its namespace, if recipe-made.
 * @param key.as - Its name, if recipe-made.
 * @returns The members.
 */
function namedRun(key: { namespace?: string; as?: string }): JsonObject {
    return key.namespace === undefined ? {} : { namespace: key.namespace, as: key.as };
}

/** The roots a version 2 path starts with (spec 4.8.1 rule 1). */
const PATH_ROOT = /^(data|results|graphty|_source)\./;

/** The members holding an algorithm's or a layout's own options, whose names are not path members. */
const OPTION_MEMBERS = new Set(["params", "options", "userData"]);

/**
 * A version 1 value with its paths written as version 2 writes them (spec 9.1): every expression
 * rewritten (`v1Expression`), and every rootless path member given `data.`, which version 1 read
 * as a column. A layer source's `by` (its parent holds `runId`, `template` or `plugin`) says what
 * made the layer and is no path; a text leaf's `reads: "id"` reads the node's id.
 * @param value - The value.
 * @param member - The member it is held under.
 * @returns A copy.
 */
function v1Paths<T>(value: T, member = ""): T {
    if (Array.isArray(value)) {
        return value.map((entry: unknown) => v1Paths(entry)) as T;
    }

    if (!isObject(value)) {
        return value;
    }

    const isSource = member === "source" || "runId" in value || "template" in value || "plugin" in value;
    return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => {
            if (OPTION_MEMBERS.has(key)) {
                return [key, entry];
            }

            if (typeof entry !== "string") {
                return [key, v1Paths(entry, key)];
            }

            if (key === "where") {
                return [key, v1Expression(entry)];
            }

            const path =
                PATH_MEMBERS.has(key) &&
                !PATH_ROOT.test(entry) &&
                !(key === "by" && isSource) &&
                !(key === "reads" && entry === "id");
            return [key, path ? `data.${entry}` : entry];
        }),
    ) as T;
}

/**
 * Node references for a list of version 1 node ids.
 * @param ids - The ids.
 * @param data - The data.
 * @returns The references.
 */
function nodeRefs(ids: unknown, data: MigratedData): NodeRef[] {
    return (Array.isArray(ids) ? (ids as unknown[]) : []).flatMap((id) => data.nodeRef(id) ?? []);
}

/**
 * A version 1 run's params with the options that name nodes (`node-id`, `node-set`) written as
 * element references, as a version 2 save writes them (spec 4.5 rule 1); a node with no reference
 * keeps its id, which the open then reports unbound.
 * @param algorithm - The run's algorithm.
 * @param params - The version 1 params.
 * @param context - The file.
 * @returns The params.
 */
function refParams(algorithm: unknown, params: JsonObject, context: Context): JsonObject {
    const { data } = context;
    if (data === undefined) {
        return params;
    }

    const ref = (id: unknown): unknown => data.nodeRef(id) ?? id;
    return Object.fromEntries<unknown>(
        Object.entries(params).map(([option, value]): [string, unknown] => {
            const type = context.optionType(String(algorithm), option);
            if (type === "node-id") {
                return [option, ref(value)];
            }

            return [option, type === "node-set" && Array.isArray(value) ? value.map((id) => ref(id)) : value];
        }),
    );
}

/**
 * The reference of a version 1 edge member (`{ source, target, id }` or `{ ..., ordinal }`).
 * @param member - The member.
 * @param data - The data.
 * @returns The reference, or undefined for an edge the data does not hold.
 */
function edgeMemberRef(member: unknown, data: MigratedData): EdgeRef | undefined {
    if (!isObject(member)) {
        return undefined;
    }

    const ordinal = typeof member.ordinal === "number" ? member.ordinal : undefined;
    return data.edgeBetween(member.source, member.target, member.id, ordinal);
}

// ---------------------------------------------------------------------------------------------
// What names elements (spec 4.2 rule 5, 5 rule 1)
// ---------------------------------------------------------------------------------------------

/**
 * Whether a scope names elements: listed nodes, an inline fixed or path set, or a set that does.
 * @param scope - The scope.
 * @param sets - The sets, by id.
 * @param seen - The sets already followed.
 * @returns True when it does.
 */
function scopeNames(scope: unknown, sets: ReadonlyMap<string, JsonObject>, seen: Set<string>): boolean {
    if (!isObject(scope)) {
        return false;
    }

    if (Array.isArray(scope.nodes)) {
        return true;
    }

    if (isObject(scope.define)) {
        return definitionNames(scope.define, sets, seen);
    }

    const set = typeof scope.set === "string" ? sets.get(scope.set) : undefined;
    if (set === undefined || seen.has(String(scope.set))) {
        return false;
    }

    seen.add(String(scope.set));
    return isObject(set.definition) && definitionNames(set.definition, sets, seen);
}

/**
 * Whether a set definition names elements: a fixed or path set, or a rule that does.
 * @param definition - The definition.
 * @param sets - The sets, by id.
 * @param seen - The sets already followed.
 * @returns True when it does.
 */
function definitionNames(definition: JsonObject, sets: ReadonlyMap<string, JsonObject>, seen: Set<string>): boolean {
    return definition.kind === "rule" ? ruleNames(definition.where, sets, seen) : true;
}

/**
 * Whether a rule tree has a leaf naming elements: a neighborhood, listed ids, a result item, or a
 * member of a scope that names elements.
 * @param rule - The rule tree, or an expression.
 * @param sets - The sets, by id.
 * @param seen - The sets already followed.
 * @returns True when it does.
 */
function ruleNames(rule: unknown, sets: ReadonlyMap<string, JsonObject>, seen: Set<string>): boolean {
    if (!isObject(rule)) {
        return false;
    }

    switch (rule.kind) {
        case "neighborhood":
        case "ids":
        case "item":
            return true;
        case "member":
            return scopeNames(rule.of, sets, seen);
        case "all":
        case "any":
            return objectsOf(rule.of).some((each) => ruleNames(each, sets, seen));
        case "not":
            return ruleNames(rule.of, sets, seen);
        default:
            return false;
    }
}

/**
 * Whether a style layer names elements and belongs in the view.
 * @param layer - The version 1 layer.
 * @param sets - The sets, by id.
 * @returns True when it does.
 */
function layerNames(layer: JsonObject, sets: ReadonlyMap<string, JsonObject>): boolean {
    const selector = isObject(layer.selector) ? layer.selector : {};
    switch (selector.match) {
        case "ids":
            return true;
        case "member":
            return scopeNames(selector.of, sets, new Set());
        case "rule":
            return ruleNames(selector.where, sets, new Set());
        default:
            return false;
    }
}

/**
 * A scope or rule leaf's listed nodes as element references.
 * @param scope - The scope.
 * @param data - The data.
 * @returns The scope, its node ids as references.
 */
function boundScope(scope: unknown, data: MigratedData): unknown {
    if (!isObject(scope)) {
        return scope;
    }

    if (Array.isArray(scope.nodes)) {
        return { nodes: nodeRefs(scope.nodes, data) };
    }

    if (isObject(scope.define) && scope.define.kind !== "rule") {
        return { nodes: nodeRefs(scope.define.nodes, data) };
    }

    return scope;
}

/**
 * A rule tree with the ids its leaves name written as element references (a bound rule tree).
 * @param rule - The rule tree.
 * @param data - The data.
 * @returns The rule tree.
 */
function boundRule(rule: unknown, data: MigratedData): unknown {
    if (!isObject(rule)) {
        return rule;
    }

    switch (rule.kind) {
        case "neighborhood":
            return { ...rule, seeds: nodeRefs(rule.seeds, data) };
        case "member":
            return { ...rule, of: boundScope(rule.of, data) };
        case "all":
        case "any":
            return {
                ...rule,
                of: (Array.isArray(rule.of) ? (rule.of as unknown[]) : []).map((each) => boundRule(each, data)),
            };
        case "not":
            return { ...rule, of: boundRule(rule.of, data) };
        default:
            return rule;
    }
}

// ---------------------------------------------------------------------------------------------
// style (spec 4.2) and the view's layers (4.7)
// ---------------------------------------------------------------------------------------------

/** The members of a version 2 palette (common schema `palette`). */
const PALETTE_MEMBERS = ["id", "plainName", "kind", "colors", "capacity", "colorblindSafe"];

/** The members of a version 2 asset (common schema `asset`). */
const ASSET_MEMBERS = [
    "id",
    "sha256",
    "format",
    "main",
    "source",
    "stored",
    "plainName",
    "skipped",
    "defaults",
    "files",
];

/**
 * An object's listed members, in that order.
 * @param value - The object.
 * @param names - The members to keep.
 * @returns The copy.
 */
function pick(value: JsonObject, names: readonly string[]): JsonObject {
    return Object.fromEntries(names.flatMap((name) => (value[name] === undefined ? [] : [[name, value[name]]])));
}

/**
 * Every `set` member in a value holding a version 1 set id, written as the set's version 2 id.
 * @param value - The value.
 * @param context - The file.
 * @returns A copy.
 */
function renameSets<T>(value: T, context: Context): T {
    if (Array.isArray(value)) {
        return value.map((entry: unknown) => renameSets(entry, context)) as T;
    }

    if (!isObject(value)) {
        return value;
    }

    return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [
            key,
            key === "set" && typeof entry === "string" ? context.setId(entry) : renameSets(entry, context),
        ]),
    ) as T;
}

/**
 * A layer without its `source` when the reader made it: an absent source means no run, template or
 * plugin made it.
 * @param layer - The layer.
 * @returns The layer, or a copy without its source.
 */
function withoutReaderSource(layer: JsonObject): JsonObject {
    const byReader = isObject(layer.source) && layer.source.by === "user";
    return byReader ? Object.fromEntries(Object.entries(layer).filter(([key]) => key !== "source")) : layer;
}

/**
 * A version 1 style document, split: the layers that name no element into a style section, the
 * others into the view's `layers` with element references; every layer's id into `order`,
 * bottom first, and no layer keeps a `kind`.
 * @param style - The version 1 style document.
 * @param context - The file.
 * @returns The style section, the view's layers and the order.
 */
function migrateStyle(
    style: JsonObject,
    context: Context,
): { section: JsonObject; viewLayers: JsonObject[]; order: string[] } {
    const { data, sets, problems } = context;
    const asName = (id: string): string => runAs(id, context.derived.get(id) ?? false);
    const asRunId = (id: string): string => runKey(id, context.derived.get(id) ?? false).id;
    const layers: JsonObject[] = [];
    const viewLayers: JsonObject[] = [];
    const order: string[] = [];
    const results = new Set<string>();
    // A layer that read an older load's looks reads the columns they are carried into.
    const paths = data?.lookPaths ?? new Map<string, string>();
    const read1 = objectsOf(style.layers);
    // Each layer keeps the id a version 1 open gives it: its saved id (beside it in `ids`), else
    // one minted from its name.
    const ids = documentLayerIds(
        read1.map((layer) => layer.name),
        Array.isArray(style.ids) ? style.ids : read1.map((layer) => layer.id),
        new Set(),
    );
    read1.forEach((read, at) => {
        const layer = v1Paths(rewriteOldPaths(currentChannels(read, `/layers/${String(at)}`, problems), paths));
        const id = ids[at];
        const { id: _id, name, kind, fileStyle: _fileStyle, ...withSource } = layer;
        const rest = withoutReaderSource(withSource);
        // A layer reading a run sits in view's layers: no recipe step makes a project's runs (spec 5 rule 5).
        const named =
            layerNames(layer, sets) ||
            (data !== undefined &&
                (runsRead([layer.selector, layer.encode]).length > 0 ||
                    (isObject(layer.source) && typeof layer.source.runId === "string")));
        const rename = named ? asRunId : asName;
        const source = isObject(rest.source) && typeof rest.source.runId === "string" ? rest.source : undefined;
        const v2: JsonObject = renameSets(
            {
                id,
                name: typeof name === "string" ? name : "",
                ...renameRuns(rest, rename),
                ...(source === undefined
                    ? {}
                    : {
                          // Version 2 has no layer kind; a version 1 highlight keeps its rule (the
                          // next highlight replaces it) as its source's `exclusive`.
                          source: {
                              ...source,
                              ...(isObject(source.params)
                                  ? { params: refParams(source.algorithm, source.params, context) }
                                  : {}),
                              runId: rename(String(source.runId)),
                              ...(kind === "highlight" && source.by === "run" ? { exclusive: true } : {}),
                          },
                      }),
            },
            context,
        );
        if (!named) {
            runsRead([v2.selector, v2.encode]).forEach((run) => results.add(run));

            layers.push(v2);
            order.push(id);
            return;
        }

        if (data === undefined) {
            problems.push({
                code: "W_ELEMENT_NAMING_LEFT_OUT",
                params: { section: "style", pointer: `/layers/${String(at)}` },
            });
            return;
        }

        viewLayers.push({ ...v2, selector: boundSelector(v2.selector, data) });
        order.push(id);
    });

    const session = context.members.get("graphty-session");
    const valueLabels = objectsOf(session?.valueLabels).flatMap((label, at) => {
        const { path, value } = label;
        const plain = typeof value === "string" || typeof value === "number" || typeof value === "boolean";
        if (typeof path !== "string" || typeof label.label !== "string" || !plain) {
            problems.push(leftOut("graphty-session", `/valueLabels/${String(at)}`));
            return [];
        }

        if (path.startsWith("data.")) {
            return [{ path, value, label: label.label }];
        }

        if (path.startsWith("results.")) {
            return [{ path: renameRunInPath(path, asName), value, label: label.label }];
        }

        problems.push(leftOut("graphty-session", `/valueLabels/${String(at)}`));
        return [];
    });
    const palettes = objectsOf(style.palettes).map((palette) => pick(palette, PALETTE_MEMBERS));
    const labelLooks = objectsOf(style.labelLooks).filter((look) => typeof look.id === "string");
    // The palettes a person saved in the project (`styles.savePalette`), as version 1 kept them.
    const savedPalettes = objectsOf(style.savedPalettes);
    // The fonts a person uploaded (`session.fonts`), their faces carried as version 1 kept them.
    const fonts = objectsOf(style.fonts);
    const tree = Array.isArray(style.tree) ? treeOf(style.tree, ids, new Set(layers.map((layer) => layer.id))) : [];
    // A view layer's eye rides on the layer itself (the tree names only the style section's layers),
    // and so does its row's place: the folder holding it, its place there, its pin and its lock. A
    // folder the file gave no id cannot be named, and is reported.
    // When the tree holds every view layer, each takes its place from it, and the tree alone orders
    // the stack (no `order`, which would move the style section's rows out of their folders).
    const viewRows = viewRowsOf(Array.isArray(style.tree) ? style.tree : [], ids, "/tree");
    const whole = viewRows.length > 0 && viewLayers.every((layer) => viewRows.some((each) => each.id === layer.id));
    viewRows.forEach((placed) => {
        const { id, row, pointer, folder, index } = placed;
        const layer = viewLayers.find((each) => each.id === id);
        if (layer === undefined) {
            return;
        }

        if (row.hidden === true) {
            layer.hidden = true;
        }

        if (folder === null) {
            problems.push(leftOut("graphty-style", pointer));
        }

        const pin = row.pin === "top" || row.pin === "bottom" ? row.pin : undefined;
        if (whole || typeof folder === "string" || pin !== undefined || row.locked === true) {
            layer.place = {
                ...(typeof folder === "string" ? { folder } : {}),
                ...(whole || typeof folder === "string" ? { index } : {}),
                ...(pin === undefined ? {} : { pin }),
                ...(row.locked === true ? { locked: true } : {}),
            };
        }
    });
    const shaders = objectsOf(style.shaders).flatMap((shader) =>
        typeof shader.id === "string" && typeof shader.text === "string" ? [{ id: shader.id, text: shader.text }] : [],
    );
    const assets = objectsOf(context.members.get("graphty-assets")?.assets).flatMap((asset) =>
        typeof asset.id === "string" && typeof asset.sha256 === "string" ? [pick(asset, ASSET_MEMBERS)] : [],
    );
    const identity = identityOf(style, "styleVersion", "graphty-style", problems);
    const section = {
        ...header("style", context, {
            ...identity,
            ...(results.size === 0 ? {} : { dependencies: { results: [...results] } }),
        }),
        layers,
        ...(style.defaultLookInLayers === true ? { defaultLookInLayers: true } : {}),
        ...(palettes.length === 0 ? {} : { palettes }),
        ...(labelLooks.length === 0 ? {} : { labelLooks }),
        ...(shaders.length === 0 ? {} : { shaders }),
        ...(fonts.length === 0 ? {} : { fonts }),
        ...(tree.length === 0 ? {} : { tree }),
        ...(valueLabels.length === 0 ? {} : { valueLabels }),
        ...(assets.length === 0 ? {} : { assets }),
        ...(savedPalettes.length === 0 ? {} : { savedPalettes }),
    };
    return { section, viewLayers, order: whole ? [] : order };
}

/**
 * A version 1 style tree as version 2 writes it: each layer row naming its layer by id instead of
 * by place. The tree names only the style section's layers (spec 4.2 rule 7); a layer row of a
 * layer the view carries is left out, as a version 2 save leaves it out.
 * @param rows - The version 1 rows, bottom first.
 * @param ids - Each version 1 layer's id, by place.
 * @param styleIds - The ids of the layers the style section holds.
 * @returns The rows.
 */
function treeOf(rows: readonly unknown[], ids: readonly string[], styleIds: ReadonlySet<unknown>): JsonObject[] {
    return objectsOf(rows).flatMap((row): JsonObject[] => {
        const flags = pick(row, ["pin", "locked", "hidden"]);
        if (typeof row.layer === "number") {
            const id = ids[row.layer];
            return id !== undefined && styleIds.has(id) ? [{ layer: id, ...flags }] : [];
        }

        return typeof row.folder === "string"
            ? [
                  {
                      folder: row.folder,
                      ...(typeof row.id === "string" ? { id: row.id } : {}),
                      children: treeOf(Array.isArray(row.children) ? row.children : [], ids, styleIds),
                      ...flags,
                  },
              ]
            : [];
    });
}

/**
 * Every layer row of a version 1 style tree, with its layer's id, its pointer, the id of the folder
 * holding it (null for a folder with no id, undefined at the top level) and its place among its
 * siblings, bottom first.
 * @param rows - The rows.
 * @param ids - Each version 1 layer's id, by place.
 * @param pointer - Where the rows are.
 * @param folder - The folder holding them.
 * @returns The layer rows.
 */
function viewRowsOf(
    rows: readonly unknown[],
    ids: readonly string[],
    pointer: string,
    folder?: string | null,
): { id: string | undefined; row: JsonObject; pointer: string; folder: string | null | undefined; index: number }[] {
    return rows.flatMap((row, index) => {
        if (!isObject(row)) {
            return [];
        }

        const here = `${pointer}/${String(index)}`;
        if (typeof row.layer === "number") {
            return [{ id: ids[row.layer], row, pointer: here, folder, index }];
        }

        const own = typeof row.id === "string" ? row.id : null;
        return Array.isArray(row.children) ? viewRowsOf(row.children, ids, `${here}/children`, own) : [];
    });
}

/**
 * A view layer's selector, the ids it names written as element references.
 * @param selector - The selector.
 * @param data - The data.
 * @returns The selector.
 */
function boundSelector(selector: unknown, data: MigratedData): unknown {
    if (!isObject(selector)) {
        return selector;
    }

    switch (selector.match) {
        case "ids": {
            // Version 1 names a layer's edges by session edge id, bound to the edge its open gave that id.
            const edges = Array.isArray(selector.edges)
                ? (selector.edges as unknown[]).flatMap((id) => data.edgeOfId(id) ?? [])
                : [];
            return {
                match: "ids",
                ...(Array.isArray(selector.nodes) || edges.length === 0
                    ? { nodes: nodeRefs(selector.nodes, data) }
                    : {}),
                ...(edges.length === 0 ? {} : { edges }),
            };
        }
        case "member":
            return { ...selector, of: boundScope(selector.of, data) };
        case "rule":
            return { ...selector, where: boundRule(selector.where, data) };
        default:
            return selector;
    }
}

// ---------------------------------------------------------------------------------------------
// Sets and runs: the view (4.7)
// ---------------------------------------------------------------------------------------------

/**
 * Every set, as the view holds it: `{ id, name, definition }`, its node and edge members as
 * element references, rule sets included whatever their rule names.
 * @param context - The file.
 * @param data - The data.
 * @returns The view sets.
 */
function migrateSets(context: Context, data: MigratedData): JsonObject[] {
    return [...context.sets].map(([id, set]) => {
        const definition = isObject(set.definition) ? set.definition : {};
        const reading = typeof definition.reading === "string" ? definition.reading : "induced";
        return {
            id: context.setId(id),
            name: typeof set.name === "string" ? set.name : "",
            definition: renameSets(definitionOf(v1Paths(definition), data, reading), context),
        };
    });
}

/**
 * A set definition with its members written as element references.
 * @param definition - Its version 1 definition.
 * @param data - The data.
 * @param reading - Its edge reading.
 * @returns The definition.
 */
function definitionOf(definition: JsonObject, data: MigratedData, reading: string): JsonObject {
    const edges = Array.isArray(definition.edges) ? (definition.edges as unknown[]) : undefined;
    switch (definition.kind) {
        case "fixed":
            return {
                kind: "fixed",
                nodes: nodeRefs(definition.nodes, data),
                ...(edges === undefined ? {} : { edges: edges.flatMap((edge) => edgeMemberRef(edge, data) ?? []) }),
                reading: reading === "listed" ? "listed" : "induced",
            };
        case "path":
            return {
                kind: "path",
                nodes: nodeRefs(definition.nodes, data),
                ...(edges === undefined
                    ? {}
                    : {
                          edges: edges.map((edge) => {
                              if (Array.isArray(edge)) {
                                  return edge.flatMap((each) => edgeMemberRef(each, data) ?? []);
                              }

                              return edge === null ? null : (edgeMemberRef(edge, data) ?? null);
                          }),
                      }),
                ...(typeof definition.directed === "boolean" ? { directed: definition.directed } : {}),
            };
        default:
            return { kind: "rule", where: boundRule(definition.where, data), reading };
    }
}

/**
 * The version 1 runs as the view's run records (spec 4.7 `runs`), in the order made. A run over
 * the selection or the visible graph, or narrowed by a filter or a time window, cannot be replayed
 * exactly: it is written with `"replayable": false`, over the whole graph when its scope has no
 * version 2 form, and that is reported.
 * @param runs - The version 1 runs.
 * @param context - The file.
 * @param data - The data.
 * @returns The run records.
 */
function migrateRuns(runs: readonly JsonObject[], context: Context, data: MigratedData): JsonObject[] {
    return runs.map((run, at) => {
        const key = runKey(String(run.id), run.derived === true);
        const caveats = isObject(run.caveats) ? run.caveats : {};
        const bare = run.scope === "selection" || run.scope === "visible";
        const narrowed = bare || caveats.filterScope === true || caveats.windowScope === true;
        // A bare keyword with its `live` is carried there, and computed under it again.
        if (bare && !isObject(run.live)) {
            context.problems.push(leftOut("graphty-results", `/runs/${String(at)}/scope`));
        }

        const seed = Number.isInteger(run.seed) ? run.seed : caveats.seed;
        const scope =
            run.scope === undefined || bare ? "graph" : renameSets(boundScope(v1Paths(run.scope), data), context);
        return {
            id: key.id,
            ...namedRun(key),
            ...(typeof run.name === "string" ? { name: run.name } : {}),
            algorithm: run.algorithm,
            ...(isObject(run.params) && Object.keys(run.params).length > 0
                ? { params: refParams(run.algorithm, run.params, context) }
                : {}),
            ...(Number.isInteger(seed) && (seed as number) >= 0 ? { seed, engine: engineOf(context) } : {}),
            scope,
            // Started with no scope: over the session's default run scope, as its version 1 open runs it.
            ...(run.scope === undefined ? { defaultScope: true } : {}),
            ...(run.derived === true ? { derived: true } : {}),
            // With its `live`, it is computed again under what it ran under.
            ...(narrowed && !isObject(run.live) ? { replayable: false } : {}),
            ...liveMembersOf(run, bare, context, data),
        };
    });
}

/**
 * A version 1 run's `live` (with the bare keyword it was started over) or `ranOn`, as its run
 * record carries them, so the open computes it under what it ran under (spec 4.7 rule 5).
 * @param run - The version 1 run.
 * @param bare - Whether its scope is a bare `"selection"` or `"visible"`.
 * @param context - The file.
 * @param data - The data.
 * @returns The members.
 */
function liveMembersOf(run: JsonObject, bare: boolean, context: Context, data: MigratedData): JsonObject {
    if (isObject(run.live)) {
        return { live: { ...liveOf(run.live, context, data), ...(bare ? { scope: run.scope } : {}) } };
    }

    return isObject(run.ranOn) ? { ranOn: pick(run.ranOn, ["nodes", "edges"]) } : {};
}

/**
 * A version 1 run's `live` as a run record's: the filter, window and conditions in force and the
 * selection, over element references.
 * @param live - The version 1 `live`.
 * @param context - The file.
 * @param data - The data.
 * @returns The record's `live`.
 */
function liveOf(live: JsonObject, context: Context, data: MigratedData): JsonObject {
    return {
        // Its conditions are a bare list, as the session member's are not.
        ...(isObject(live.visible)
            ? {
                  visible: visibilityOf(
                      { ...live.visible, conditions: { version: CONDITIONS_VERSION, list: live.visible.conditions } },
                      context,
                      data,
                  ),
              }
            : {}),
        ...(Array.isArray(live.selection) ? { selection: nodeRefs(live.selection, data) } : {}),
    };
}

// ---------------------------------------------------------------------------------------------
// results (4.5)
// ---------------------------------------------------------------------------------------------

/**
 * One version 1 output table as columns over element references.
 * @param columns - The version 1 columns.
 * @param refs - Each row's reference, or undefined for a row to leave out.
 * @returns The output.
 */
function outputOf(columns: unknown, refs: readonly (NodeRef | EdgeRef | undefined)[]): JsonObject {
    const decoded = Object.entries(isObject(columns) ? columns : {}).flatMap(([name, column]) => {
        const values = decodeColumn(column, refs.length);
        return values === undefined ? [] : [[name, values] as const];
    });
    const rows = refs.flatMap((ref, at) =>
        ref !== undefined && decoded.some(([, values]) => values[at] !== null && values[at] !== undefined) ? [at] : [],
    );
    return {
        refs: rows.map((at) => refs[at]),
        columns: Object.fromEntries(
            decoded.map(([name, values]) => [name, rows.map((at) => documentValue(values[at]))]),
        ),
    };
}

/**
 * A version 1 run's fields as version 2 writes them.
 * @param fields - The version 1 fields.
 * @returns The fields with a name, a node, edge or graph kind, and a type.
 */
function fieldsOf(fields: unknown): JsonObject[] {
    return objectsOf(fields).flatMap((field) =>
        typeof field.name === "string" &&
        typeof field.type === "string" &&
        ["node", "edge", "graph"].includes(String(field.kind))
            ? [{ name: field.name, kind: field.kind, type: field.type }]
            : [],
    );
}

/** What a version 1 caveat record may lack that version 2 requires, and the value it takes. */
const CAVEAT_DEFAULTS: JsonObject = {
    exact: false,
    direction: "unknown",
    precision: "f64",
    method: "unknown",
    facts: [],
};

/**
 * A version 1 run's caveats as version 2 writes them: without `notes`, `partialReason`, `seed` and
 * `accelerator` (the run's own `seed` and `engine` hold them), a
 * required member it lacks at its default.
 * @param caveats - The version 1 caveats.
 * @returns The caveats.
 */
function caveatsOf(caveats: JsonObject): JsonObject {
    const { notes: _notes, partialReason: _reason, seed: _seed, accelerator: _accelerator, ...rest } = caveats;
    return { ...CAVEAT_DEFAULTS, ...rest };
}

/**
 * The engine of a migrated record (spec 4.5 rule 6): only the package that saved the file, at its
 * version. A version 1 file records no other package's version, nor the accelerator or the method,
 * and a version is never written that nothing read.
 * @param context - The file.
 * @returns The engine.
 */
function engineOf(context: Context): JsonObject {
    const { name, version } = context.generator;
    return { packages: { [name === "graphty-element" ? "@graphty/graphty-element" : String(name)]: String(version) } };
}

/**
 * One version 1 run as a results entry.
 * @param run - The version 1 run.
 * @param context - The file.
 * @param data - The data.
 * @param edgeRefs - The file's edges, by position.
 * @returns The entry.
 */
function resultEntry(
    run: JsonObject,
    context: Context,
    data: MigratedData,
    edgeRefs: readonly (EdgeRef | undefined)[],
): JsonObject {
    const key = runKey(String(run.id), run.derived === true);
    const nodes = isObject(run.nodes) ? run.nodes : {};
    const caveats = isObject(run.caveats) ? run.caveats : {};
    const seed = Number.isInteger(caveats.seed) ? caveats.seed : null;
    return {
        ...namedRun(key),
        algorithm: run.algorithm,
        ...(isObject(run.params) ? { params: refParams(run.algorithm, run.params, context) } : {}),
        engine: engineOf(context),
        seed,
        ...(typeof run.durationMs === "number" && run.durationMs >= 0 ? { durationMs: run.durationMs } : {}),
        bindsTo: data.binding,
        fields: fieldsOf(run.fields),
        caveats: caveatsOf(caveats),
        ...(isObject(run.graph) ? { graph: run.graph } : {}),
        nodes: outputOf(nodes.columns, nodeRefs(nodes.ids, data)),
        edges: outputOf(isObject(run.edges) ? run.edges.columns : {}, edgeRefs),
    };
}

/**
 * The layout record (spec 4.5 `layout`): the layout in force and the positions the arrangement
 * holds for the nodes that are not pinned.
 * @param context - The file.
 * @param data - The data.
 * @param positions - The arrangement's positions.
 * @returns The record, or undefined when the file names no layout or holds no position.
 */
function layoutRecord(context: Context, data: MigratedData, positions: readonly Placed[]): JsonObject | undefined {
    const layout = layoutOf(context.members.get("graphty-session"), context);
    const free = positions.filter((each) => !each.pinned);
    if (layout === undefined || free.length === 0) {
        return undefined;
    }

    return {
        ...layout,
        seed: null,
        bindsTo: data.binding,
        nodes: {
            refs: free.map((each) => each.node),
            columns: { x: free.map((each) => each.x), y: free.map((each) => each.y), z: free.map((each) => each.z) },
        },
    };
}

/**
 * The results section: each version 1 run's record and outputs, keyed by run id, and the layout
 * record.
 * @param runs - The version 1 runs.
 * @param context - The file.
 * @param data - The data.
 * @param layout - The layout record, if any.
 * @returns The section, or undefined when there is nothing to hold.
 */
function migrateResults(
    runs: readonly JsonObject[],
    context: Context,
    data: MigratedData,
    layout: JsonObject | undefined,
): JsonObject | undefined {
    if (runs.length === 0 && layout === undefined) {
        return undefined;
    }

    const links = context.members.get("graphty-data");
    const graph = isObject(links?.graph) ? links.graph : {};
    const edgeCount = Array.isArray(graph.links) ? graph.links.length : 0;
    const edgeRefs = Array.from({ length: edgeCount }, (_, at) => data.edgeAt(at));
    const out: JsonObject = {};
    for (const run of runs) {
        out[runKey(String(run.id), run.derived === true).id] = resultEntry(run, context, data, edgeRefs);
    }

    return {
        ...header("results", context, { bindsTo: { data: data.dataId } }),
        runs: out,
        ...(layout === undefined ? {} : { layout }),
    };
}

// ---------------------------------------------------------------------------------------------
// notes (4.6)
// ---------------------------------------------------------------------------------------------

/**
 * A version 1 note target as a version 2 one. A target that cannot be bound is kept under a kind
 * no reader knows, so it reads unsupported and is written back (spec 4.6).
 * @param target - The version 1 target.
 * @param data - The data.
 * @param context - The file.
 * @returns The target.
 */
function noteTarget(target: JsonObject, data: MigratedData, context: Context): JsonObject {
    const runId = (id: unknown): string => runKey(String(id), context.derived.get(String(id)) ?? false).id;
    if (target.node !== undefined) {
        const node = data.nodeRef(target.node);
        return node === undefined ? { "version-1": target } : { node };
    }

    if (isObject(target.edge)) {
        const edge = edgeMemberRef(target.edge, data);
        return edge === undefined ? { "version-1": target } : { edge };
    }

    if (target.result !== undefined) {
        return { result: runId(target.result) };
    }

    if (isObject(target.item) && isObject(target.item.key)) {
        return { item: { result: runId(target.item.run ?? target.item.result), key: target.item.key } };
    }

    return renameSets(target, context);
}

/**
 * The notes section: version 1 notes, their targets as element references and run ids.
 * @param notes - The version 1 notes document.
 * @param context - The file.
 * @param data - The data.
 * @returns The section.
 */
function migrateNotes(notes: JsonObject, context: Context, data: MigratedData): JsonObject {
    return {
        ...header("notes", context, { bindsTo: { data: data.dataId } }),
        notes: objectsOf(notes.notes).map((note) => ({
            ...note,
            targets: objectsOf(note.targets).map((target) => noteTarget(target, data, context)),
            ...(Array.isArray(note.cites)
                ? {
                      cites: objectsOf(note.cites).map((cite) => {
                          const id = String(cite.run ?? cite.result);
                          return { result: runKey(id, context.derived.get(id) ?? false).id };
                      }),
                  }
                : {}),
        })),
    };
}

// ---------------------------------------------------------------------------------------------
// settings (4.4) and view (4.7) from the session member
// ---------------------------------------------------------------------------------------------

/** Each settings name (spec 4.4 rule 1), by the version 1 config path it is read from. */
const NAME_OF: ReadonlyMap<string, string> = new Map(SETTINGS.map(([name, path]) => [path, name]));

/**
 * What a migration could not carry over, for a caller to tell the reader before the version 2
 * file replaces the version 1 one.
 * @param kind - The version 1 member.
 * @param pointer - Where in it.
 * @returns The problem.
 */
function leftOut(kind: string, pointer: string): DocumentProblem {
    return { code: "W_MEMBER_LEFT_OUT", params: { kind, pointer } };
}

/**
 * A version 1 layer with each channel an earlier build saved (a renamed or removed one) read as the
 * channels that draw its look today; one with no reading is left out and reported.
 * @param layer - The layer as the file holds it.
 * @param pointer - Its pointer in the style member.
 * @param problems - Collects each channel left out.
 * @returns The layer naming only current channels.
 */
function currentChannels(layer: JsonObject, pointer: string, problems: DocumentProblem[]): JsonObject {
    const read = readRemovedChannels(layer);
    for (const channel of read.dropped) {
        const part = isObject(layer.encode) && channel in layer.encode ? "encode" : "set";
        problems.push(leftOut("graphty-style", `${pointer}/${part}/${channel}`));
    }

    return read.spec;
}

/** The timeline playback members (spec 4.4). */
const PLAYBACK_MEMBERS = ["mode", "step", "missing", "timeZone", "ageFade", "results"];

/**
 * A value with every `"ghosted"` state (a state selector or a rule leaf) reading `"outsideWindow"`.
 * @param value - The value.
 * @returns It rewritten.
 */
function ghostedOutside(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map((each) => ghostedOutside(each));
    }

    if (!isObject(value)) {
        return value;
    }

    const out = Object.fromEntries(Object.entries(value).map(([key, each]) => [key, ghostedOutside(each)]));
    const leaf = (out.match === "state" || out.kind === "state") && out.state === "ghosted";
    return leaf ? { ...out, state: "outsideWindow" } : out;
}

/**
 * Whether a session member is of a timed file saved before what lies outside the time window had
 * a state of its own: no `outsideByLayers` mark, a time field, and a playback or a window saved
 * (a file saved with the timeline off holds neither, and its `"ghosted"` meant a held condition).
 * @param session - The session member.
 * @returns True when it is.
 */
function savedBeforeOutsideWindow(session: JsonObject): boolean {
    const visibility = isObject(session.visibility) ? session.visibility : {};
    const played =
        (visibility.playback !== undefined && visibility.playback !== null) ||
        (visibility.window !== undefined && visibility.window !== null && visibility.windowRaw !== true);
    const config = isObject(session.config) ? session.config : {};
    const known = isObject(config.data) && isObject(config.data.knownFields) ? config.data.knownFields : {};
    const timed = typeof known.nodeTimePath === "string" || typeof known.edgeTimePath === "string";
    return visibility.outsideByLayers !== true && played && timed;
}

/** A style member the migration made for a file that had none. */
const ADDED_STYLES = new WeakSet<JsonObject>();

/**
 * Mark a style member as one the migration made.
 * @param style - The member.
 * @returns It.
 */
function addedStyle(style: JsonObject): JsonObject {
    ADDED_STYLES.add(style);
    return style;
}

/**
 * Whether the file itself held a style member.
 * @param members - The members by kind.
 * @returns True when it did.
 */
function ownStyle(members: ReadonlyMap<string, JsonObject>): boolean {
    const style = members.get("graphty-style");
    return style !== undefined && !ADDED_STYLES.has(style);
}

/**
 * The members of a timed file saved before what lies outside the time window had a state of its
 * own ({@link savedBeforeOutsideWindow}), brought up to date as the version 1 reader did before it
 * was removed. Its layers and
 * rule sets reading `"ghosted"` meant what lay outside the window and read `"outsideWindow"`; the
 * playback's `outside` (hidden unless `"ghost"`) is written to the enabled layers selecting that
 * state, or to a new layer for a kind none selects, as `time.setSettings` writes it.
 * @param members - The members by kind.
 * @returns The members, changed when the file needs it.
 */
function outsideWindowMembers(members: ReadonlyMap<string, JsonObject>): ReadonlyMap<string, JsonObject> {
    const session = members.get("graphty-session");
    if (session === undefined || !savedBeforeOutsideWindow(session)) {
        return members;
    }

    // A file with no style member opened with no layers, then gained the new ones.
    const style = members.get("graphty-style") ?? { version: 1, layers: [] };

    const { playback } = session.visibility as JsonObject;
    const drawn = isObject(playback) && playback.outside === "ghost";
    const layers = objectsOf(style.layers).map((layer): JsonObject => ({
        ...layer,
        selector: ghostedOutside(layer.selector),
    }));
    let added = 0;
    for (const target of ["node", "edge"] as const) {
        const visible = `${target}.visible`;
        const own = layers.filter(
            (layer) =>
                layer.enabled !== false &&
                layer.target === target &&
                isObject(layer.selector) &&
                layer.selector.match === "state" &&
                layer.selector.state === "outsideWindow",
        );
        if (own.length === 0) {
            added += 1;
            layers.push({
                // As the session names a new layer of that name.
                id: `outside-the-time-window_${String(added)}`,
                name: "Outside the time window",
                target,
                selector: { match: "state", state: "outsideWindow" },
                set: { [visible]: drawn },
            });
        }

        for (const layer of own) {
            layer.set = { ...(isObject(layer.set) ? layer.set : {}), [visible]: drawn };
        }
    }

    const sets = objectsOf(session.sets).map((set) => ({ ...set, definition: ghostedOutside(set.definition) }));
    const updated = members.has("graphty-style") ? { ...style, layers } : addedStyle({ ...style, layers });
    return new Map([...members, ["graphty-style", updated], ["graphty-session", { ...session, sets }]]);
}

/**
 * The settings section: the session's config under the settings names (spec 4.4 rule 1), and the
 * timeline playback. No `data.` key is a setting: the known fields the data's mapping carries are
 * left out quietly, the rest reported, as is any other config value the table has no name for.
 * @param session - The session member.
 * @param context - The file.
 * @returns The section.
 */
function migrateSettings(session: JsonObject, context: Context): JsonObject {
    const settings: JsonObject = {};
    const flatten = (prefix: string, value: unknown): void => {
        const name = NAME_OF.get(prefix);
        if (value === undefined) {
            return;
        } else if (name !== undefined) {
            settings[name] = value;
        } else if (isObject(value)) {
            for (const [key, entry] of Object.entries(value)) {
                flatten(`${prefix}.${key}`, entry);
            }
        } else if (prefix.startsWith("data.")) {
            // The data section carries every one as the file saved it (`dataSettings`).
            if (context.data === undefined) {
                context.problems.push(leftOut("graphty-session", `/config/${prefix.replaceAll(".", "/")}`));
            }
        } else {
            context.problems.push(leftOut("graphty-session", `/config/${prefix.replaceAll(".", "/")}`));
        }
    };
    // Read as a version 1 open reads them: a setting an older file left out at its default is
    // that default's value then.
    for (const [key, value] of Object.entries(withAddedDefaults(session.config))) {
        if (!NOT_SETTINGS.has(key)) {
            flatten(key, value);
        }
    }

    // A background shader named by anything but an id is dropped and reported, as a version 1 open
    // does, and the rest of the background opens (one named by an id the session cannot read is
    // dropped by the settings' open).
    const background = isObject(settings.background) ? settings.background : undefined;
    if (isObject(background?.shader) && !["undefined", "string"].includes(typeof background.shader.id)) {
        const { shader, ...rest } = background;
        settings.background = rest;
        context.problems.push({
            code: "shader.unknown",
            params: { slice: "config", channel: "background", shader: JSON.stringify(shader.id) },
        });
    }

    const visibility = isObject(session.visibility) ? session.visibility : {};
    // A timed file saved before the outside-window state is brought up to date as `time.setSettings`
    // does on its version 1 open, which writes the playback (empty when none was saved) too.
    const older = savedBeforeOutsideWindow(session);
    let playback = isObject(visibility.playback) ? pick(visibility.playback, PLAYBACK_MEMBERS) : undefined;
    if (playback === undefined && older) {
        playback = {};
    }
    // What version 1 saved of the two things a project gets once: the Timeline Hidden row counts as
    // written as the file says, else when it has a style member; the starting cameras only when it
    // says so.
    const writtenOnce = {
        timelineHiddenAdded:
            typeof session.timelineHiddenAdded === "boolean" ? session.timelineHiddenAdded : ownStyle(context.members),
        startingCamerasWritten: session.startingCamerasWritten === true,
        ...(context.members.has("graphty-style") && !ownStyle(context.members) ? { noStyle: true } : {}),
    };
    return {
        ...header("settings", context),
        settings,
        ...(playback === undefined ? {} : { playback }),
        [WRITTEN_ONCE]: writtenOnce,
    };
}

/**
 * A version 1 layout as a version 2 layout record (spec 5 rule 9): an engine name or a deprecated
 * name in `id` is read as the arrangement it draws, the engine goes in `drawnBy`, and the options
 * the arrangement does not list go with it. Nothing is resolved: the record carries what version 1
 * held. A layout naming no engine writes no `drawnBy` and keeps every option.
 * @param id - Version 1's `id`.
 * @param engine - Version 1's `engine`, if any.
 * @param options - Version 1's `options`, if any.
 * @returns `{ id, options?, drawnBy? }`.
 */
function layoutFromVersion1(id: string, engine: unknown, options: unknown): JsonObject {
    const alias = layoutAlias(id);
    const arrangement = alias?.id ?? (layoutDescriptor(id) === undefined ? (layoutIdForEngine(id) ?? id) : id);
    const drawnEngine =
        typeof engine === "string" && engine !== "" ? engine : (alias?.engine ?? (arrangement === id ? undefined : id));
    const given = isObject(options) ? options : {};
    if (drawnEngine === undefined) {
        return { id: arrangement, ...(Object.keys(given).length === 0 ? {} : { options: given }) };
    }

    const saved = new Set(savedLayoutOptions(arrangement));
    const own: JsonObject = {};
    const engines: JsonObject = {};
    for (const [key, value] of Object.entries(given)) {
        (saved.has(key) ? own : engines)[key] = value;
    }

    return {
        id: arrangement,
        ...(Object.keys(own).length === 0 ? {} : { options: own }),
        drawnBy: { engine: drawnEngine, ...(Object.keys(engines).length === 0 ? {} : { options: engines }) },
    };
}

/**
 * The layout in force, as view's layout record: version 1's `{ id, engine, options, dimension }`
 * as 5 rule 9 writes it, and `engine` the release that saved the file (spec 4.5 rule 6).
 * @param session - The session member, if any.
 * @param context - The file.
 * @returns The layout record, or undefined for none.
 */
function layoutOf(session: JsonObject | undefined, context: Context): JsonObject | undefined {
    const layout = isObject(session?.layout) ? session.layout : undefined;
    if (layout === undefined || typeof layout.id !== "string" || layout.id === "") {
        return undefined;
    }

    return {
        ...layoutFromVersion1(layout.id, layout.engine, layout.options),
        dimension: layout.dimension === "2d" || layout.dimension === 2 ? 2 : 3,
        engine: engineOf(context),
    };
}

/** A placed node of the arrangement member. */
interface Placed {
    readonly node: NodeRef;
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly pinned: boolean;
}

/**
 * Whether the arrangement member's ids and columns read, as its version 1 open needs to restore it.
 * @param arrangement - The arrangement member.
 * @returns True when every column decodes for every id.
 */
function arrangementReads(arrangement: JsonObject | undefined): boolean {
    if (arrangement === undefined || !Array.isArray(arrangement.ids)) {
        return false;
    }

    const count = arrangement.ids.length;
    return ["x", "y", "z"].every((axis) => decodeColumn(arrangement[axis], count) !== undefined);
}

/**
 * The arrangement member, reported as a version 1 open reports one it cannot restore.
 * @param members - The members by kind.
 * @param context - The file.
 * @returns The member, if any.
 */
function checkedArrangement(members: ReadonlyMap<string, JsonObject>, context: Context): JsonObject | undefined {
    const arrangement = members.get("graphty-arrangement");
    if (arrangement !== undefined && !arrangementReads(arrangement)) {
        context.problems.push({ code: "E_BAD_DOCUMENT", params: { slice: "arrangement" } });
    }

    return arrangement;
}

/**
 * The placed nodes of the arrangement member: positions decoded from base64 into plain numbers.
 * @param arrangement - The arrangement member.
 * @param data - The data.
 * @returns The placed nodes.
 */
function placedOf(arrangement: JsonObject | undefined, data: MigratedData): Placed[] {
    if (arrangement === undefined || !Array.isArray(arrangement.ids)) {
        return [];
    }

    const ids = arrangement.ids as unknown[];
    const [xs, ys, zs] = ["x", "y", "z"].map((axis) => decodeColumn(arrangement[axis], ids.length));
    const pins = new Set(
        (Array.isArray(arrangement.pins) ? (arrangement.pins as unknown[]) : []).map((pin) => keyText(pin)),
    );
    if (xs === undefined || ys === undefined || zs === undefined) {
        return [];
    }

    return ids.flatMap((id, at) => {
        const node = data.nodeRef(id);
        const [x, y, z] = [xs[at], ys[at], zs[at]];
        return node === undefined || typeof x !== "number" || typeof y !== "number" || typeof z !== "number"
            ? []
            : [{ node, x, y, z, pinned: pins.has(keyText(id)) }];
    });
}

/**
 * The view's visibility (spec 4.7): the filter in force, the time window (no `raw`), `showContext`,
 * every condition as one plain list and the hidden nodes, with element references. Filter steps
 * are written as the keep conditions they are.
 * @param visibility - The session member's visibility.
 * @param context - The file.
 * @param data - The data.
 * @returns The visibility.
 */
function visibilityOf(visibility: JsonObject, context: Context, data: MigratedData): JsonObject {
    const conditions = conditionsOf(visibility, context).map((condition) =>
        renameSets({ ...condition, rule: boundRule(v1Paths(condition.rule), data) }, context),
    );

    const window =
        isObject(visibility.window) && typeof visibility.window.attribute === "string"
            ? v1Paths((({ raw: _raw, ...rest }) => rest)(visibility.window))
            : undefined;
    const hidden = nodeRefs(visibility.hidden, data);
    return {
        filter: filterOf(v1Paths(visibility.filter), context, data),
        ...(window === undefined ? {} : { window }),
        ...(typeof visibility.showContext === "boolean" ? { showContext: visibility.showContext } : {}),
        ...(conditions.length === 0 ? {} : { conditions }),
        ...(hidden.length === 0 ? {} : { hidden }),
    };
}

/**
 * The conditions of a version 1 visibility, as a version 1 open reads them
 * (`readSavedConditions`): the saved conditions when it can read them all, else its filter steps
 * as keep conditions with the select conditions it could read. A steps list is the keep and
 * exclude conditions, so the conditions carry it whole.
 * @param visibility - The session member's visibility.
 * @param context - The file; collects what the conditions reader reports.
 * @returns The conditions, as plain objects.
 */
function conditionsOf(visibility: JsonObject, context: Context): JsonObject[] {
    const steps = objectsOf(visibility.steps) as unknown as FilterStep[];
    const read = readSavedConditions(
        visibility.conditions,
        steps,
        (rule) => rule,
        (rule) => {
            assertVisibility(rule, null);
        },
        Array.isArray(visibility.steps),
    );
    context.problems.push(...read.problems);
    if (read.conditions !== null) {
        return read.conditions as unknown as JsonObject[];
    }

    try {
        assertSteps(visibility.steps ?? []);
        return conditionsOfSteps(steps, []) as unknown as JsonObject[];
    } catch (error) {
        // Refused whole, reported as a version 1 open's `setSteps` refusal is.
        context.problems.push(
            isGraphtyError(error)
                ? { code: error.code, params: { slice: "visibility" } }
                : leftOut("graphty-session", "/visibility/steps"),
        );
        return [];
    }
}

/**
 * A version 1 filter in force (spec 4.7 rule 4): one expression leaf on nodes or edges as
 * graph.filter's `{ on, where }`; any other filter as its bound rule tree, as a rule set holds it.
 * @param filter - The version 1 filter.
 * @param context - The file.
 * @param data - The data.
 * @returns The filter, or null.
 */
function filterOf(filter: unknown, context: Context, data: MigratedData): JsonObject | null {
    if (!isObject(filter)) {
        return null;
    }

    if ((filter.kind === "expression" || filter.kind === "edges") && typeof filter.where === "string") {
        return { on: filter.kind === "edges" ? "edges" : "nodes", where: filter.where };
    }

    return renameSets(boundRule(filter, data), context) as JsonObject;
}

/**
 * Version 1's selection as element references: nodes by id, edges by position in the file.
 * @param selection - The version 1 selection.
 * @param data - The data.
 * @returns The selection.
 */
function selectionOf(selection: JsonObject, data: MigratedData): JsonObject {
    const edgeAt = (position: unknown): EdgeRef[] => {
        const ref = typeof position === "number" ? data.edgeAt(position) : undefined;
        return ref === undefined ? [] : [ref];
    };
    return {
        nodes: nodeRefs(selection.nodes, data),
        edges: (Array.isArray(selection.edges) ? (selection.edges as unknown[]) : []).flatMap((edge) => edgeAt(edge)),
    };
}

/**
 * Version 1's hidden table columns (`node:<name>`, `edge:<name>`) as `ColumnRef`s.
 * @param session - The session member, if any.
 * @returns The columns.
 */
function hiddenColumnsOf(session: JsonObject | undefined): JsonObject[] {
    const columns =
        isObject(session?.columns) && Array.isArray(session.columns.hidden)
            ? (session.columns.hidden as unknown[])
            : [];
    return columns.flatMap((column) => {
        const at = typeof column === "string" ? column.indexOf(":") : -1;
        const kind = typeof column === "string" ? column.slice(0, at) : "";
        return (kind === "node" || kind === "edge") && at > 0 ? [{ kind, name: (column as string).slice(at + 1) }] : [];
    });
}

/**
 * Version 1's edges added to a collapsed node, each on the collapse its ends stand in for, the
 * latest of them: an end standing in for a group (version 1's `group:<groupBy>=<group>` node) is
 * named by its collapse, the other by its node reference, and the edge is reader-added under a
 * ULID derived from it. One whose ends stand in for no collapse is reported.
 * @param added - Version 1's `added`.
 * @param collapses - The collapses, in order.
 * @param context - The file.
 * @returns The edges, by collapse index.
 */
function groupEdgesOf(added: unknown, collapses: readonly JsonObject[], context: Context): JsonObject[][] {
    const edges = collapses.map((): JsonObject[] => []);
    const standIns = new Map(
        collapses.map((collapse, at) => [`group:${String(collapse.groupBy)}=${String(collapse.group)}`, at]),
    );
    for (const [n, record] of objectsOf(added).entries()) {
        const { source, target, ...columns } = record;
        const ends = [source, target].map((id) => standIns.get(String(id)));
        const at = Math.max(...ends.map((each) => each ?? -1));
        const end = (id: unknown, held: number | undefined): unknown =>
            held === undefined
                ? context.data?.nodeRef(id)
                : { groupBy: collapses[held].groupBy, group: collapses[held].group };
        const from = end(source, ends[0]);
        const to = end(target, ends[1]);
        if (at < 0 || from === undefined || to === undefined) {
            context.problems.push(leftOut("graphty-session", `/groups/added/${String(n)}`));
            continue;
        }

        const key = ulidOf(`groups-added\u0000${String(n)}\u0000${canonicalJson(record)}`);
        edges[at].push({ edge: { load: READER, key }, from, to, ...addedColumns(columns) });
    }

    return edges;
}

/**
 * Version 1's collapsed groups (the session member's `groups`, version 1) as view's `groups`: the
 * data member already holds the graph expanded. Edges added to a collapsed node go on the
 * collapse their ends stand in for.
 * @param session - The session member, if any.
 * @param context - The file.
 * @returns The collapses, in order.
 */
function groupsOf(session: JsonObject | undefined, context: Context): JsonObject[] {
    const groups = isObject(session?.groups) && session.groups.version === 1 ? session.groups : undefined;
    const collapses = objectsOf(groups?.collapsed).flatMap(({ groupBy, group, position, pinned }) =>
        typeof groupBy === "string" && ["string", "number", "boolean"].includes(typeof group)
            ? [
                  {
                      groupBy,
                      group,
                      ...(isObject(position) ? { position } : {}),
                      ...(pinned === true ? { pinned } : {}),
                  },
              ]
            : [],
    );
    const edges = groupEdgesOf(groups?.added, collapses, context);
    return collapses.map((collapse, at) => (edges[at].length === 0 ? collapse : { ...collapse, edges: edges[at] }));
}

/**
 * The view section: saved views, the selection, the pinned nodes, every set, the visibility,
 * hidden columns, the layer order, the layers that name elements, every run and the layout.
 * @param context - The file.
 * @param data - The data.
 * @param parts - What the style, sets, runs and arrangement placed here.
 * @param parts.layers - The layers that name elements.
 * @param parts.order - Every layer id, bottom first.
 * @param parts.sets - The sets.
 * @param parts.runs - The run records.
 * @param parts.placed - The arrangement's placed nodes.
 * @returns The section.
 */
function migrateView(
    context: Context,
    data: MigratedData,
    parts: { layers: JsonObject[]; order: string[]; sets: JsonObject[]; runs: JsonObject[]; placed: Placed[] },
): JsonObject {
    const session = context.members.get("graphty-session");
    const config = isObject(session?.config) ? session.config : undefined;
    const viewState = context.members.get("graphty-view-state");
    const selection = isObject(viewState?.selection) ? viewState.selection : undefined;
    const views = savedViewsOf(session, context, data);
    const pinned = parts.placed
        .filter((each) => each.pinned)
        .map((each) => ({ node: each.node, position: { x: each.x, y: each.y, z: each.z } }));
    const hiddenColumns = hiddenColumnsOf(session);
    const groups = groupsOf(session, context);
    const layout = layoutOf(session, context);
    const tours = toursOf(session, context);
    const derived = derivedColumnsOf(session, context);
    // Each member in its written order; an empty list or an absent value is not written.
    const members: JsonObject = {
        views,
        tours,
        selection: selection === undefined ? undefined : selectionOf(selection, data),
        pinned,
        groups,
        sets: parts.sets,
        visibility: isObject(session?.visibility) ? visibilityOf(session.visibility, context, data) : undefined,
        viewRotation: config?.viewRotation,
        framing: config?.framing,
        hiddenColumns,
        order: parts.order,
        layers: parts.layers,
        runs: parts.runs,
        layout,
        [DERIVED_COLUMNS]: derived,
    };
    return {
        ...header("view", context, { bindsTo: { data: data.dataId } }),
        ...Object.fromEntries(
            Object.entries(members).filter(
                ([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0),
            ),
        ),
        // A file whose arrangement reads restores its pins, none among them, as its version 1 open does.
        ...(arrangementReads(context.members.get("graphty-arrangement")) ? { pinned } : {}),
    };
}

/**
 * The computed columns a version 1 session kept (`derived`, version 1), as its open adds them back;
 * a field of another version is left out and reported, as a version 1 open skips it.
 * @param session - The session member, if any.
 * @param context - The file.
 * @returns The columns.
 */
function derivedColumnsOf(session: JsonObject | undefined, context: Context): JsonObject[] {
    const derived = session?.derived;
    if (!isObject(derived)) {
        return [];
    }

    if (derived.version !== 1) {
        context.problems.push({
            code: "E_UNSUPPORTED_VERSION",
            params: { slice: "graph", found: derived.version as number },
        });
        return [];
    }

    return objectsOf(derived.columns);
}

/**
 * A version 1 saved view's positions, each node by its reference and null for one nothing placed.
 * @param positions - The view's `positions`.
 * @param data - The data.
 * @returns The positions, or undefined when the member is malformed.
 */
function viewPositionsOf(positions: unknown, data: MigratedData): JsonObject | undefined {
    if (!isObject(positions) || !Array.isArray(positions.order) || !Array.isArray(positions.xyz)) {
        return undefined;
    }

    const xyz = positions.xyz as unknown[];
    const order: NodeRef[] = [];
    const at: unknown[] = [];
    (positions.order as unknown[]).forEach((id, n) => {
        const ref = data.nodeRef(id);
        if (ref !== undefined) {
            order.push(ref);
            at.push(...xyz.slice(n * 3, n * 3 + 3).map((value) => (typeof value === "number" ? value : null)));
        }
    });
    return { order, xyz: at };
}

/**
 * What a version 1 saved view keeps beside its camera, as a version 1 open restores it: its key,
 * its filters and layers (element leaves as references), its hidden nodes, positions and legend.
 * @param view - The view.
 * @param context - The file.
 * @param data - The data.
 * @returns The members.
 */
function viewPartsOf(view: JsonObject, context: Context, data: MigratedData): JsonObject {
    const positions = viewPositionsOf(view.positions, data);
    const filters = objectsOf(view.filters).map((condition) =>
        renameSets({ ...condition, rule: boundRule(v1Paths(condition.rule), data) }, context),
    );
    const layers = isObject(view.layers)
        ? {
              ...view.layers,
              layers: objectsOf(view.layers.layers).map((layer) => {
                  const read = v1Paths(layer);
                  return renameSets({ ...read, selector: boundSelector(read.selector, data) }, context);
              }),
          }
        : undefined;
    return {
        ...(typeof view.key === "string" && view.key !== "" ? { key: view.key } : {}),
        ...(Array.isArray(view.filters) ? { filters } : {}),
        ...(layers === undefined ? {} : { layers }),
        ...(Array.isArray(view.hidden) ? { hidden: nodeRefs(view.hidden, data) } : {}),
        ...(positions === undefined ? {} : { positions }),
        ...(typeof view.legend === "boolean" ? { legend: view.legend } : {}),
    };
}

/**
 * The saved views, each camera as the neutral pose (spec 4.7 rule 2) with the camera state the
 * version 1 file saved beside it, and what each keeps beside its camera.
 * @param session - The session member, if any.
 * @param context - The file.
 * @param data - The data.
 * @returns The views.
 */
function savedViewsOf(session: JsonObject | undefined, context: Context, data: MigratedData): JsonObject[] {
    return objectsOf(session?.views).flatMap((view) => {
        const name = typeof view.name === "string" ? view.name : "";
        const state = isObject(view.camera) ? view.camera : undefined;
        const camera = state === undefined ? undefined : cameraJson(state);
        const follows = typeof view.follows === "string" ? view.follows : undefined;
        // As a version 1 open: a follows this element knows, else the camera state saved (an older
        // one with no pose a reader could apply among them), else the view is reported and skipped.
        if (state === undefined && (follows === undefined || !isCameraViewName(follows))) {
            context.problems.push({
                code: follows === undefined ? "E_BAD_DOCUMENT" : "E_UNKNOWN_CAMERA",
                params: { slice: "views", id: name },
            });
            return [];
        }

        return [
            {
                name,
                ...(camera === undefined ? {} : { camera }),
                ...(state === undefined ? {} : { cameraState: state }),
                ...(follows === undefined ? {} : { follows }),
                ...viewPartsOf(view, context, data),
            },
        ];
    });
}

/**
 * The tours as version 1's `tours` field (version 1) lists them, each `{ name, ...tour }`; a field
 * of another version is left out and reported, as a version 1 open skips it.
 * @param session - The session member, if any.
 * @param context - The file.
 * @returns The tours.
 */
function toursOf(session: JsonObject | undefined, context: Context): JsonObject[] {
    if (!isObject(session?.tours)) {
        return [];
    }

    if (session.tours.version !== 1) {
        context.problems.push({
            code: "E_UNSUPPORTED_VERSION",
            params: { slice: "tours", found: session.tours.version as number },
        });
        return [];
    }

    return objectsOf(session.tours.list);
}

/**
 * A version 1 recipe document as a recipe section: recipe.md's commands, with `id` as `id`, and
 * every `algo.run` writing `style`. `recipeVersion` is dropped and reported. The snapshot
 * `session.recipe()` wrote holds no commands and gives none.
 * @param recipe - The version 1 recipe.
 * @param context - The file.
 * @returns The section, or undefined for a snapshot.
 */
function migrateRecipe1(recipe: JsonObject, context: Context): JsonObject | undefined {
    if (!Array.isArray(recipe.commands)) {
        return undefined;
    }

    const commands = objectsOf(recipe.commands).map((read) => {
        const command = v1Paths(read);
        if (command.op === "algo.run") {
            return { ...command, style: command.style ?? true };
        }

        if (command.op === "layout.set") {
            // Version 2 names the arrangement in `id` and the engine only as provenance (spec 5 rule 9).
            const { dimension, description } = command;
            return {
                op: command.op,
                ...(description === undefined ? {} : { description }),
                ...layoutFromVersion1(
                    typeof command.id === "string" ? command.id : "",
                    command.engine,
                    command.options,
                ),
                dimension: dimension === 2 || dimension === "2d" ? 2 : 3,
            };
        }

        return command;
    });
    return {
        ...header("recipe", context, identityOf(recipe, "recipeVersion", "graphty-recipe", context.problems)),
        ...(typeof recipe.namespace === "string" ? { namespace: recipe.namespace } : {}),
        commands,
    };
}

// ---------------------------------------------------------------------------------------------
// The file
// ---------------------------------------------------------------------------------------------

/**
 * The members of a version 1 file by kind: the nine-member document's, a bare member, or the
 * kind-less style graphty-element 2.x wrote.
 * @param value - The parsed file.
 * @returns The members, or undefined for anything else.
 */
function membersOf(value: JsonObject): Map<string, JsonObject> | undefined {
    if (value.kind === "graphty-document" && value.version === 1 && Array.isArray(value.members)) {
        return readMembers(objectsOf(value.members));
    }

    if (
        typeof value.kind === "string" &&
        MEMBER_KINDS.has(value.kind) &&
        (value.version === 1 || value.kind === "graphty-sources")
    ) {
        return new Map([[value.kind, value]]);
    }

    return value.kind === undefined && value.version === 1 && Array.isArray(value.layers)
        ? new Map([["graphty-style", value]])
        : undefined;
}

/** The member kinds a version 1 document may repeat, each applied in turn by its version 1 open. */
const REPEATED_KINDS: ReadonlySet<string> = new Set(["graphty-style", "graphty-notes"]);

/** The repeated members each merged member stands for, in file order. */
const MERGED = new WeakMap<JsonObject, readonly JsonObject[]>();

/**
 * Two members of a kind a version 1 open applied one after the other, as one: each list the
 * second holds (layers, rows, shaders, palettes, label looks, notes) after the first's, every other
 * member the first's.
 * @param first - The member read so far.
 * @param next - The later member.
 * @returns The two as one.
 */
function mergedMember(first: JsonObject, next: JsonObject): JsonObject {
    const merged: JsonObject = { ...next, ...first };
    for (const [name, list] of Object.entries(next)) {
        if (Array.isArray(list)) {
            merged[name] = [...(Array.isArray(first[name]) ? (first[name] as unknown[]) : []), ...(list as unknown[])];
        }
    }

    return merged;
}

/**
 * The members a version 1 document's open reads, by kind: the first member of each kind of a
 * version it reads, as the version 1 reader takes it; every style and notes member, which that
 * reader applied in turn, as one.
 * @param list - The document's members.
 * @returns The members by kind.
 */
function readMembers(list: readonly JsonObject[]): Map<string, JsonObject> {
    const members = new Map<string, JsonObject>();
    for (const member of list) {
        const read = member.version === 1 || (member.kind === "graphty-sources" && member.version === 2);
        if (typeof member.kind !== "string" || !read) {
            continue;
        }

        const first = members.get(member.kind);
        if (first === undefined) {
            members.set(member.kind, member);
        } else if (REPEATED_KINDS.has(member.kind)) {
            const merged = mergedMember(first, member);
            MERGED.set(merged, [...(MERGED.get(first) ?? [first]), member]);
            members.set(member.kind, merged);
        }
    }

    return members;
}

/**
 * The members of a version 1 document no section carries: one of a kind this migration does not
 * read (an extension's), a second member of a kind, and an assets member with no style beside it.
 * @param value - The parsed file.
 * @param members - The members migrated, by kind.
 * @returns One problem per member left out.
 */
function membersLeftOut(value: JsonObject, members: ReadonlyMap<string, JsonObject>): DocumentProblem[] {
    const out: DocumentProblem[] = [];
    if (Array.isArray(value.members)) {
        (value.members as unknown[]).forEach((member, at) => {
            const kind = isObject(member) && typeof member.kind === "string" ? member.kind : "";
            const taken = members.get(kind);
            const read =
                taken === member || (taken !== undefined && (MERGED.get(taken) ?? []).includes(member as JsonObject));
            if (!MEMBER_KINDS.has(kind) || !read) {
                out.push(leftOut(kind, `/members/${String(at)}`));
            }
        });
    }

    if (members.has("graphty-assets") && !members.has("graphty-style")) {
        out.push(leftOut("graphty-assets", ""));
    }

    return out;
}

/**
 * The software that wrote the file, for every section's `generator`: the version 1 file's own, or
 * this graphty-element when it names none.
 * @param value - The parsed file.
 * @returns The generator.
 */
function generatorOf(value: JsonObject): JsonObject {
    const { generator } = value;
    return isObject(generator) && typeof generator.name === "string" && typeof generator.version === "string"
        ? { name: generator.name, version: generator.version }
        : { name: "graphty-element", version: ELEMENT_VERSION };
}

/**
 * What every member's migration reads about the file.
 * @param members - The members by kind.
 * @param generator - The generator.
 * @param data - The migrated data, when the file has any.
 * @param runs - The version 1 runs.
 * @param problems - Collects what could not be carried over.
 * @param opened - What a session's open read beside the file, for its catalog.
 * @returns The context.
 */
function contextOf(
    members: ReadonlyMap<string, JsonObject>,
    generator: JsonObject,
    data: Context["data"],
    runs: readonly JsonObject[],
    problems: DocumentProblem[],
    opened?: Version1Opened,
): Context {
    const session = members.get("graphty-session");
    return {
        members,
        generator,
        data,
        derived: new Map(runs.map((run) => [String(run.id), run.derived === true])),
        sets: new Map(objectsOf(session?.sets).flatMap((set) => (typeof set.id === "string" ? [[set.id, set]] : []))),
        setId: (id) => {
            const minted = ulidOf(`set\u0000${id}`);
            return SET_ID.test(id) ? id : `set_${minted}`;
        },
        problems,
        optionType: opened?.optionType ?? (() => undefined),
    };
}

/**
 * The looks an older session kept outside its data, with no data to carry them into: version 2
 * holds them as the load's own columns (migrateData), so they are left out and reported.
 * @param session - The `graphty-session` member, if any.
 * @returns The reports.
 */
function looksWithoutData(session: JsonObject | undefined): DocumentProblem[] {
    return ["fileStyles", "styleValues"]
        .filter((member) => session?.[member] !== undefined)
        .map((member) => leftOut("graphty-session", `/${member}`));
}

/**
 * Every section a version 1 file's members give.
 * @param members - The members by kind.
 * @param generator - The generator.
 * @param problems - Collects what could not be carried over.
 * @param opened - What a session's open read beside the file, if a session opens it.
 * @returns The sections, in file order.
 */
function sectionsOf(
    members: ReadonlyMap<string, JsonObject>,
    generator: JsonObject,
    problems: DocumentProblem[],
    opened?: Version1Opened,
): Partial<Record<DocumentSection, JsonObject>> {
    const session = members.get("graphty-session");
    const dataMember = members.get("graphty-data");
    const data =
        dataMember === undefined
            ? undefined
            : migrateData({
                  data: withParentIds(dataMember),
                  session,
                  sources: members.get("graphty-sources"),
                  generator,
                  problems,
                  ...(opened === undefined ? {} : { opened }),
              });
    const runs = objectsOf(members.get("graphty-results")?.runs);
    const context = contextOf(members, generator, data, runs, problems, opened);

    const sections: Partial<Record<DocumentSection, JsonObject>> = {};
    if (data !== undefined) {
        sections.data = data.section;
    }

    const style = members.get("graphty-style");
    const styled = style === undefined ? undefined : migrateStyle(style, context);
    sections.style = styled?.section;

    // Opening restores the session: every set, run and the layout go to the view, never to a
    // recipe, which applies only to new data. Only a version 1 recipe document becomes one.
    const recipe1 = members.get("graphty-recipe");
    sections.recipe = recipe1 === undefined ? undefined : migrateRecipe1(recipe1, context);
    if (recipe1 !== undefined && sections.style === undefined && isObject(recipe1.styles)) {
        sections.style = migrateStyle(recipe1.styles, context).section;
    }

    sections.settings = session === undefined ? undefined : migrateSettings(session, context);
    if (data !== undefined) {
        const placed = placedOf(checkedArrangement(members, context), data);
        sections.results = migrateResults(runs, context, data, layoutRecord(context, data, placed));
        const notes = members.get("graphty-notes");
        sections.notes = notes === undefined ? undefined : migrateNotes(notes, context, data);
        const viewed = ["graphty-session", "graphty-arrangement", "graphty-view-state"].some((kind) =>
            members.has(kind),
        );
        sections.view = viewed
            ? migrateView(context, data, {
                  layers: styled?.viewLayers ?? [],
                  order: styled?.order ?? [],
                  sets: migrateSets(context, data),
                  runs: migrateRuns(runs, context, data),
                  placed,
              })
            : undefined;
    }

    if (data === undefined) {
        problems.push(...looksWithoutData(session));
    }

    return sections;
}

/**
 * A version 1 file as a version 2 full file: the nine-member `graphty-document` version 1, a bare
 * version 1 member, or the kind-less style graphty-element 2.x wrote.
 * @param value - The parsed file.
 * @param problems - Collects `W_SECTION_UPGRADED` and what could not be carried over.
 * @param opened - What a session's open read beside the file (its references read again, its
 *     catalogs); without it the file is read alone.
 * @returns The version 2 full file, or undefined to read the file as before.
 */
export function migrateDocument1(
    value: JsonObject,
    problems: DocumentProblem[],
    opened?: Version1Opened,
): JsonObject | undefined {
    const members = membersOf(value);
    if (members === undefined) {
        return undefined;
    }

    const found: DocumentProblem[] = [...membersLeftOut(value, members)];
    const sections = sectionsOf(outsideWindowMembers(members), generatorOf(value), found, opened);
    const written = ORDER.filter((section) => sections[section] !== undefined);
    if (written.length === 0) {
        return undefined;
    }

    problems.push(
        ...written.map((section): DocumentProblem => ({
            code: "W_SECTION_UPGRADED",
            params: { section, from: 1, to: VERSIONS[section] },
        })),
        ...found,
    );
    const session = members.get("graphty-session");
    return {
        $schema: "https://graphty.app/schema/documents/graphty-document/v2.json",
        kind: "graphty-document",
        version: 2,
        ...(typeof session?.id === "string" && session.id !== "" ? { id: session.id } : {}),
        ...(typeof value.name === "string" ? { name: value.name } : {}),
        generator: generatorOf(value),
        sections: Object.fromEntries(written.map((section) => [section, sections[section]])),
        ...(isObject(value.extensions) && value.kind === "graphty-document" ? { extensions: value.extensions } : {}),
    };
}

/**
 * A section of a version 2 file written at an older version than its codec reads, upgraded: a
 * version 1 data, style or recipe document. Notes, results and view at version 1 need the data's
 * own version 1 rows to bind, and are held.
 * @param section - The section.
 * @param value - The section as read.
 * @param problems - Collects `W_SECTION_UPGRADED`.
 * @returns The upgraded section, or undefined to hold it as it is.
 */
export function migrateSection(
    section: DocumentSection,
    value: JsonObject,
    problems: DocumentProblem[],
): JsonObject | undefined {
    if (value.version !== 1 || !["data", "style", "recipe"].includes(section)) {
        return undefined;
    }

    const found: DocumentProblem[] = [];
    const upgraded = sectionsOf(new Map([[`graphty-${section}`, value]]), generatorOf(value), found)[section];
    if (upgraded === undefined) {
        return undefined;
    }

    problems.push({ code: "W_SECTION_UPGRADED", params: { section, from: 1, to: VERSIONS[section] } }, ...found);
    return upgraded;
}
