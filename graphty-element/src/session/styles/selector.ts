/**
 * @file What a style layer paints: the selector kinds, and the one call that turns one into the
 * closure a repaint runs.
 *
 * THE SPLIT IS THE POINT. Only `{match:"expression"}` reaches an evaluator.
 * `{match:"has"}` is a column presence test, `{match:"ids"}` is a set membership test,
 * `{match:"member"}` is one bit test against a scope's live bitmap, and
 * `{match:"everything"}` is no test at all. Measured on this machine, the presence test costs
 * 7.3 ns per element against 1,322 ns for a `jmespath.search()` call, so the kind a layer is
 * written in is a performance decision and not only an ergonomic one. That is why `encode()`
 * generates `{match:"has", path}` rather than an expression: the consumer never writes the
 * selector and therefore cannot get it wrong, and the cheap road is the default road.
 *
 * "EVERYTHING" IS SPELLED OUT, AND THE EMPTY STRING IS REFUSED. Today a layer whose selector is
 * `""` matches every node and every edge, which is how an algorithm's suggested style paints the
 * whole graph and erases every layer beneath it. The empty string looks scoped, behaves
 * universally and says nothing about the difference. `{match:"everything"}` says it in a form
 * that greps, lints and reviews, and an empty selector is `E_SELECTOR_EMPTY` rather than a
 * silent universal match.
 *
 * COMPILED ONCE, AT ADD AND UPDATE. {@link compileSelector} is the only door, it parses and
 * validates everything it can before it returns, and what comes back is a closure held on the
 * layer. Nothing is parsed again per element, so a bad expression is refused in front of
 * whoever typed it rather than failing quietly on every element afterwards.
 *
 * WHAT THIS FILE CANNOT CHECK. A selector naming a run or an attribute that does not exist
 * parses perfectly and matches NOTHING, and an empty result reads exactly like a correct answer
 * of zero. Deciding that requires the run list and the attribute catalog, which the compiler
 * does not have, so {@link CompiledSelector.paths} reports every column the selector reads and
 * the caller resolves them -- `E_UNKNOWN_RUN` and `E_UNKNOWN_ATTRIBUTE`, with candidates.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import { ELEMENT_STATES } from "../../catalog/element-states";
import { parseScope } from "../../catalog/sets/parse";
import type {
    EdgeId,
    EdgeReading,
    ElementState,
    NodeId,
    Path,
    Query,
    RuleTree,
    Scope,
    TopTies,
} from "../../catalog/types";
import { GraphtyError, isGraphtyError } from "../../errors";
import { pathsRead } from "../sets/dependencies";
import { TYPE_PATH } from "../sources/steps/paths";
import {
    columnsFor,
    type CompiledSelector,
    compileExpressionPredicate,
    type ElementColumns,
    expressionPaths,
    expressionRule,
    hasPredicate,
    hoverPredicate,
    idsPredicate,
    type LiveScope,
    scopePredicate,
    type SelectorSource,
    type SelectorTarget,
    topPredicate,
} from "./predicate";

// ---------------------------------------------------------------------------------------------
// The union
// ---------------------------------------------------------------------------------------------

/**
 * Which elements a layer paints.
 *
 * Read the file's opening note before adding a kind: the union is small because each member is a
 * different COST, not a different spelling of the same question.
 *
 * OPEN UNION: kinds may be added in a minor release; handle unknown kinds.
 */
export type Selector =
    /** Every element the layer's target names. The only universal match, and it is written out. */
    | { readonly match: "everything" }
    /**
     * The elements a predicate accepts. The only kind that reaches an evaluator, and the only
     * one whose cost grows with what was typed. `where` must be non-empty and is parsed here.
     */
    | { readonly match: "expression"; readonly where: Query }
    /**
     * The elements carrying a value for a column: the common case, and what `encode()` writes
     * so that a run-bound layer paints exactly the elements the run measured.
     */
    | { readonly match: "has"; readonly path: Path }
    /**
     * The elements named outright. A layer with neither list paints nothing, which is the honest
     * reading of "these elements" when there are none and is safe: it paints nothing rather than
     * everything.
     */
    | { readonly match: "ids"; readonly nodes?: readonly NodeId[]; readonly edges?: readonly EdgeId[] }
    /**
     * The top `n` elements by one run field, `results.<run>.<field>`, cut only between tie
     * groups: a group of equal values is painted whole, and only when all of it fits inside `n`.
     * So a layer never paints more than `n` elements, and paints none on a graph whose highest
     * value is shared by more than `n`. `RunResult.top` is the same cut, with the tie group it left out. With
     * `ties: "all"` the group the cut falls in is painted whole instead, past `n`.
     */
    | { readonly match: "top"; readonly path: Path; readonly n: number; readonly ties?: TopTies }
    /**
     * The members of a scope, usually a kept set. One bit test per element against the scope's
     * live bitmap, which follows the set; a scope that cannot be resolved paints nothing.
     */
    | { readonly match: "member"; readonly of: Scope }
    /**
     * The elements a rule tree holds, re-evaluated as the data changes: a `member` of the inline
     * rule set `{ kind: "rule", where, reading: edges }`, so it costs what that does and follows
     * the data the same way. `edges` defaults to `clipped`, the edges between the rule's nodes.
     * "Top N by" any number column is a `threshold` leaf with `top`.
     */
    | {
          /** Selects by a rule tree. */
          readonly match: "rule";
          /** The rule tree that decides which nodes are in. */
          readonly where: RuleTree;
          /** Which edges come with the rule's nodes. Default `clipped`: the edges between them. */
          readonly edges?: EdgeReading;
      }
    /**
     * The elements a reader is pointing at now: in the selection (`"selected"`, nodes and edges as
     * the selection holds them), or under the pointer (`"hovered"`, one node at most; no edge is
     * ever hovered), drawn while a held filter condition would remove it (`"ghosted"`), left out
     * by a filter (`"filteredOut"`, drawn for the layer to hide or ghost), outside
     * the time window (`"outsideWindow"`), pinned in place (`"pinned"`, nodes only, as
     * `session.positions.pinned` holds them), or shown by a peek (`"peeked"`, what
     * `session.selection.peek` names). View state, never data: the layer follows each
     * change without a step.
     * @since 3.26.0
     */
    | { readonly match: "state"; readonly state: ElementState }
    /**
     * What the reader is pointing at: the hovered node, or it and its neighbors; inverted, the
     * rest of the graph while a node is hovered. See the public `Selector` for the reading.
     */
    | {
          readonly match: "hover";
          readonly reach?: "node" | "neighbors";
          readonly invert?: boolean;
          readonly orSelected?: boolean;
      }
    /**
     * The elements of some types, under the source-steps experiment: those whose one type
     * (`graphty.type`, design section 3.7) is listed. Matches nothing while the experiment is off.
     * Experimental: may change or be removed in a minor release.
     * @beta
     */
    | { readonly match: "type"; readonly types: readonly string[] };

/** The path list every selector that reads no column shares. */
const EMPTY_PATHS: readonly Path[] = Object.freeze([]);

/** Every selector kind, for a refusal that lists what was allowed. */
const SELECTOR_KINDS = [
    "everything",
    "expression",
    "has",
    "ids",
    "top",
    "member",
    "rule",
    "state",
    "hover",
    "type",
] as const;

/** The selector kinds while the source-steps experiment is off, which leave out "type". */
const KINDS_WITHOUT_TYPE = SELECTOR_KINDS.filter((kind) => kind !== "type");

/**
 * The selector kinds a session accepts, for a refusal that lists them.
 * @param sourceSteps - Whether the source-steps experiment is on.
 * @returns The kinds.
 */
function kindsFor(sourceSteps: boolean): readonly string[] {
    return sourceSteps ? SELECTOR_KINDS : KINDS_WITHOUT_TYPE;
}

/** What a `type` selector reads. */
const TYPE_PATHS: readonly Path[] = Object.freeze([TYPE_PATH]);

/** The prefix of the only paths a top selector ranks: a run's published fields. */
const RESULT_PATH_PREFIX = "results.";

// ---------------------------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------------------------

/**
 * The refusal a selector whose shape is wrong gets.
 *
 * `reason` is a stable code, so a consumer writes its own words without parsing the message:
 * `bare-string`, `not-a-selector`, `where-missing`, `has-path-missing`, `ids-not-a-list`,
 * `not-an-id`, `top-path-not-a-result`, `top-n-not-whole`, `bad-member-scope`, `unknown-kind`.
 * @param reason - Which mistake it is, as a stable code.
 * @param message - What is wrong, in a sentence.
 * @param details - The offending values, for an editor that points at them.
 * @returns The error to throw.
 */
function badShape(reason: string, message: string, details: Readonly<Record<string, unknown>>): GraphtyError {
    return new GraphtyError({ code: "E_BAD_SELECTOR", message, source: "style", details: { ...details, reason } });
}

/**
 * The refusal an empty selector gets, which is its own code because it is its own defect.
 *
 * An empty selector is not a typo that matches nothing; it matches EVERYTHING, so a layer meant
 * to paint one algorithm's results paints the whole graph and erases every layer under it. The
 * caller writes `{match:"everything"}` when that is what it means.
 * @param what - Which field was empty.
 * @param details - The offending values.
 * @returns The error to throw.
 */
function emptySelector(what: string, details: Readonly<Record<string, unknown>>): GraphtyError {
    return new GraphtyError({
        code: "E_SELECTOR_EMPTY",
        message:
            `A selector's ${what} is empty, which matches every node and every edge rather than none. ` +
            'Write { match: "everything" } when a layer really is meant to paint the whole graph.',
        source: "style",
        details,
    });
}

/**
 * Check a list of ids is a list of ids.
 * @param ids - What the selector carried.
 * @param field - Which field it was, for the message.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` when it is not a list of strings or
 *     numbers.
 */
function assertIdList(ids: unknown, field: string): void {
    if (ids === undefined) {
        return;
    }

    if (!Array.isArray(ids)) {
        throw badShape("ids-not-a-list", `An "ids" selector's ${field} is a list of ids.`, { field, [field]: ids });
    }

    const wrong = ids.findIndex((id) => typeof id !== "string" && typeof id !== "number");
    if (wrong !== -1) {
        throw badShape("not-an-id", `An "ids" selector's ${field} holds ids, and entry ${String(wrong)} is not one.`, {
            field,
            at: wrong,
            value: ids[wrong],
        });
    }
}

/**
 * Refuse a value that is not even an object with a "match", such as a legacy selector string.
 * @param given - The value offered as a selector.
 * @param sourceSteps - Whether the source-steps experiment is on, which decides the kinds named.
 */
function assertSelectorObject(given: unknown, sourceSteps: boolean): void {
    const kinds = kindsFor(sourceSteps).join(", ");

    // Read through `unknown` because these refusals are about a value the type system was
    // told is a Selector and that arrived as something else -- a legacy selector string, most of
    // all, which is the shape every layer in the element carries today.
    if (typeof given === "string") {
        const advice =
            given === ""
                ? 'The empty string matched every element, so write { match: "everything" } if that is what it meant.'
                : `Write { match: "expression", where: ${JSON.stringify(given)} }.`;

        throw badShape("bare-string", `A selector is an object naming one of ${kinds}, not a bare string. ${advice}`, {
            selector: given,
        });
    }

    if (typeof given !== "object" || given === null || !("match" in given)) {
        throw badShape("not-a-selector", `A selector is an object with a "match" of ${kinds}.`, {
            selector: given,
        });
    }
}

/**
 * Check a selector is a selector, without touching the session.
 *
 * Separate from compiling it so the shape is refused at the call that offered it, which is what
 * lets a form show the mistake where it was typed.
 * @param selector - The selector to check.
 * @param sourceSteps - Whether the source-steps experiment is on; off, a `type` selector is refused.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR`, `E_SELECTOR_EMPTY` for an empty one, or
 *     `E_FEATURE_OFF` for a `type` selector while the source-steps experiment is off.
 */
function assertSelector(selector: Selector, sourceSteps: boolean): void {
    assertSelectorObject(selector, sourceSteps);

    // Kept as a plain string beside the switch so the refusal below can name a kind the union
    // does not contain, which is exactly the case this check exists for.
    const kind: unknown = selector.match;

    switch (selector.match) {
        case "everything":
            return;
        case "expression":
            assertExpressionSelector(selector);

            return;
        case "has":
            assertHasSelector(selector);

            return;
        case "ids":
            assertIdList(selector.nodes, "nodes");
            assertIdList(selector.edges, "edges");

            return;
        case "top":
            assertTopSelector(selector);

            return;
        case "state":
            assertStateSelector(selector);

            return;
        case "member":
        case "rule":
            if (!sourceSteps && selector.match === "member" && isTypesScope(selector.of)) {
                throw new GraphtyError({
                    code: "E_FEATURE_OFF",
                    message: 'A { types } scope needs the "source-steps" experiment.',
                    source: "style",
                    details: { feature: "source-steps", key: "types" },
                });
            }

            assertScopeSelector(selector);

            return;
        case "hover":
            assertHoverSelector(selector);

            return;
        case "type":
            if (!sourceSteps) {
                throw new GraphtyError({
                    code: "E_FEATURE_OFF",
                    message: 'A "type" selector needs the "source-steps" experiment.',
                    source: "style",
                    details: { feature: "source-steps", key: "type" },
                });
            }

            if (!Array.isArray(selector.types) || !selector.types.every((t) => typeof t === "string")) {
                throw badShape("bad-types", 'A "type" selector needs a list of type names.', {
                    types: selector.types,
                });
            }

            return;
        default:
            throw badShape("unknown-kind", `"${String(kind)}" is not a selector kind.`, {
                match: kind,
                kinds: kindsFor(sourceSteps),
            });
    }
}

/**
 * The paths a query reads, or none when it does not parse (its own check refuses it).
 * @param where - The query.
 * @returns The paths.
 */
function queryPaths(where: Query): readonly Path[] {
    try {
        return expressionPaths(where);
    } catch {
        return EMPTY_PATHS;
    }
}

/**
 * The scope a `member` or `rule` selector paints: the named scope, or the rule as an inline rule
 * set. The session keeps one live membership per scope, keyed by this value.
 * @param selector - The selector.
 * @param shownByDefault - Whether the session reads the working graph, under which a Top-N or
 *     percentile leaf that names no `within` ranks only what is shown (design/working-graph 2).
 * @returns The scope, or null for a selector that names none.
 */
export function selectorScope(selector: Selector, shownByDefault = false): Scope | null {
    let scope: Scope;
    switch (selector.match) {
        case "member":
            scope = selector.of;
            break;
        case "rule":
            scope = { define: { kind: "rule", where: selector.where, reading: selector.edges ?? "clipped" } };
            break;
        default:
            return null;
    }

    return shownByDefault ? rankedWithinShown(scope) : scope;
}

/**
 * A scope with every Top-N and percentile leaf of its inline rule that names no `within` ranking
 * what is shown. Only a style's own rule is read this way: a filter's rule ranks the whole graph,
 * since what is shown is what it computes, and a saved set keeps the rule it was given.
 * @param scope - The scope.
 * @returns The same scope when nothing changes, else a copy.
 */
function rankedWithinShown(scope: Scope): Scope {
    if (typeof scope !== "object" || !("define" in scope) || scope.define.kind !== "rule") {
        return scope;
    }

    const { where } = scope.define;
    if (typeof where === "string") {
        return scope;
    }

    const next = withinShown(where);
    return next === where ? scope : { define: { ...scope.define, where: next } };
}

/**
 * A rule with each threshold leaf that names no `within` given `within: "visible"`, outside union
 * steps (a step ranks within its own frame).
 * @param rule - The rule.
 * @returns The same rule when nothing changes, else a copy.
 */
function withinShown(rule: RuleTree): RuleTree {
    switch (rule.kind) {
        case "threshold":
            return rule.within === undefined && (rule.top !== undefined || rule.percentile !== undefined)
                ? { ...rule, within: "visible" }
                : rule;
        case "all":
        case "any": {
            const of = rule.of.map((each) => withinShown(each));
            return of.every((each, index) => each === rule.of[index]) ? rule : { ...rule, of };
        }
        case "not": {
            const of = withinShown(rule.of);
            return of === rule.of ? rule : { ...rule, of };
        }
        default:
            return rule;
    }
}

/**
 * A layer's live membership: while the working graph is on, a rule whose Top-N or percentile names
 * no `within` reads the membership that ranks what is shown, made on first use; else the scope's
 * as written. The switch is read at each call, so turning the working graph on or off needs no
 * compile.
 * @param written - The selector's scope as written.
 * @param scope - The session's scope reader.
 * @param workingGraph - Whether the session reads the working graph, or undefined when it cannot say.
 * @returns The membership to test.
 */
function shownOrWhole(
    written: Scope | null,
    scope: (scope: Scope) => LiveScope,
    workingGraph: (() => boolean) | undefined,
): LiveScope {
    const whole = scope(parseScope(written));
    const shown = written === null ? null : rankedWithinShown(written);
    if (shown === written || shown === null || workingGraph === undefined) {
        return whole;
    }

    let shownLive: LiveScope | undefined;
    const current = (): LiveScope => {
        if (!workingGraph()) {
            return whole;
        }

        shownLive ??= scope(parseScope(shown));
        return shownLive;
    };

    return { bits: (target) => current().bits(target), problem: () => current().problem() };
}

/** A selector in its rule form, which an editor of rules reads and writes. */
export type RuleSelector = Extract<
    Selector,
    {
        /** Selects by a rule tree. */
        readonly match: "rule";
    }
>;

/**
 * Read any layer's selector as an editable rule, so an editor draws a run's layer the way it draws
 * a reader's: "carries a Degree value", "Louvain group is 3", "on the shortest route". The rule
 * matches the same elements, so writing it back changes nothing on the canvas.
 *
 * ```ts
 * import { selectorRule } from "@graphty/graphty-element/session";
 *
 * const route = session.styles.list().find((layer) => layer.source.by === "run" && layer.source.exclusive === true);
 * selectorRule(route.selector);
 * // { match: "rule", where: { kind: "text", reads: "results.route.onPath", mode: "exact", text: "true", caseSensitive: true } }
 * ```
 * @param selector - Any selector.
 * @returns Its rule form: a `rule` selector as it is; `has` as "has a value" (a `text` leaf
 *     with an empty `regex`); `top` as a `threshold` leaf; an `expression` that compares a
 *     `data.` or `results.` path with a number, a yes-or-no value or `null` (and `&&` of those)
 *     as the matching leaves. Undefined for a selector with no rule form (`everything`, `ids`,
 *     `member`, `state`, and any other expression), which an editor draws its own way. With
 *     `options.comparisons`, an expression is also read through `>=` and `<=` (a `range` leaf)
 *     and `>` (a `threshold` leaf's `above`) against a number, and through a bare column name,
 *     which a rule reads as that file column: `` donations >= `10000` `` is the range leaf on
 *     `data.donations` from 10000 up.
 * @param options - How much to read.
 * @param options.comparisons - Read ordering comparisons and bare column names too. Default false.
 * @param options.states - Read a `state` selector as a `state` leaf, so an editor can put conditions
 *     beside it. Default false: a `state` selector has no rule form. Since 3.36.0.
 * @since 3.26.0
 */
export function selectorRule(
    selector: Selector,
    options: { readonly comparisons?: boolean; readonly states?: boolean } = {},
): RuleSelector | undefined {
    switch (selector.match) {
        case "rule":
            return selector;
        case "has":
            return { match: "rule", where: { kind: "text", reads: selector.path, mode: "regex", text: "" } };
        case "top":
            return {
                match: "rule",
                where: {
                    kind: "threshold",
                    path: selector.path,
                    top: selector.n,
                    ...(selector.ties === undefined ? {} : { ties: selector.ties }),
                },
            };
        case "state":
            return options.states === true
                ? { match: "rule", where: { kind: "state", state: selector.state } }
                : undefined;
        case "expression": {
            const where = expressionRule(selector.where, options.comparisons === true);
            return where === undefined ? undefined : { match: "rule", where };
        }
        default:
            return undefined;
    }
}

/**
 * The states a rule reads, however deep: its `state` leaves, a union's steps included.
 * @param rule - The rule.
 * @returns The states, once each order of reading.
 */
function statesInRule(rule: RuleTree): ElementState[] {
    switch (rule.kind) {
        case "state":
            return [rule.state];
        case "all":
        case "any":
            return rule.of.flatMap(statesInRule);
        case "not":
            return statesInRule(rule.of);
        case "union":
            return rule.branches.flatMap((branch) => branch.steps.flatMap((step) => statesInRule(step.rule)));
        default:
            return [];
    }
}

/**
 * The states a selector reads, whichever way it is written: `{ match: "state" }`, or a rule with a
 * `state` leaf in it however deep. A layer that reads none is about data, not about what a reader
 * is doing.
 *
 * ```ts
 * import { selectorStates } from "@graphty/graphty-element/session";
 *
 * selectorStates(layer.selector); // ["selected"] for a layer on the selection, however narrowed
 * ```
 * @param selector - Any selector.
 * @returns The states it reads, each once.
 * @since 3.36.0
 */
export function selectorStates(selector: Selector): readonly ElementState[] {
    const rule = selectorRule(selector, { states: true })?.where;
    return rule === undefined ? [] : [...new Set(statesInRule(rule))];
}

/**
 * Check an "expression" selector's fields.
 * @param selector - The selector.
 */
function assertExpressionSelector(selector: Extract<Selector, { match: "expression" }>): void {
    if (typeof selector.where !== "string") {
        throw badShape("where-missing", 'An "expression" selector needs a where.', { where: selector.where });
    }

    if (selector.where.trim() === "") {
        throw emptySelector("where", { where: selector.where });
    }
}

/**
 * Check a "has" selector's fields.
 * @param selector - The selector.
 */
function assertHasSelector(selector: Extract<Selector, { match: "has" }>): void {
    if (typeof selector.path !== "string") {
        throw badShape("has-path-missing", 'A "has" selector needs a path, such as "results.louvain.group".', {
            path: selector.path,
        });
    }

    if (selector.path.trim() === "") {
        throw emptySelector("path", { path: selector.path });
    }
}

/**
 * Check a "top" selector's fields.
 * @param selector - The selector.
 */
function assertTopSelector(selector: Extract<Selector, { match: "top" }>): void {
    if (typeof selector.path !== "string" || !selector.path.startsWith(RESULT_PATH_PREFIX)) {
        throw badShape(
            "top-path-not-a-result",
            'A "top" selector ranks a run\'s field, so its path is "results.<run>.<field>", such as "results.degree.value".',
            { path: selector.path },
        );
    }

    if (!Number.isInteger(selector.n) || selector.n < 0) {
        throw badShape("top-n-not-whole", 'A "top" selector\'s n is a whole number of elements.', {
            n: selector.n,
        });
    }

    if (selector.ties !== undefined && selector.ties !== "fewer" && selector.ties !== "all") {
        throw badShape("top-ties-unknown", 'A "top" selector\'s ties is "fewer" or "all".', {
            ties: selector.ties,
        });
    }
}

/**
 * Check a "state" selector's fields.
 * @param selector - The selector.
 */
function assertStateSelector(selector: Extract<Selector, { match: "state" }>): void {
    if (!ELEMENT_STATES.includes(selector.state)) {
        throw badShape("unknown-state", `A "state" selector reads one of ${ELEMENT_STATES.join(", ")}.`, {
            state: selector.state,
            states: ELEMENT_STATES,
        });
    }
}

/**
 * Check the scope a "member" or "rule" selector holds.
 * @param selector - The selector.
 */
function assertScopeSelector(selector: Extract<Selector, { match: "member" | "rule" }>): void {
    try {
        parseScope(selectorScope(selector));
    } catch (error) {
        if (!isGraphtyError(error)) {
            throw error;
        }

        throw badShape(
            `bad-${selector.match}-scope`,
            `A "${selector.match}" selector ${selector.match === "rule" ? "holds a rule" : "names a scope"}: ${error.message}`,
            {
                of: selectorScope(selector),
                scope: error.details,
            },
        );
    }
}

/**
 * Whether a scope is the `{ types }` form.
 * @param scope - The scope.
 * @returns True for `{ types }`.
 */
function isTypesScope(scope: unknown): boolean {
    return typeof scope === "object" && scope !== null && "types" in scope;
}

/**
 * Check a "hover" selector's fields.
 * @param selector - The selector.
 */
function assertHoverSelector(selector: Extract<Selector, { match: "hover" }>): void {
    if (selector.reach !== undefined && selector.reach !== "node" && selector.reach !== "neighbors") {
        throw badShape("hover-reach-unknown", 'A "hover" selector\'s reach is "node" or "neighbors".', {
            reach: selector.reach,
        });
    }

    if (selector.invert !== undefined && typeof selector.invert !== "boolean") {
        throw badShape("hover-invert-not-boolean", 'A "hover" selector\'s invert is true or false.', {
            invert: selector.invert,
        });
    }

    if (selector.orSelected !== undefined && typeof selector.orSelected !== "boolean") {
        throw badShape("hover-or-selected-not-boolean", 'A "hover" selector\'s orSelected is true or false.', {
            orSelected: selector.orSelected,
        });
    }
}

// ---------------------------------------------------------------------------------------------
// Compiling
// ---------------------------------------------------------------------------------------------

/**
 * A compiled `{match:"state"}` selector, listing its rows when the session can.
 * @param state - Which state.
 * @param target - Nodes or edges.
 * @param inState - Tests one element.
 * @param inStateRows - Lists the rows in the state, when the session can.
 * @returns The compiled selector.
 */
function stateSelector(
    state: ElementState,
    target: SelectorTarget,
    inState: NonNullable<SelectorSource["inState"]>,
    inStateRows: SelectorSource["inStateRows"],
): CompiledSelector {
    return {
        match: "state",
        target,
        test: (index) => inState(state, target, index),
        paths: EMPTY_PATHS,
        ...(inStateRows === undefined ? {} : { members: () => inStateRows(state, target) }),
    };
}

/**
 * A compiled `{match:"has"}` selector, listing its rows when the column is a run's.
 * @param path - The path it asks for.
 * @param target - Nodes or edges.
 * @param columns - Where the element's value is read from.
 * @param measured - Lists the rows a run's column carries a value on, when the session can.
 * @returns The compiled selector.
 */
function hasSelector(
    path: Path,
    target: SelectorTarget,
    columns: ElementColumns,
    measured: SelectorSource["measured"],
): CompiledSelector {
    return {
        match: "has",
        target,
        test: hasPredicate(columns, path),
        paths: Object.freeze([path]),
        // A run's column lists the rows that carry a value, exactly those the test passes: a count
        // over a run's layer at 100,000 nodes need not test each (issue #11868).
        ...(measured === undefined ? {} : { members: () => measured(path, target) ?? null }),
    };
}

/**
 * Turn a selector into the predicate a repaint runs.
 *
 * Call it once, when a layer is added or updated, and hold what comes back on the layer. Calling
 * it per element would reintroduce exactly the cost it exists to remove.
 * @param selector - What the layer says it paints.
 * @param target - Which kind of element the layer paints, which decides whose ids an `ids`
 *     selector reads and which half of the source every other kind reads.
 * @param source - What the session can answer about an element.
 * @returns The compiled selector: its test, and the columns that test reads.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` when the selector's shape or its
 *     expression is wrong, `E_SELECTOR_EMPTY` when a selector is empty, and `E_UNSUPPORTED`
 *     when an `ids` selector is offered to a session that cannot say which id sits at which row,
 *     or a `top` selector to one that cannot rank a run's column.
 */
export function compileSelector(selector: Selector, target: SelectorTarget, source: SelectorSource): CompiledSelector {
    assertSelector(selector, source.sourceSteps?.() === true);

    const columns = columnsFor(source, target);

    switch (selector.match) {
        case "everything":
            return { match: "everything", target, test: null, paths: EMPTY_PATHS };
        case "has":
            return hasSelector(selector.path, target, columns, source.measured);
        case "ids": {
            const named = target === "node" ? selector.nodes : selector.edges;
            const ids = new Set<EdgeId | NodeId>(named ?? []);

            return { match: "ids", target, test: idsPredicate(columns, ids), paths: EMPTY_PATHS };
        }
        case "top": {
            const { topCut } = source;
            const { path, n, ties } = selector;

            if (topCut === undefined) {
                throw new GraphtyError({
                    code: "E_UNSUPPORTED",
                    message: 'This session cannot evaluate a "top" selector, because it cannot rank a run\'s column.',
                    source: "style",
                    details: { match: "top" },
                });
            }

            return {
                match: "top",
                target,
                test: topPredicate(columns, path, () => topCut(path, target, n, ties)),
                paths: Object.freeze([path]),
            };
        }
        case "state": {
            const { inState } = source;
            const { state } = selector;
            if (inState === undefined) {
                throw new GraphtyError({
                    code: "E_UNSUPPORTED",
                    message: 'This session cannot evaluate a "state" selector, because it has no selection to read.',
                    source: "style",
                    details: { match: "state" },
                });
            }

            return stateSelector(state, target, inState, source.inStateRows);
        }
        case "member":
        case "rule": {
            if (source.scope === undefined) {
                throw new GraphtyError({
                    code: "E_UNSUPPORTED",
                    message:
                        'This session cannot evaluate a "member" selector, because it holds no sets to resolve one against.',
                    source: "style",
                    details: { match: "member" },
                });
            }

            const scope = selectorScope(selector);
            const live = shownOrWhole(scope, source.scope, source.workingGraph);

            return {
                match: selector.match,
                target,
                test: scopePredicate(live, target),
                // What the rule reads ("results.louvain.group"), so the layer's reads name it.
                paths: scope === null ? EMPTY_PATHS : Object.freeze(pathsRead(scope, queryPaths)),
                problem: () => live.problem(),
            };
        }
        case "hover": {
            const hover = selector.orSelected === true ? source.focus : source.hover;
            if (hover === undefined) {
                throw new GraphtyError({
                    code: "E_UNSUPPORTED",
                    message:
                        'This session cannot evaluate a "hover" selector, because nothing reports the pointer to it.',
                    source: "style",
                    details: { match: "hover" },
                });
            }

            return {
                match: "hover",
                target,
                test: hoverPredicate(hover, target, selector.reach ?? "node", selector.invert === true),
                paths: EMPTY_PATHS,
            };
        }
        case "type": {
            const types = new Set(selector.types);
            return {
                match: "type",
                target,
                test: (index) => types.has(String(columns.value(index, TYPE_PATH))),
                paths: TYPE_PATHS,
            };
        }
        default: {
            const { paths, test } = compileExpressionPredicate(selector.where, columns);

            return { match: "expression", target, test, paths };
        }
    }
}
