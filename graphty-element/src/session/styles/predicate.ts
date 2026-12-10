/**
 * @file What a selector becomes: the one closure a repaint calls per element, and the small
 * expression language behind the only selector kind that needs an evaluator.
 *
 * A PREDICATE IS A CLOSURE OVER DENSE INDICES. It is built once, when a layer is added or
 * updated, and from then on a repaint calls it and nothing else. No string is parsed, no object
 * is allocated and no expression tree is walked while the repaint is running. That is the whole
 * reason this file exists: the element's previous selector path called `jmespath.search()` once
 * per element, which re-parses the expression on every call, and at 50,000 nodes that is 50 ms
 * of parsing for one layer against a 16 ms budget for a whole single-layer edit.
 *
 * NULL MEANS NO TEST AT ALL. {@link CompiledSelector.test} is null for `{match:"everything"}`
 * rather than a function that always answers true, so the repaint skips the call instead of
 * paying for one whose answer is known. This is the same convention `CompiledVisibility` uses
 * for a filter half that constrains nothing.
 *
 * WHY THE ELEMENT COMPILES ITS OWN EXPRESSIONS. A `where` is a graphty expression, defined by the
 * save file format's specification (spec/README.md, section 4.8.2): JMESPath's syntax, cut down to
 * paths, literals, comparisons, `&&`, `||`, `!` and parentheses, plus three extensions --
 * arithmetic (`+ - * /` over numbers), the bare words `true`, `false` and `null` as values, and an
 * ordering of two strings (by Unicode code point), which JMESPath leaves undefined. The spec's
 * grammar alone defines it: it is not JMESPath. Bare `true`, `false` and `null` are values where
 * JMESPath reads them as field names, and a path is one column lookup where JMESPath walks nested
 * keys. Three measured facts drove compiling it here rather than calling a JMESPath library:
 *
 * - `jmespath@0.16.0` exports `compile()`, but it exposes no evaluator for the tree that comes
 *   back, so a parsed expression cannot be run. `search()` is the only door and it re-parses
 *   every call: 1,322 ns per call measured, against 7.8 ns for the closure this file builds.
 * - Its parser reports no error position and accepts input that is not JMESPath at all --
 *   `data.` and `data..a` both compile -- while `data.a === 1` fails with an internal
 *   `TypeError` rather than a parse error. A selector typed into a form has to be refused at
 *   the character that is wrong, which that parser cannot say.
 * - A path is not walked here, it is READ: `results.louvain.group` is one column lookup, not
 *   three object dereferences, because the session stores values in columns addressed by path.
 *   An off-the-shelf evaluator would need the whole root materialized per element, which is an
 *   object allocation per element per layer.
 *
 * THE LANGUAGE IS REFUSED AT ITS EDGE, NEVER NARROWED IN SILENCE. Everything JMESPath can express
 * that this file does not implement -- projections, slices, functions, pipes, multi-selects,
 * wildcards, the current-node reference -- is rejected where it was typed, by name, with the
 * offset. A wrong picture is worse than a refusal, so there is no branch that guesses.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

import { maskTest, type U32 } from "@graphty/graph-format";

import type { AiRule, AiRuleTerm } from "../../catalog/ai";
import type { EdgeId, ElementState, NodeId, Path, Query, RuleTree, Scope, TopTies } from "../../catalog/types";
import { otherIdSpelling } from "../../data/nodeIdSpelling";
import { GraphtyError } from "../../errors";

// ---------------------------------------------------------------------------------------------
// What a predicate reads
// ---------------------------------------------------------------------------------------------

/** Which kind of element a selector and its predicate speak about. */
export type SelectorTarget = "node" | "edge";

/**
 * Everything a compiled selector needs from the rest of the session.
 *
 * The two `value` readers are required, because every selector kind but `everything` and `ids`
 * is a question about a value. The rest are optional, and each absence is a REFUSAL rather than
 * a quiet widening, for the reason the visibility filter gives: a layer that silently dropped
 * the half of itself this session cannot evaluate would paint a confident picture of the wrong
 * elements.
 */
export interface SelectorSource {
    /**
     * Whether the source-steps experiment is on. Off or absent, a `type` selector is refused.
     */
    readonly sourceSteps?: () => boolean;
    /**
     * Whether the session reads the working graph, under which a style rule's Top-N or percentile
     * leaf that names no `within` ranks only what is shown. Read at each test, so switching it
     * needs no compile. Absent reads as off.
     */
    readonly workingGraph?: () => boolean;
    /**
     * The value one node carries for a path.
     * @param index - The dense node index.
     * @param path - The column path, such as `results.louvain.group`.
     * @returns The value, or undefined when the node carries none.
     */
    readonly nodeValue: (index: number, path: Path) => unknown;
    /**
     * The value one edge carries for a path.
     * @param index - The dense (logical) edge index.
     * @param path - The column path.
     * @returns The value, or undefined when the edge carries none.
     */
    readonly edgeValue: (index: number, path: Path) => unknown;
    /**
     * Whether one node carries a value for a path.
     *
     * Optional, and worth supplying: this is the test `{match:"has"}` compiles to and the test
     * `<path> != \`null\`` is recognized as, so a store holding a presence bitmap answers it
     * without materializing the value. Absent, it is derived from {@link nodeValue}.
     *
     * PRESENT MEANS A VALUE THAT IS NEITHER ABSENT NOR NULL. An override that answers anything
     * else disagrees with the expression form of the same question, and the two would paint
     * different sets.
     * @param index - The dense node index.
     * @param path - The column path.
     * @returns True when the node carries a value that is neither undefined nor null.
     */
    readonly nodeHas?: (index: number, path: Path) => boolean;
    /**
     * Whether one edge carries a value for a path. See {@link nodeHas} for the contract.
     * @param index - The dense (logical) edge index.
     * @param path - The column path.
     * @returns True when the edge carries a value that is neither undefined nor null.
     */
    readonly edgeHas?: (index: number, path: Path) => boolean;
    /**
     * The id of the node at a dense index.
     *
     * Read per element rather than resolved to indices once, so that a predicate stays correct
     * across a freeze that remaps the index space. A compiled set of indices would go on
     * answering after a removal and paint the elements that moved into those rows, which is the
     * silent wrong picture this whole file exists to prevent. Absent, an `ids` selector on a
     * node layer is refused.
     * @param index - The dense node index, already bounded by the caller.
     * @returns The id at that row.
     */
    readonly nodeIdOf?: (index: number) => NodeId;
    /**
     * The id of the edge at a dense index. See {@link nodeIdOf} for why it is read per element.
     * @param index - The dense (logical) edge index, already bounded by the caller.
     * @returns The id at that row.
     */
    readonly edgeIdOf?: (index: number) => EdgeId;
    /**
     * The dense index of the node an id names, read the way `session.data.node()` reads it: the
     * exact id, else the other spelling of an integer id (`nodeIdSpelling.ts`).
     *
     * Absent, an `ids` selector on a node layer matches exact ids only, and nothing reports ids
     * that name no node.
     * @param id - The id as the layer named it.
     * @returns The index, or undefined when no node answers to it.
     */
    readonly nodeIndex?: (id: NodeId) => number | undefined;
    /**
     * The dense index of the edge an id names. See {@link nodeIndex}.
     * @param id - The id as the layer named it.
     * @returns The index, or undefined when no edge answers to it.
     */
    readonly edgeIndex?: (id: EdgeId) => number | undefined;
    /**
     * The dense indices that carry a value for one column, ascending, when the source can list
     * them without a walk over every element. A session answers it for a run's column.
     *
     * Absent, or answering undefined, nothing asks the question another way: the legend then
     * reports a layer as painted over only by a layer that selects everything.
     * @param path - The column path.
     * @param target - Whether the asking layer paints nodes or edges.
     * @returns The indices, or undefined when the column cannot be enumerated.
     */
    readonly measured?: (path: Path, target: SelectorTarget) => ArrayLike<number> | undefined;
    /**
     * The lowest value in the top `n` of one run column, cut only between tie groups (see
     * `RunResult.top`), or undefined when nothing is taken or the column is not a ranked run
     * field for this kind of element. Absent, a `{match:"top"}` selector is refused.
     *
     * Asked once per element, so it must answer from something already computed: a session
     * reads it off the run's result, which keeps the answer per field and `n`.
     * @param path - The column path, `results.<run>.<field>`.
     * @param target - Whether the asking layer paints nodes or edges.
     * @param n - The most elements the top may hold.
     * @param ties - What the top does with the tie group its cut falls in.
     * @returns The cut, or undefined.
     */
    readonly topCut?: (path: Path, target: SelectorTarget, n: number, ties?: TopTies) => number | undefined;
    /**
     * The live membership of one scope, which a `{match:"member"}` selector tests by index.
     * Absent, a `{match:"member"}` selector is refused.
     *
     * Asked once, when the layer is compiled; what comes back is read per element and follows the
     * scope as it changes, so the compiled layer never has to be compiled again.
     * @param scope - The scope, already checked.
     * @returns Its live membership.
     */
    readonly scope?: (scope: Scope) => LiveScope;
    /**
     * Whether a reader is pointing at one element now: selected, or under the pointer. Read per
     * element, live, by a `{match:"state"}` selector. Absent, that selector is refused.
     * @param state - Which state.
     * @param target - Nodes or edges.
     * @param index - The dense index.
     * @returns True when the element is in that state.
     */
    readonly inState?: (state: ElementState, target: SelectorTarget, index: number) => boolean;
    /**
     * The rows in a state now, when the session can list them without testing every row: the
     * selection, the hovered node, no pin. A count walks these instead of asking {@link inState}
     * of every element (issue #10557: each style edit on 50,000 nodes asked it of every node for
     * each state layer). Absent, or null for a state, every row is tested.
     * @param state - Which state.
     * @param target - Nodes or edges.
     * @returns The rows, ascending and without repeats, or null.
     */
    readonly inStateRows?: (state: ElementState, target: SelectorTarget) => readonly number[] | null;
    /**
     * Run one synchronous read of the stack (a count, a legend) during which {@link inState} brings
     * each state's inputs up to date once rather than once per element: nothing a state reads can
     * move inside a read. Absent, a read just runs.
     * @param read - The read.
     * @returns What it returns.
     */
    readonly reading?: <T>(read: () => T) => T;
    /**
     * What the reader is pointing at, which a `{match:"hover"}` selector tests by index. Absent,
     * a `{match:"hover"}` selector is refused.
     * @returns The hovered node's neighborhood now, or null while no node is hovered.
     */
    readonly hover?: () => LiveHover | null;
    /**
     * What `{match:"hover", orSelected: true}` tests: the hovered node's neighborhood, else a
     * lone selected node's. Absent, such a selector is refused.
     * @returns The neighborhood now, or null.
     */
    readonly focus?: () => LiveHover | null;
}

/** The node under the pointer and what touches it, by dense index, as `{match:"hover"}` reads it. */
export interface LiveHover {
    /** The hovered node. */
    readonly node: number;
    /** The hovered node and its neighbors, one byte per node. */
    readonly neighbors: Uint8Array;
    /** The edges that touch the hovered node, one byte per edge. */
    readonly edges: Uint8Array;
}

/** The live membership of one scope, as a `{match:"member"}` selector reads it. */
export interface LiveScope {
    /**
     * The members of one half, as a bitmap over the snapshot the session holds now.
     * @param target - Nodes or edges.
     * @returns The bitmap, or null when the scope paints nothing (detached, or it cannot be
     *     evaluated).
     */
    bits(target: SelectorTarget): U32 | null;
    /**
     * Why the scope paints nothing, when it cannot be resolved.
     * @returns The refusal it resolved to, or undefined when it resolves.
     */
    problem(): GraphtyError | undefined;
}

/**
 * One target's half of a {@link SelectorSource}, resolved once so the predicate never chooses.
 *
 * Picking the node or the edge reader per element would put a branch in the hot loop for a
 * question that was settled when the layer was added.
 */
export interface ElementColumns {
    /**
     * The value one element carries for a path.
     * @param index - The element's dense index.
     * @param path - The column path.
     * @returns The value, or undefined when the element carries none.
     */
    readonly value: (index: number, path: Path) => unknown;
    /**
     * Whether one element carries a value for a path.
     * @param index - The element's dense index.
     * @param path - The column path.
     * @returns True when the element carries a value that is neither undefined nor null.
     */
    readonly has: (index: number, path: Path) => boolean;
    /**
     * The id at a dense index, or null when this session cannot answer that question.
     * @param index - The element's dense index.
     * @returns The id at that row.
     */
    readonly idOf: ((index: number) => NodeId | EdgeId) | null;
    /**
     * The index an id names, by the shared id spelling rule, or null when this session cannot say.
     * @param id - The id as a layer named it.
     * @returns The index, or undefined when nothing answers to it.
     */
    readonly indexOf: ((id: NodeId | EdgeId) => number | undefined) | null;
}

/**
 * The half of a source one target uses.
 * @param source - What the session can answer.
 * @param target - Which kind of element the layer paints.
 * @returns The readers for that kind, with `has` derived when the source supplied none.
 */
export function columnsFor(source: SelectorSource, target: SelectorTarget): ElementColumns {
    const isNode = target === "node";
    const value = isNode ? source.nodeValue : source.edgeValue;
    const suppliedHas = isNode ? source.nodeHas : source.edgeHas;
    const suppliedIdOf = isNode ? source.nodeIdOf : source.edgeIdOf;
    const { nodeIndex, edgeIndex } = source;
    let indexOf: ElementColumns["indexOf"] = null;
    if (isNode && nodeIndex !== undefined) {
        indexOf = (id) => nodeIndex(id);
    } else if (!isNode && edgeIndex !== undefined) {
        // An edge id is text, but the number 17 names edge "17" too (nodeIdSpelling.ts).
        indexOf = (id) => edgeIndex(id as EdgeId);
    }

    return {
        value,
        has: suppliedHas ?? ((index, path): boolean => isPresent(value(index, path))),
        idOf: suppliedIdOf ?? null,
        indexOf,
    };
}

// ---------------------------------------------------------------------------------------------
// What a selector becomes
// ---------------------------------------------------------------------------------------------

/**
 * Whether one element, named by its dense index, is painted by a layer.
 *
 * Call it, and nothing else, during a repaint.
 */
export type ElementPredicate = (index: number) => boolean;

/** A selector, reduced to the test a repaint runs and the columns that test reads. */
export interface CompiledSelector {
    /** Which selector kind this was compiled from. */
    readonly match:
        "everything" | "expression" | "has" | "ids" | "top" | "member" | "rule" | "state" | "hover" | "type";
    /** Which kind of element it speaks about. */
    readonly target: SelectorTarget;
    /**
     * The test, or null when the selector tests nothing at all.
     *
     * Null is `{match:"everything"}`, and a repaint reads it as "every element, no call". A
     * function that always returned true would cost one call per element for an answer that was
     * known when the layer was added.
     */
    readonly test: ElementPredicate | null;
    /**
     * Every column path the test reads, in the order the selector names them, without repeats.
     *
     * This is what the caller resolves against the run list and the attribute catalog. A
     * selector that parses perfectly and names a run or an attribute nothing answers matches
     * NOTHING, silently, and an empty screen reads exactly like a correct answer of zero. The
     * compiler cannot tell the difference -- it has no catalog -- so it reports what was asked
     * for and leaves the reference check to whoever holds one.
     */
    readonly paths: readonly Path[];
    /**
     * Why a `{match:"member"}` selector paints nothing, when its scope cannot be resolved (a
     * removed set, a cycle). Absent for every other kind.
     */
    readonly problem?: () => GraphtyError | undefined;
    /**
     * The rows the test passes now, ascending, when they can be listed without testing every row
     * (a `{match:"state"}` selector the session can enumerate, a `{match:"has"}` selector on a
     * run's column); null or absent, test each row.
     */
    readonly members?: () => ArrayLike<number> | null;
}

// ---------------------------------------------------------------------------------------------
// JMESPath value semantics
// ---------------------------------------------------------------------------------------------

/**
 * Whether a value counts as present.
 *
 * A column answers undefined for an element it has no value for; JMESPath answers null for a
 * field that is not there. They are the same fact, so both are absent here and every read is
 * normalized to null before anything compares it.
 * @param value - The value a column answered.
 * @returns True when it is neither undefined nor null.
 */
function isPresent(value: unknown): boolean {
    return value !== undefined && value !== null;
}

/**
 * JMESPath truthiness, which is not JavaScript truthiness.
 *
 * False in JMESPath is exactly: false, null, an empty string, an empty list and an empty object.
 * ZERO IS TRUE. A selector reading `data.count` matches an element whose count is 0, because a
 * measured zero is a measurement; treating it as false is how a betweenness layer silently drops
 * every node the metric scored at zero, which on a real graph is most of them.
 * @param value - The value to weigh.
 * @returns Whether JMESPath considers it true.
 */
function isTruthy(value: unknown): boolean {
    if (value === undefined || value === null || value === false || value === "") {
        return false;
    }

    if (Array.isArray(value)) {
        return value.length > 0;
    }

    if (typeof value === "object") {
        return Object.keys(value).length > 0;
    }

    return true;
}

/**
 * JMESPath equality: deep, and structural for lists and objects.
 * @param left - One value.
 * @param right - The other.
 * @returns Whether JMESPath considers them equal.
 */
export function deepEquals(left: unknown, right: unknown): boolean {
    if (left === right) {
        return true;
    }

    if (Array.isArray(left) && Array.isArray(right)) {
        return left.length === right.length && left.every((member, at) => deepEquals(member, right[at]));
    }

    if (isPlainObject(left) && isPlainObject(right)) {
        const keys = Object.keys(left);

        return keys.length === Object.keys(right).length && keys.every((key) => deepEquals(left[key], right[key]));
    }

    return false;
}

/**
 * Whether a value is an object with own string keys, as opposed to null or a list.
 * @param value - The value to test.
 * @returns True when it can be compared key by key.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------------------------

/**
 * The refusal an expression that is not in the subset gets.
 *
 * Every one of these names the construct and the offset, because the person who reads it typed
 * the expression into a field and has to be told which character to change.
 * The `reason` is a stable code a consumer branches on to write its own words, so nobody has to
 * parse the English message.
 * @param reason - Which mistake it is, as a stable code.
 * @param message - What is wrong, in a sentence.
 * @param where - The whole expression, so the message can be shown beside it.
 * @param position - The character offset the problem starts at.
 * @param details - Anything else worth carrying, such as the construct's name.
 * @returns The error to throw.
 */
function badSelector(
    reason: ExpressionRefusalReason,
    message: string,
    where: Query,
    position: number,
    details: Readonly<Record<string, unknown>> = {},
): GraphtyError {
    return new GraphtyError({
        code: "E_BAD_SELECTOR",
        message: `${message} (at character ${String(position)} of ${JSON.stringify(where)})`,
        source: "style",
        details: { ...details, reason, position, where },
    });
}

/**
 * Why an expression selector was refused: the `details.reason` of its `E_BAD_SELECTOR`.
 *
 * - `unclosed-quote`: a backtick, a single quote or a double quote is never closed (`details.delimiter`).
 * - `bare-word-needs-quotes`: a backtick literal is not JSON, usually a word without its quotes.
 * - `bad-quoted-name`: a double-quoted attribute name is not a valid JSON string.
 * - `unsupported-syntax`: a JMESPath construct the subset does not read (`details.construct`).
 * - `pipe-not-supported`: a single `|`.
 * - `expression-reference-not-supported`: a single `&`.
 * - `number-needs-backticks`: a bare number, such as `weight > 3`, where `` `3` `` is meant
 *   (`details.suggestion`: the expression with every bare number put between backticks, present
 *   only when that rewrite is itself a selector that parses).
 * - `bad-character`: a character no selector can contain (`details.character`).
 * - `dot-needs-name`: a `.` with no attribute name after it.
 * - `name-contains-dot`: a quoted attribute name holding a `.` (`details.segment`).
 * - `function-not-supported`: a function call (`details.function`).
 * - `minus-needs-spaces`: a `-` written between two names with no space (`a-b`), which would read as
 *   subtraction; quote a hyphenated name (`"min-cut"`) or put spaces round the minus.
 * - `unclosed-parenthesis`: a `(` with no `)`.
 * - `missing-operand`: an attribute name, a literal or a `(` is missing, such as after `==`.
 * - `not-needs-parentheses`: `!` before a dotted path, which must be written `!(a.b)` (`details.path`).
 * - `trailing-input`: something is left over after a complete expression.
 * - `quoted-whole-expression`: the whole expression is a quoted string, which is always true.
 * - `reads-no-attribute`: the expression reads no attribute, so it answers the same for every element.
 */
type ExpressionRefusalReason =
    | "bad-character"
    | "bad-quoted-name"
    | "bare-word-needs-quotes"
    | "dot-needs-name"
    | "expression-reference-not-supported"
    | "function-not-supported"
    | "minus-needs-spaces"
    | "missing-operand"
    | "name-contains-dot"
    | "not-needs-parentheses"
    | "number-needs-backticks"
    | "pipe-not-supported"
    | "quoted-whole-expression"
    | "reads-no-attribute"
    | "trailing-input"
    | "unclosed-parenthesis"
    | "unclosed-quote"
    | "unsupported-syntax";

/**
 * The JMESPath constructs this subset does not implement, keyed by the character that opens one.
 *
 * Spelled out rather than lumped into one "unsupported syntax" message, because "selectors do
 * not support projections" tells a person what to write instead and "unexpected token [" does
 * not.
 */
const UNSUPPORTED_BY_CHARACTER: Readonly<Record<string, string>> = Object.freeze({
    "[": "index, slice, wildcard and filter expressions",
    "]": "index, slice, wildcard and filter expressions",
    "{": "multi-select hashes",
    "}": "multi-select hashes",
    ",": "multi-select lists",
    "@": "the current-node reference",
    ":": "slices",
});

// ---------------------------------------------------------------------------------------------
// The expression subset: tokens
// ---------------------------------------------------------------------------------------------

/** What a token is. */
type TokenKind = "identifier" | "literal" | "operator" | "end";

/** One lexed piece of an expression. */
interface Token {
    /** What kind of piece it is. */
    readonly kind: TokenKind;
    /** The operator text, or the identifier's decoded name. Empty for a literal and for the end. */
    readonly text: string;
    /** A literal's decoded value. Undefined for every other kind. */
    readonly value?: unknown;
    /** Where the token starts in the expression. */
    readonly at: number;
}

/**
 * The words a rule reads as values when they stand alone. JMESPath spells these values in backticks
 * and reads the bare word as a field, but every value here sits under `data.` or `results.`, so
 * that field never exists and `trained == false` would answer nothing for a column of nine falses.
 */
const VALUE_WORDS: ReadonlyMap<string, boolean | null> = new Map([
    ["true", true],
    ["false", false],
    ["null", null],
]);

/** The operators the subset reads, longest first so `<=` is never lexed as `<` then `=`. */
const OPERATORS = ["&&", "||", "==", "!=", "<=", ">=", "!", "<", ">", ".", "(", ")", "+", "-", "*", "/"] as const;

/** The construct `*` opens where an operand or a name belongs: JMESPath's wildcard, which is refused. */
const WILDCARDS = "wildcards";

/**
 * Whether a character can start an unquoted identifier.
 * @param character - The character to test.
 * @returns True for a letter or an underscore.
 */
function startsIdentifier(character: string): boolean {
    return /[A-Za-z_]/.test(character);
}

/**
 * Whether a character can continue an unquoted identifier.
 * @param character - The character to test.
 * @returns True for a letter, a digit or an underscore.
 */
function continuesIdentifier(character: string): boolean {
    return /\w/.test(character);
}

/**
 * Find the end of a delimited run, honoring backslash escapes.
 * @param where - The expression being lexed.
 * @param from - The index of the opening delimiter.
 * @param delimiter - The character that closes the run.
 * @returns The index of the closing delimiter.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` when the run is never closed.
 */
function findClose(where: Query, from: number, delimiter: string): number {
    for (let at = from + 1; at < where.length; at++) {
        if (where[at] === "\\") {
            at++;
            continue;
        }

        if (where[at] === delimiter) {
            return at;
        }
    }

    throw badSelector("unclosed-quote", `A ${delimiter} is opened and never closed`, where, from, { delimiter });
}

/**
 * The expression with every bare number put between backticks, the rewrite a
 * `number-needs-backticks` refusal suggests. Quoted text and names such as `col2` are left as
 * they are; an unclosed quote leaves the rest as it is.
 * @param where - The expression being lexed.
 * @returns The rewritten expression.
 */
function backtickNumbers(where: Query): string {
    let out = "";
    let at = 0;
    while (at < where.length) {
        const number = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(where.slice(at))?.[0];
        const character = where.charAt(at);
        if (number !== undefined && !isQuote(character) && !startsIdentifier(character)) {
            out += `\`${number}\``;
            at += number.length;
            continue;
        }
        const end = tokenEnd(where, at);
        out += where.slice(at, end);
        at = end;
    }
    return out;
}

/**
 * Whether a character opens a quoted literal or name.
 * @param character - The character.
 * @returns true for a backtick, a single quote or a double quote.
 */
function isQuote(character: string): boolean {
    return character === "`" || character === "'" || character === '"';
}

/**
 * Where the token starting at a character ends: past the closing quote of a quoted literal (or at
 * the end of an unclosed one), past the last character of a name, or one character on.
 * @param where - The expression being lexed.
 * @param at - The token's first character.
 * @returns The offset just past the token.
 */
function tokenEnd(where: Query, at: number): number {
    const character = where.charAt(at);
    let end = at + 1;
    if (isQuote(character)) {
        while (end < where.length && where.charAt(end) !== character) {
            end += where.charAt(end) === "\\" ? 2 : 1;
        }
        return Math.min(end + 1, where.length);
    }
    if (startsIdentifier(character)) {
        while (end < where.length && continuesIdentifier(where.charAt(end))) {
            end++;
        }
    }
    return end;
}

/**
 * The `number-needs-backticks` refusal's suggestion, offered only when the selector would accept
 * the rewrite: a suggestion it would refuse in turn (`x >= 10x` becomes `` x >= `10`x ``, and `10`
 * becomes a lone `` `10` `` that reads no attribute) is no help.
 * @param where - The refused expression.
 * @returns `{ suggestion }`, or nothing when the rewrite does not parse or reads no attribute.
 */
function suggestBackticks(where: Query): { readonly suggestion?: string } {
    const suggestion = backtickNumbers(where);
    // A rewrite that still holds a bare number would ask for its own suggestion, forever.
    if (suggestion === where) {
        return {};
    }
    try {
        // The selector's own acceptance test: it parses and reads an attribute. A lone `10`
        // parses, but compileExpressionPredicate refuses it as reading no attribute.
        return expressionPaths(suggestion).length > 0 ? { suggestion } : {};
    } catch {
        return {};
    }
}

/**
 * Decode a raw string literal, where only \' and \\ are escapes.
 * @param body - The characters between the quotes.
 * @returns The string the literal denotes.
 */
function decodeRawString(body: string): string {
    let decoded = "";

    for (let at = 0; at < body.length; at++) {
        if (body[at] === "\\" && (body[at + 1] === "'" || body[at + 1] === "\\")) {
            decoded += body[at + 1];
            at++;
            continue;
        }

        decoded += body[at];
    }

    return decoded;
}

/**
 * Decode a backtick literal, whose body is JSON with the backtick itself escaped.
 * @param where - The expression being lexed, for the refusal.
 * @param at - The index of the opening backtick.
 * @param body - The characters between the backticks.
 * @returns The value the literal denotes.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` when the body is not JSON.
 */
function decodeJsonLiteral(where: Query, at: number, body: string): unknown {
    const json = body.replaceAll("\\`", "`");

    try {
        return JSON.parse(json) as unknown;
    } catch {
        throw badSelector(
            "bare-word-needs-quotes",
            `A literal between backticks must be JSON, so a bare word needs quotes: write \`"${json}"\` ` +
                `rather than \`${json}\``,
            where,
            at,
            { literal: json },
        );
    }
}

/**
 * Decode a quoted attribute name, which is a JSON string.
 * @param where - The expression being lexed, for the refusal.
 * @param at - The index of the opening quote.
 * @param quoted - The name with its quotes still on it.
 * @returns The name it denotes.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` when the escapes are not JSON's.
 */
function decodeQuotedName(where: Query, at: number, quoted: string): string {
    try {
        const decoded: unknown = JSON.parse(quoted);

        if (typeof decoded === "string") {
            return decoded;
        }
    } catch {
        // Falls through to the one refusal below, so both failures read the same way.
    }

    throw badSelector(
        "bad-quoted-name",
        `A quoted attribute name follows JSON's rules for a string, and ${quoted} does not`,
        where,
        at,
        {
            name: quoted,
        },
    );
}

/**
 * Turn an expression into tokens, refusing every JMESPath construct outside the subset.
 * @param where - The expression as it was typed.
 * @returns The tokens, ending with one of kind `end`.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` at the offset of anything unsupported.
 */
function tokenize(where: Query): readonly Token[] {
    const tokens: Token[] = [];
    let at = 0;

    while (at < where.length) {
        const character = where.charAt(at);

        if (/\s/.test(character)) {
            at++;
            continue;
        }

        rejectUnsupported(where, at, character);
        const lexed = lexToken(where, at, character) ?? rejectCharacter(where, at, character);
        tokens.push(loneValue(where, lexed, tokens.at(-1)) ?? lexed.token);
        at = lexed.next;
    }

    tokens.push({ kind: "end", text: "", at: where.length });

    return tokens;
}

/**
 * The value a lone `true`, `false` or `null` word stands for. A word inside a path (`data.false`,
 * `false.x`), a function's name and a quoted name (`"false"`) stay names.
 * @param where - The expression as it was typed.
 * @param lexed - The token and the offset after it.
 * @param lexed.token - The token.
 * @param lexed.next - The offset after it.
 * @param previous - The token before it.
 * @returns The literal, or undefined when the token is not a lone value word.
 */
function loneValue(
    where: Query,
    { token, next }: { token: Token; next: number },
    previous: Token | undefined,
): Token | undefined {
    const value = VALUE_WORDS.get(token.text);
    const quoted = where.charAt(token.at) === '"';
    const inPath = previous?.kind === "operator" && previous.text === ".";
    if (value === undefined || quoted || inPath || /^\s*[.(]/.test(where.slice(next))) {
        return undefined;
    }

    return { kind: "literal", text: "", value, at: token.at };
}

/**
 * Throw for a character that starts a JMESPath construct outside the subset.
 * @param where - The expression as it was typed.
 * @param at - The character's offset.
 * @param character - The character.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` when the construct is unsupported.
 */
function rejectUnsupported(where: Query, at: number, character: string): void {
    const unsupported = UNSUPPORTED_BY_CHARACTER[character];
    if (unsupported !== undefined) {
        throw badSelector("unsupported-syntax", `A selector does not support ${unsupported}`, where, at, {
            construct: unsupported,
        });
    }

    if (character === "|" && where.charAt(at + 1) !== "|") {
        throw badSelector("pipe-not-supported", "A selector does not support pipe expressions", where, at, {
            construct: "pipe expressions",
        });
    }

    if (character === "&" && where.charAt(at + 1) !== "&") {
        throw badSelector(
            "expression-reference-not-supported",
            "A selector does not support expression references",
            where,
            at,
            {
                construct: "expression references",
            },
        );
    }
}

/**
 * Lex the token that starts at one offset.
 * @param where - The expression as it was typed.
 * @param at - The token's offset.
 * @param character - The character at that offset.
 * @returns The token and the offset after it, or undefined when nothing lexes there.
 */
function lexToken(where: Query, at: number, character: string): { token: Token; next: number } | undefined {
    const operator = OPERATORS.find((candidate) => where.startsWith(candidate, at));
    if (operator === "-" && continuesIdentifier(where.charAt(at - 1)) && startsIdentifier(where.charAt(at + 1))) {
        // `results.min-cut.x` is a hyphenated name far more often than a subtraction.
        throw badSelector(
            "minus-needs-spaces",
            "A `-` between two names is read as subtraction: quote a hyphenated name, or put spaces round the minus",
            where,
            at,
        );
    }

    if (operator !== undefined) {
        return { token: { kind: "operator", text: operator, at }, next: at + operator.length };
    }

    if (character === "`") {
        const close = findClose(where, at, "`");
        const value = decodeJsonLiteral(where, at, where.slice(at + 1, close));
        return { token: { kind: "literal", text: "", value, at }, next: close + 1 };
    }

    if (character === "'") {
        const close = findClose(where, at, "'");
        const value = decodeRawString(where.slice(at + 1, close));
        return { token: { kind: "literal", text: "", value, at }, next: close + 1 };
    }

    if (character === '"') {
        const close = findClose(where, at, '"');
        const text = decodeQuotedName(where, at, where.slice(at, close + 1));
        return { token: { kind: "identifier", text, at }, next: close + 1 };
    }

    if (startsIdentifier(character)) {
        let end = at + 1;
        while (end < where.length && continuesIdentifier(where.charAt(end))) {
            end++;
        }

        return { token: { kind: "identifier", text: where.slice(at, end), at }, next: end };
    }

    return undefined;
}

/**
 * Throw for a character that starts no token.
 * @param where - The expression as it was typed.
 * @param at - The character's offset.
 * @param character - The character.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR`, always.
 */
function rejectCharacter(where: Query, at: number, character: string): never {
    if (/\d/.test(character)) {
        throw badSelector(
            "number-needs-backticks",
            "A number in a selector goes between backticks, so write `5` rather than 5",
            where,
            at,
            { character, ...suggestBackticks(where) },
        );
    }

    throw badSelector(
        "bad-character",
        `${JSON.stringify(character)} is not something a selector can contain`,
        where,
        at,
        {
            character,
        },
    );
}

// ---------------------------------------------------------------------------------------------
// The expression subset: the grammar
// ---------------------------------------------------------------------------------------------

/**
 * The grammar, written out, because a reader of this file should not have to infer it from the
 * functions below.
 *
 * ```
 * expression := or
 * or         := and ( "||" and )*
 * and        := comparison ( "&&" comparison )*
 * comparison := sum ( ("=="|"!="|"<"|"<="|">"|">=") sum )?
 * sum        := product ( ("+"|"-") product )*
 * product    := unary ( ("*"|"/") unary )*
 * unary      := "!" unary | "-" unary | operand
 * operand    := literal | path | "(" expression ")"
 * path       := name ( "." name )*
 * ```
 *
 * The shape follows JMESPath's own binding powers, so an accepted expression groups the way
 * JMESPath groups it: `||` is loosest, then `&&`, then the comparators, and `!` binds tighter
 * than all of them. A comparison does not chain, because JMESPath's does not either.
 *
 * Arithmetic is an addition to JMESPath's grammar, placed where JMESPath Community Edition places
 * it: tighter than the comparators, `*` and `/` tighter than `+` and `-`, each left to right. It
 * works on numbers only (see {@link compileArithmetic}).
 */
type CompareOperator = "!=" | "<" | "<=" | "==" | ">" | ">=";

/** The comparators, keyed by their text, so the parser recognizes one without a cast. */
const COMPARATORS: Readonly<Record<string, CompareOperator | undefined>> = Object.freeze({
    "!=": "!=",
    "<": "<",
    "<=": "<=",
    "==": "==",
    ">": ">",
    ">=": ">=",
} satisfies Record<CompareOperator, CompareOperator>);

/** Each arithmetic operator's work, keyed by its text, so the parser recognizes one without a cast. */
const ARITHMETIC: Readonly<Record<string, ((a: number, b: number) => number) | undefined>> = Object.freeze({
    "+": (a: number, b: number) => a + b,
    "-": (a: number, b: number) => a - b,
    "*": (a: number, b: number) => a * b,
    "/": (a: number, b: number) => a / b,
});

/** One node of a parsed selector expression. */
type ExpressionNode =
    | { readonly kind: "and"; readonly left: ExpressionNode; readonly right: ExpressionNode }
    | {
          readonly kind: "arithmetic";
          readonly operate: (a: number, b: number) => number;
          readonly left: ExpressionNode;
          readonly right: ExpressionNode;
      }
    | { readonly kind: "negate"; readonly operand: ExpressionNode }
    | {
          readonly kind: "compare";
          readonly operator: CompareOperator;
          readonly left: ExpressionNode;
          readonly right: ExpressionNode;
      }
    | { readonly kind: "group"; readonly inner: ExpressionNode }
    | { readonly kind: "literal"; readonly value: unknown }
    | { readonly kind: "not"; readonly operand: ExpressionNode }
    | { readonly kind: "or"; readonly left: ExpressionNode; readonly right: ExpressionNode }
    | { readonly kind: "path"; readonly path: Path; readonly at: number };

/** The parser's position in one expression. */
interface ParseState {
    /** The expression as it was typed, for every refusal. */
    readonly where: Query;
    /** The tokens. */
    readonly tokens: readonly Token[];
    /** Which token comes next. */
    index: number;
}

/**
 * The token the parser is looking at.
 * @param state - The parse state.
 * @returns The current token.
 */
function peek(state: ParseState): Token {
    return state.tokens[state.index];
}

/**
 * Whether the parser is looking at a particular operator.
 * @param state - The parse state.
 * @param text - The operator to look for.
 * @returns True when the current token is that operator.
 */
function atOperator(state: ParseState, text: string): boolean {
    const token = peek(state);

    return token.kind === "operator" && token.text === text;
}

/**
 * Parse one path: a name, then every `.name` that follows it.
 *
 * The segments are joined back into a dotted string, because that string IS the column key the
 * session stores the value under. `results.louvain.group` is one lookup, not a walk down three
 * objects, and `data."min-cut".partition` is the column `data.min-cut.partition`.
 * @param state - The parse state.
 * @returns The path node.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` for a function call, a dot with no name
 *     after it, or a quoted segment carrying a dot of its own.
 */
function parsePath(state: ParseState): ExpressionNode {
    const first = peek(state);
    const segments: string[] = [];

    for (;;) {
        const token = peek(state);

        if (token.kind === "operator" && token.text === "*") {
            throw refuseWildcard(state.where, token.at);
        }

        if (token.kind !== "identifier") {
            throw badSelector("dot-needs-name", "A `.` must be followed by an attribute name", state.where, token.at);
        }

        if (token.text.includes(".")) {
            throw badSelector(
                "name-contains-dot",
                `A quoted attribute name may not contain a dot: ${JSON.stringify(token.text)} would be ` +
                    "indistinguishable from two names",
                state.where,
                token.at,
                { segment: token.text },
            );
        }

        state.index++;

        if (atOperator(state, "(")) {
            throw badSelector(
                "function-not-supported",
                `A selector does not support functions, so ${token.text}(...) cannot be called here`,
                state.where,
                token.at,
                { construct: "functions", function: token.text },
            );
        }

        segments.push(token.text);

        if (!atOperator(state, ".")) {
            return { kind: "path", path: segments.join("."), at: first.at };
        }

        state.index++;
    }
}

/**
 * Parse a literal, a path, or a parenthesised expression.
 * @param state - The parse state.
 * @returns The operand node.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` when the token starts none of those.
 */
function parseOperand(state: ParseState): ExpressionNode {
    const token = peek(state);

    if (token.kind === "literal") {
        state.index++;

        return { kind: "literal", value: token.value };
    }

    if (token.kind === "identifier") {
        return parsePath(state);
    }

    if (atOperator(state, "(")) {
        state.index++;
        const inner = parseOr(state);

        if (!atOperator(state, ")")) {
            throw badSelector("unclosed-parenthesis", "A `(` is opened and never closed", state.where, token.at);
        }

        state.index++;

        return { kind: "group", inner };
    }

    if (atOperator(state, "*")) {
        throw refuseWildcard(state.where, token.at);
    }

    throw badSelector(
        "missing-operand",
        token.kind === "end"
            ? "The selector ends where an attribute name, a literal or a `(` should be"
            : `${JSON.stringify(token.text)} is where an attribute name, a literal or a \`(\` should be`,
        state.where,
        token.at,
    );
}

/**
 * Parse `!`, which binds tighter than everything else, including the dot.
 *
 * That is JMESPath's rule, and it is a trap: `!data.flag` means `(!data).flag` -- the field
 * `flag` of a boolean -- and not "the opposite of data.flag". Rather than quietly reading it the
 * way most people meant it, which would make an accepted selector mean something JMESPath does
 * not, it is refused with the parenthesised form to write instead.
 * @param state - The parse state.
 * @returns The unary node.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` when `!` is applied to a multi-part path.
 */
function parseUnary(state: ParseState): ExpressionNode {
    if (atOperator(state, "-")) {
        // Unlike `!`, a minus takes the whole path after it: `-data.a` is minus `data.a`.
        state.index++;
        return { kind: "negate", operand: parseUnary(state) };
    }

    if (!atOperator(state, "!")) {
        return parseOperand(state);
    }

    const bang = peek(state);
    state.index++;
    const operand = parseUnary(state);

    if (operand.kind === "path" && operand.path.includes(".")) {
        throw badSelector(
            "not-needs-parentheses",
            `In JMESPath \`!\` binds tighter than \`.\`, so !${operand.path} means (!${operand.path.split(".")[0]})` +
                `${operand.path.slice(operand.path.indexOf("."))} rather than the opposite of ${operand.path}. ` +
                `Write !(${operand.path}) for that`,
            state.where,
            bang.at,
            { path: operand.path },
        );
    }

    return { kind: "not", operand };
}

/**
 * The refusal for `*` where an operand or a name belongs: a JMESPath wildcard, not a product.
 * @param where - The expression.
 * @param at - The offset of the `*`.
 * @returns The error to throw.
 */
function refuseWildcard(where: Query, at: number): GraphtyError {
    return badSelector("unsupported-syntax", `A selector does not support ${WILDCARDS}`, where, at, {
        construct: WILDCARDS,
    });
}

/**
 * Parse a left-to-right run of arithmetic operators from one level.
 * @param state - The parse state.
 * @param operators - The operators this level reads.
 * @param next - The parser of the level that binds tighter.
 * @returns The node.
 */
function parseArithmetic(
    state: ParseState,
    operators: readonly string[],
    next: (state: ParseState) => ExpressionNode,
): ExpressionNode {
    let left = next(state);

    for (;;) {
        const token = peek(state);
        const operate =
            token.kind === "operator" && operators.includes(token.text) ? ARITHMETIC[token.text] : undefined;
        if (operate === undefined) {
            return left;
        }

        state.index++;
        left = { kind: "arithmetic", operate, left, right: next(state) };
    }
}

/**
 * Parse `*` and `/`.
 * @param state - The parse state.
 * @returns The node.
 */
function parseProduct(state: ParseState): ExpressionNode {
    return parseArithmetic(state, ["*", "/"], parseUnary);
}

/**
 * Parse `+` and `-`.
 * @param state - The parse state.
 * @returns The node.
 */
function parseSum(state: ParseState): ExpressionNode {
    return parseArithmetic(state, ["+", "-"], parseProduct);
}

/**
 * Parse a comparison, which does not chain.
 * @param state - The parse state.
 * @returns The comparison node, or its left side when there was no comparator.
 */
function parseComparison(state: ParseState): ExpressionNode {
    const left = parseSum(state);
    const token = peek(state);
    const operator = token.kind === "operator" ? COMPARATORS[token.text] : undefined;

    if (operator === undefined) {
        return left;
    }

    state.index++;

    return { kind: "compare", operator, left, right: parseSum(state) };
}

/**
 * Parse a run of `&&`.
 * @param state - The parse state.
 * @returns The node.
 */
function parseAnd(state: ParseState): ExpressionNode {
    let left = parseComparison(state);

    while (atOperator(state, "&&")) {
        state.index++;
        left = { kind: "and", left, right: parseComparison(state) };
    }

    return left;
}

/**
 * Parse a run of `||`.
 * @param state - The parse state.
 * @returns The node.
 */
function parseOr(state: ParseState): ExpressionNode {
    let left = parseAnd(state);

    while (atOperator(state, "||")) {
        state.index++;
        left = { kind: "or", left, right: parseAnd(state) };
    }

    return left;
}

/**
 * Invocation counts the counted-work tests read: `parses` is whole expressions parsed. A compiled
 * selector parses once, when its layer is added, and never while a repaint calls its predicate.
 * Internal; never reset here.
 */
export const predicateCounters = { parses: 0 };

/**
 * Parse a whole selector expression.
 * @param where - The expression as it was typed.
 * @returns The parsed tree.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` naming the offset of whatever is wrong.
 */
function parseExpression(where: Query): ExpressionNode {
    predicateCounters.parses++;
    const state: ParseState = { where, tokens: tokenize(where), index: 0 };
    const parsed = parseOr(state);
    const trailing = peek(state);

    if (trailing.kind !== "end") {
        throw badSelector(
            "trailing-input",
            `${JSON.stringify(trailing.text)} is left over at the end of the selector`,
            where,
            trailing.at,
        );
    }

    return parsed;
}

// ---------------------------------------------------------------------------------------------
// The expression subset: compiling a tree into a closure
// ---------------------------------------------------------------------------------------------

/** What one element's value for a subexpression is. */
type ValueReader = (index: number) => unknown;

/**
 * Every column path an expression reads, in the order it names them, without repeats. Parses
 * only: nothing is compiled against any columns.
 * @param where - The expression.
 * @returns The paths.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` when the expression does not parse.
 */
export function expressionPaths(where: Query): Path[] {
    const paths: Path[] = [];
    collectPaths(parseExpression(where), paths);
    return paths;
}

/**
 * Collect the column paths a tree reads, in the order it names them, without repeats.
 * @param node - The tree.
 * @param into - The list being built.
 */
function collectPaths(node: ExpressionNode, into: Path[]): void {
    switch (node.kind) {
        case "path":
            if (!into.includes(node.path)) {
                into.push(node.path);
            }

            return;
        case "group":
            collectPaths(node.inner, into);

            return;
        case "not":
        case "negate":
            collectPaths(node.operand, into);

            return;
        case "and":
        case "arithmetic":
        case "or":
        case "compare":
            collectPaths(node.left, into);
            collectPaths(node.right, into);

            return;
        default:
            return;
    }
}

/**
 * The leaf "carries a value for this path": the text test any value passes and no value fails.
 * @param path - The value path.
 * @returns The leaf.
 */
const hasValue = (path: Path): RuleTree => ({ kind: "text", reads: path, mode: "regex", text: "" });

/**
 * A path as a rule leaf names it: a bare column name (`minutes`) is the file column it reads
 * (`data.minutes`); a `data.` or `results.` path is itself.
 * @param path - The path as the expression wrote it.
 * @param bare - Whether a bare column name is read.
 * @returns The leaf's path, or undefined for a path a leaf does not read the same way.
 */
function leafPathOf(path: Path, bare: boolean): Path | undefined {
    if (/^(data|results)\./.test(path)) {
        return path;
    }
    // The node id and the element's own `graphty.` values are not file columns.
    return bare && isUnquotedName(path) && path !== "id" && path !== "graphty" ? `data.${path}` : undefined;
}

/**
 * The leaf an ordering comparison with a number reads as: `>=` and `<=` as a range, `>` as
 * "strictly above". `<` has no leaf that matches exactly the same elements.
 * @param operator - The comparison, written with the path on the left.
 * @param path - The leaf's path.
 * @param value - The number.
 * @returns The leaf, or undefined.
 */
function orderingRule(operator: CompareOperator, path: Path, value: number): RuleTree | undefined {
    switch (operator) {
        case ">=":
            return { kind: "range", attribute: path, min: value };
        case "<=":
            return { kind: "range", attribute: path, max: value };
        case ">":
            return { kind: "threshold", path, above: value };
        default:
            return undefined;
    }
}

/** The same comparison with its two sides swapped: `5 < x` is `x > 5`. */
const FLIPPED: Readonly<Record<CompareOperator, CompareOperator>> = Object.freeze({
    "==": "==",
    "!=": "!=",
    "<": ">",
    "<=": ">=",
    ">": "<",
    ">=": "<=",
});

/**
 * The rule leaf one parsed expression node reads as, or undefined when it has none.
 * @param node - The node.
 * @param comparisons - Whether ordering comparisons and bare column names are read too.
 * @returns The rule.
 */
function nodeRule(node: ExpressionNode, comparisons: boolean): RuleTree | undefined {
    if (node.kind === "group") {
        return nodeRule(node.inner, comparisons);
    }

    if (node.kind === "and") {
        const left = nodeRule(node.left, comparisons);
        const right = nodeRule(node.right, comparisons);
        return left === undefined || right === undefined ? undefined : { kind: "all", of: [left, right] };
    }

    if (node.kind !== "compare") {
        return undefined;
    }

    const literal = pickLiteral(node.left, node.right);
    const other = node.left.kind === "literal" ? node.right : node.left;
    const path = other.kind === "path" ? leafPathOf(other.path, comparisons) : undefined;
    if (literal === null || path === undefined) {
        return undefined;
    }

    const { value } = literal;
    if (node.operator !== "==" && node.operator !== "!=") {
        // A range leaf orders numbers only, so only a number literal has a rule form; an ordering
        // of strings stays an expression.
        const operator = node.left.kind === "literal" ? FLIPPED[node.operator] : node.operator;
        return comparisons && typeof value === "number" && Number.isFinite(value)
            ? orderingRule(operator, path, value)
            : undefined;
    }

    return equalityRule(node.operator, path, value);
}

/**
 * The rule leaf an equality comparison of a path with a literal reads as.
 * @param operator - `==` or `!=`.
 * @param path - The path compared.
 * @param value - The literal's value.
 * @returns The rule, or undefined when the literal has no exact rule form.
 */
function equalityRule(operator: "==" | "!=", path: Path, value: unknown): RuleTree | undefined {
    let leaf: RuleTree | undefined;
    if (value === null) {
        // `!= null` is the presence test; `== null` its opposite.
        return operator === "!=" ? hasValue(path) : { kind: "not", of: hasValue(path) };
    } else if (typeof value === "number") {
        leaf = { kind: "range", attribute: path, min: value, max: value };
    } else if (typeof value === "boolean") {
        leaf = { kind: "text", reads: path, mode: "exact", text: String(value), caseSensitive: true };
    }

    // ponytail: a string literal stays an expression: the text leaf folds spaces and accents.
    return leaf === undefined || operator === "==" ? leaf : { kind: "not", of: leaf };
}

/**
 * The rule tree an expression reads as, for an editor that draws rules: `results.route.onPath ==
 * \`true\`` is the leaf "onPath is true". Only the forms whose rule matches exactly the same
 * elements are read: equality with a number or a yes-or-no value, the presence test, and `&&` of
 * those, over a `data.` or `results.` path. With `comparisons`, also `>=` and `<=` with a number
 * (a range), `>` with a number ("strictly above") and a bare column name (`minutes`, which a rule
 * reads as `data.minutes`).
 * @param where - The expression.
 * @param comparisons - Whether to read ordering comparisons and bare column names too.
 * @returns The rule, or undefined when the expression has no exact rule form.
 */
export function expressionRule(where: Query, comparisons = false): RuleTree | undefined {
    try {
        return nodeRule(parseExpression(where), comparisons);
    } catch {
        return undefined;
    }
}

/** A literal a rule term can state. */
type TermValue = AiRuleTerm["values"][number];

/**
 * The comparisons of one `&&` or `||` chain, flattened through groups.
 * @param node - The node.
 * @param join - The chain's operator.
 * @returns The comparisons, or undefined when the chain holds anything else.
 */
function chainOf(node: ExpressionNode, join: "and" | "or"): ExpressionNode[] | undefined {
    if (node.kind === "group") {
        return chainOf(node.inner, join);
    }

    if (node.kind === join) {
        const left = chainOf(node.left, join);
        const right = chainOf(node.right, join);
        return left === undefined || right === undefined ? undefined : [...left, ...right];
    }

    return node.kind === "compare" ? [node] : undefined;
}

/**
 * One comparison as a term: a path on one side, a literal on the other.
 * @param node - The comparison.
 * @returns The term, or undefined for any other comparison.
 */
function termOf(node: ExpressionNode): AiRuleTerm | undefined {
    if (node.kind !== "compare") {
        return undefined;
    }

    const literal = pickLiteral(node.left, node.right);
    const other = node.left.kind === "literal" ? node.right : node.left;
    const { value } = literal ?? {};
    const plain = value === null || ["string", "number", "boolean"].includes(typeof value);
    if (literal === null || other.kind !== "path" || !plain) {
        return undefined;
    }

    const op = node.left.kind === "literal" ? FLIPPED[node.operator] : node.operator;
    return { column: other.path, op, values: [value as TermValue] };
}

/**
 * A rule in parts, for an application to word: each comparison of a column with a value, and
 * whether all or any must pass. Comparisons of one column by `==` joined by `||` (or by `!=` joined
 * by `&&`) fold into one term with several values.
 * @param where - The expression.
 * @returns The parts, or undefined for an expression they cannot state (`!`, a mix of `&&` and
 *     `||`, a comparison of two columns).
 */
export function ruleParts(where: Query): AiRule | undefined {
    let tree: ExpressionNode;
    try {
        tree = parseExpression(where);
    } catch {
        return undefined;
    }

    const either = chainOf(tree, "or");
    const join = either !== undefined && either.length > 1 ? "any" : "all";
    const chain = chainOf(tree, join === "any" ? "or" : "and");
    const terms = chain?.map(termOf);
    if (terms === undefined || terms.includes(undefined)) {
        return undefined;
    }

    const folding = join === "any" ? "==" : "!=";
    const folded: AiRuleTerm[] = [];
    for (const term of terms as AiRuleTerm[]) {
        const same = folded.find((each) => each.column === term.column && each.op === folding && term.op === folding);
        if (same === undefined) {
            folded.push(term);
        } else {
            folded[folded.indexOf(same)] = { ...same, values: [...same.values, ...term.values] };
        }
    }

    return { join: folded.length === 1 ? "all" : join, terms: folded };
}

/**
 * An expression with some of the paths it reads written another way, everything else kept as it
 * was typed: what a refusal or a check offers as the reader's own rule, corrected, or a rule
 * written with each column under the name a screen shows it by.
 *
 * ```ts
 * import { renamePaths } from "@graphty/graphty-element/session";
 *
 * renamePaths("graphty.degree > `30`", (path) => (path === "graphty.degree" ? "Degree" : undefined));
 * // "Degree > `30`"
 * ```
 * @param where - The expression.
 * @param rename - The new source for a path (given as the rule names it: a bare column name such
 * as `minutes`, or a dotted path), or undefined to keep it.
 * @returns The rewritten expression.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` for an expression that does not lex.
 * @since 3.35.0
 */
export function renamePaths(where: Query, rename: (path: Path) => Query | undefined): Query {
    const tokens = tokenize(where);
    const isDot = (token: Token | undefined): boolean => token?.kind === "operator" && token.text === ".";
    let out = "";
    let copied = 0;
    let next = 0;
    while (next < tokens.length) {
        const at = next;
        next = at + 1;
        if (tokens[at].kind !== "identifier" || isDot(tokens[at - 1])) {
            continue;
        }
        // A path: this name and every `.name` after it.
        const segments = [tokens[at].text];
        let last = at;
        while (isDot(tokens[last + 1]) && tokens[last + 2]?.kind === "identifier") {
            last += 2;
            segments.push(tokens[last].text);
        }
        const replacement = rename(segments.join("."));
        if (replacement !== undefined) {
            out += where.slice(copied, tokens[at].at) + replacement;
            copied = tokenEnd(where, tokens[last].at);
        }
        next = last + 1;
    }
    return out + where.slice(copied);
}

/**
 * An expression with every run its `results.<run>.<field>` paths name renamed, by token: a string
 * literal holding `results.x` is not a path and is left alone, and a renamed path is quoted where
 * a segment needs it (`results."min-cut".value`).
 *
 * ```ts
 * import { renameRunPaths } from "@graphty/graphty-element/session";
 *
 * renameRunPaths("results.louvain.group == `3`", (run) => (run === "louvain" ? "ns__louvain" : undefined));
 * // "results.ns__louvain.group == `3`"
 * ```
 * @param where - The expression.
 * @param rename - The new name of a run, or undefined to keep it.
 * @returns The rewritten expression.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` for an expression that does not lex.
 */
export function renameRunPaths(where: Query, rename: (run: string) => string | undefined): Query {
    return renamePaths(where, (path) => {
        const renamed = renameRunInPath(path, rename);
        return renamed === path ? undefined : quotePath(renamed);
    });
}

/**
 * A raw path (never quoted) with the run a `results.<run>.<field>` path names renamed; any other
 * path comes back as it was.
 * @param path - The raw path.
 * @param rename - The new name of a run, or undefined to keep it.
 * @returns The path.
 */
export function renameRunInPath(path: Path, rename: (run: string) => string | undefined): Path {
    if (!path.startsWith("results.")) {
        return path;
    }

    const rest = path.slice("results.".length);
    const dot = rest.indexOf(".");
    const run = dot < 0 ? rest : rest.slice(0, dot);
    const renamed = run === "" ? undefined : rename(run);
    return renamed === undefined ? path : `results.${renamed}${rest.slice(run.length)}`;
}

/** The roots a path may start with (spec 4.8.1 rule 1). */
const ROOT = /^(data|results|graphty|_source)\./;

/**
 * A version 1 expression as version 2 writes it: every bare number put between backticks, and
 * `data.` put before each path whose first segment is not a root. An expression that still does
 * not lex comes back as written, and is refused when it is read.
 * @param where - The version 1 expression.
 * @returns The version 2 expression.
 */
export function v1Expression(where: Query): Query {
    try {
        return renamePaths(backtickNumbers(where), (path) => (ROOT.test(path) ? undefined : quotePath(`data.${path}`)));
    } catch (error) {
        if (error instanceof GraphtyError && error.code === "E_BAD_SELECTOR") {
            return where;
        }

        throw error;
    }
}

/**
 * Compile a tree into the closure that reads one element's value for it.
 *
 * A path reads its column and normalizes an absent value to null, because that is what JMESPath
 * calls a field that is not there, and every comparison below is written against that.
 * @param node - The tree.
 * @param columns - Where to read values.
 * @returns The reader.
 */
function compileValue(node: ExpressionNode, columns: ElementColumns): ValueReader {
    switch (node.kind) {
        case "path": {
            const { path } = node;
            const { value } = columns;

            return (index): unknown => {
                const read = value(index, path);

                return read === undefined ? null : read;
            };
        }
        case "literal": {
            const { value } = node;

            return (): unknown => value;
        }
        case "group":
            return compileValue(node.inner, columns);
        case "not": {
            const operand = compileValue(node.operand, columns);

            return (index): boolean => !isTruthy(operand(index));
        }
        case "and": {
            const left = compileValue(node.left, columns);
            const right = compileValue(node.right, columns);

            return (index): unknown => {
                const answer = left(index);

                return isTruthy(answer) ? right(index) : answer;
            };
        }
        case "or": {
            const left = compileValue(node.left, columns);
            const right = compileValue(node.right, columns);

            return (index): unknown => {
                const answer = left(index);

                return isTruthy(answer) ? answer : right(index);
            };
        }
        case "arithmetic":
            return compileArithmetic(node.operate, compileValue(node.left, columns), compileValue(node.right, columns));
        case "negate":
            return compileArithmetic(
                (a) => -a,
                compileValue(node.operand, columns),
                () => 0,
            );
        default:
            return compileComparison(node.operator, node.left, node.right, columns);
    }
}

/**
 * Compile arithmetic. It works on numbers only, with no coercion: an operand that is not a number
 * (a string such as `'3'`, a boolean, a list, or no value at all) makes the answer null, and so
 * does an answer that is not a finite number, so dividing by zero answers null rather than
 * Infinity. Null is no value: a computed column leaves the element without one, and a selector
 * does not match it.
 * @param operate - The operator's work.
 * @param left - Reads the left operand.
 * @param right - Reads the right operand.
 * @returns The reader.
 */
function compileArithmetic(
    operate: (a: number, b: number) => number,
    left: ValueReader,
    right: ValueReader,
): ValueReader {
    return (index): number | null => {
        const a = left(index);
        const b = right(index);
        if (typeof a !== "number" || typeof b !== "number") {
            return null;
        }

        const answer = operate(a, b);
        return Number.isFinite(answer) ? answer : null;
    };
}

/** The four ordering comparisons, so the compiled closure holds one function and no branch. */
const ORDERINGS: Readonly<Record<"<" | "<=" | ">" | ">=", (a: number, b: number) => boolean>> = Object.freeze({
    "<": (a, b) => a < b,
    "<=": (a, b) => a <= b,
    ">": (a, b) => a > b,
    ">=": (a, b) => a >= b,
});

/**
 * The literal side of a comparison, when exactly one side is a literal.
 * @param left - The comparison's left side.
 * @param right - Its right side.
 * @returns The literal node, or null when neither side is one.
 */
function pickLiteral(left: ExpressionNode, right: ExpressionNode): { readonly value: unknown } | null {
    if (left.kind === "literal") {
        return left;
    }

    if (right.kind === "literal") {
        return right;
    }

    return null;
}

/**
 * Compile a comparison, taking the cheap road whenever one side is a literal.
 *
 * Two of those roads matter. `<path> != \`null\`` and `<path> == \`null\`` are the presence test
 * in disguise -- they are half of every selector the element ships -- so they compile to
 * {@link ElementColumns.has}, which a columnar store can answer from a presence bitmap without
 * materializing the value. And an equality against a primitive compiles to `===` rather than to
 * a structural walk, because a structural walk on a number is three type checks for nothing.
 * @param operator - Which comparison.
 * @param left - Its left side.
 * @param right - Its right side.
 * @param columns - Where to read values.
 * @returns The reader, whose answer is a boolean for `==` and `!=` and may be null for an
 *     ordering comparison of something that is not a number.
 */
function compileComparison(
    operator: CompareOperator,
    left: ExpressionNode,
    right: ExpressionNode,
    columns: ElementColumns,
): ValueReader {
    if (operator === "==" || operator === "!=") {
        const wanted = operator === "==";
        const leftIsLiteral = left.kind === "literal";
        const constant = pickLiteral(left, right);
        const other = leftIsLiteral ? right : left;

        if (constant !== null && constant.value === null && other.kind === "path") {
            const { path } = other;
            const { has } = columns;

            return (index): boolean => has(index, path) !== wanted;
        }

        const readLeft = compileValue(left, columns);
        const readRight = compileValue(right, columns);

        if (constant !== null && constant.value !== null && typeof constant.value !== "object") {
            const { value } = constant;
            const read = leftIsLiteral ? readRight : readLeft;

            return (index): boolean => (read(index) === value) === wanted;
        }

        return (index): boolean => deepEquals(readLeft(index), readRight(index)) === wanted;
    }

    const readLeft = compileValue(left, columns);
    const readRight = compileValue(right, columns);
    const compare = ORDERINGS[operator];

    return (index): boolean | null => {
        const a = readLeft(index);
        const b = readRight(index);

        // Two numbers order numerically and two strings by code point (spec 4.8.2 rule 5); any
        // other pair answers null, which is false.
        if (typeof a === "number" && typeof b === "number") {
            return compare(a, b);
        }

        return typeof a === "string" && typeof b === "string" ? compare(codePointOrder(a, b), 0) : null;
    };
}

/**
 * The order of two strings by Unicode code point, which is not JavaScript's `<` on strings: that
 * compares UTF-16 code units, and puts a character above U+FFFF below U+FFFF.
 * @param a - One string.
 * @param b - The other.
 * @returns -1, 0 or 1.
 */
function codePointOrder(a: string, b: string): number {
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
        const x = a.codePointAt(i) ?? 0;
        const y = b.codePointAt(j) ?? 0;
        if (x !== y) {
            return x < y ? -1 : 1;
        }

        i += x > 0xffff ? 2 : 1;
        j += y > 0xffff ? 2 : 1;
    }

    if (i < a.length) {
        return 1;
    }

    return j < b.length ? -1 : 0;
}

/**
 * Compile a tree into the boolean test a repaint runs.
 *
 * A comparison and a `!` already answer a boolean, so their reader is the test. Everything else
 * is weighed by JMESPath's truthiness on the way out.
 * @param node - The tree.
 * @param columns - Where to read values.
 * @returns The test.
 */
function compileTest(node: ExpressionNode, columns: ElementColumns): ElementPredicate {
    switch (node.kind) {
        case "compare":
        case "not": {
            const read = compileValue(node, columns);

            return (index): boolean => read(index) === true;
        }
        case "group":
            return compileTest(node.inner, columns);
        case "and": {
            const left = compileTest(node.left, columns);
            const right = compileTest(node.right, columns);

            return (index): boolean => left(index) && right(index);
        }
        case "or": {
            const left = compileTest(node.left, columns);
            const right = compileTest(node.right, columns);

            return (index): boolean => left(index) || right(index);
        }
        default: {
            const read = compileValue(node, columns);

            return (index): boolean => isTruthy(read(index));
        }
    }
}

/**
 * Write a column key as a path an expression selector reads back as the same key.
 *
 * A segment is only an unquoted name when it is a letter or an underscore followed by letters,
 * digits and underscores; anything else has to be written as a quoted name, which is what the
 * grammar provides double quotes for. A run's column key is `results.<algorithm>_<random>.<field>`
 * and a great many algorithm names carry a hyphen -- "min-cut", "shortest-path",
 * "bipartite-matching" -- so a key pasted into an expression unquoted lexes the hyphen as
 * arithmetic and the whole selector is refused. That is not a hypothetical: it took the picture
 * off every highlight-shaped algorithm whose name has a hyphen in it.
 *
 * Published so that nobody outside the element has to rediscover that. Any path going into an
 * expression goes through here first -- a result path, an attribute path, anything:
 *
 * ```ts
 * import { quotePath, resultPath } from "@graphty/graphty-element/session";
 *
 * const layer = {
 *     selector: { match: "expression", where: `${quotePath(resultPath(run.id, "value"))} >= \`3\`` },
 * };
 * ```
 *
 * Takes a PATH and gives back expression source, so it is applied exactly once, to the raw key:
 * running it over its own output would quote the quotes. Nothing throws and a path that needed
 * no quoting comes back unchanged, so it costs nothing to call on a path that turns out to be
 * plain.
 * @param path - The column key.
 * @returns The same key, with every segment that is not an unquoted name written as a JSON string.
 */
export function quotePath(path: Path): Query {
    return path
        .split(".")
        .map((segment) => (isUnquotedName(segment) ? segment : JSON.stringify(segment)))
        .join(".");
}

/**
 * Write a column key as the shortest text a rule reads back as that column.
 *
 * A rule reads a bare name as a file column -- `minutes` is the column `data.minutes` -- so a
 * data column whose name needs no quotes comes back as that bare name. Anything else (a name
 * with a dot, a hyphen or a space, or a key outside `data.`, such as a run's result) comes back
 * as {@link quotePath} writes it, so the rule still names exactly that column.
 *
 * ```ts
 * import { rulePath } from "@graphty/graphty-element/session";
 *
 * rulePath("data.minutes"); // "minutes"
 * rulePath("data.min-cut"); // 'data."min-cut"'
 * ```
 * @param path - The column key.
 * @returns Expression source naming the same column.
 */
export function rulePath(path: Path): Query {
    const bare = path.startsWith("data.") ? path.slice("data.".length) : "";
    return isUnquotedName(bare) && !VALUE_WORDS.has(bare) ? bare : quotePath(path);
}

/**
 * The value path a rule leaf tests: `attribute` for `range` and `categories`, `path` for
 * `threshold`, `same-value` and `by-size`, and `reads` for `text`. Every other leaf reads no
 * column -- a `text` leaf reading the node's `"id"`, an `expression`, a `state`, a `measure` (it tests an
 * algorithm's field, not a path), a structural or membership leaf -- and neither does an `all`,
 * `any` or `not`, which hold leaves rather than test a value; for those it returns undefined.
 * A leaf kind added later is placed here before the package compiles.
 *
 * ```ts
 * import { ruleValuePath } from "@graphty/graphty-element/session";
 *
 * ruleValuePath({ kind: "range", attribute: "data.age", min: 18 }); // "data.age"
 * ruleValuePath({ kind: "degree", min: 2 }); // undefined
 * ```
 * @param rule - The rule leaf.
 * @returns The path it reads, or undefined.
 * @since 3.40.0
 */
export function ruleValuePath(rule: RuleTree): Path | undefined {
    switch (rule.kind) {
        case "range":
        case "categories":
            return rule.attribute;
        case "threshold":
        case "same-value":
        case "by-size":
            return rule.path;
        case "text":
            return rule.reads === "id" ? undefined : rule.reads;
        case "expression":
        case "degree":
        case "component":
        case "neighborhood":
        case "isolated":
        case "self-loop":
        case "repeated-edge":
        case "edges":
        case "member":
        case "item":
        case "source":
        case "union":
        case "hops":
        case "touching":
        case "nonempty":
        case "measure":
        case "state":
        case "all":
        case "any":
        case "not":
            return undefined;
        default: {
            const unhandled: never = rule;
            return unhandled;
        }
    }
}

/**
 * Whether a path segment can be written in an expression without quotes.
 * @param segment - One segment of a column key.
 * @returns True when the lexer would read the whole segment as one identifier.
 */
function isUnquotedName(segment: string): boolean {
    if (segment === "" || !startsIdentifier(segment[0])) {
        return false;
    }

    for (let at = 1; at < segment.length; at++) {
        if (!continuesIdentifier(segment[at])) {
            return false;
        }
    }

    return true;
}

// ---------------------------------------------------------------------------------------------
// The compiled forms
// ---------------------------------------------------------------------------------------------

/**
 * The predicate for `{match:"has"}`: one column presence test, and the reason `encode()` writes
 * this selector rather than an expression.
 * @param columns - Where to read values.
 * @param path - The column path.
 * @returns The test.
 */
export function hasPredicate(columns: ElementColumns, path: Path): ElementPredicate {
    const { has } = columns;

    return (index): boolean => has(index, path);
}

/**
 * The predicate for `{match:"ids"}`: a set membership test against the ids the layer named.
 *
 * An id is resolved the way `session.data.node()` resolves it: the exact id first, and the other
 * spelling of an integer id (`"1"` for node `1`) only when the graph holds no element under the
 * exact one. So `["1"]` paints node `1` on a graph loaded from karate.gml, and on a graph holding
 * both `1` and `"1"` it paints `"1"` alone.
 *
 * The id is read per element rather than the ids being resolved to dense indices once, so that
 * the predicate survives a freeze that remaps the index space instead of painting whichever
 * elements moved into the remembered rows.
 * @param columns - Where to read ids.
 * @param ids - The ids the layer named.
 * @returns The test.
 */
export function idsPredicate(columns: ElementColumns, ids: ReadonlySet<EdgeId | NodeId>): ElementPredicate {
    const { idOf } = columns;

    if (idOf === null) {
        throw new GraphtyError({
            code: "E_UNSUPPORTED",
            message:
                'This session cannot evaluate an "ids" selector, because it cannot say which id sits at which ' +
                "row. Painting the layer anyway would color elements it never named.",
            source: "style",
            details: { match: "ids" },
        });
    }

    const { indexOf } = columns;
    // Only a named id that has another spelling can match a row by that other spelling, so a
    // layer naming none of them keeps the plain membership test.
    if (indexOf === null || ![...ids].some((id) => otherIdSpelling(id) !== undefined)) {
        return (index): boolean => ids.has(idOf(index));
    }

    return (index): boolean => {
        const id = idOf(index);
        if (ids.has(id)) {
            return true;
        }

        // The row's id under its other spelling was named: it is this row's only when the graph
        // holds no element under that spelling exactly, which is what the lookup answers.
        const other = otherIdSpelling(id);
        return other !== undefined && ids.has(other) && indexOf(other) === index;
    };
}

/**
 * The predicate for `{match:"top"}`: the element's value is at or above the top's cut.
 *
 * The cut is asked for per element rather than settled here, because a run that finishes or
 * re-runs after the layer was added publishes a new ranking, and a cut captured now would go on
 * painting the old top.
 * @param columns - Where to read values.
 * @param path - The column path.
 * @param cutOf - The lowest value in the top, or undefined when nothing is in it.
 * @returns The test.
 */
export function topPredicate(columns: ElementColumns, path: Path, cutOf: () => number | undefined): ElementPredicate {
    const { value } = columns;

    return (index): boolean => {
        const cut = cutOf();
        if (cut === undefined) {
            return false;
        }

        const read = value(index, path);

        return typeof read === "number" && Number.isFinite(read) && read >= cut;
    };
}

/**
 * The predicate for `{match:"member"}`: one bit test by index against the scope's live bitmap,
 * read per element so the layer follows the scope without being compiled again.
 * @param live - The scope's live membership.
 * @param target - Which half the layer paints.
 * @returns The test.
 */
export function scopePredicate(live: LiveScope, target: SelectorTarget): ElementPredicate {
    return (index): boolean => {
        const bits = live.bits(target);

        return bits !== null && maskTest(bits, index);
    };
}

/**
 * The predicate for `{match:"hover"}`: whether an element is the hovered node, or in its
 * neighborhood, or -- inverted -- outside it while a node is hovered. Reads the pointer's state at
 * each call, so the compiled layer follows the pointer without being compiled again.
 * @param hover - The hovered node's neighborhood now, or null.
 * @param target - Which half the layer paints.
 * @param reach - The node alone, or it and its neighbors.
 * @param invert - Whether the layer paints everything else while a node is hovered.
 * @returns The test.
 */
export function hoverPredicate(
    hover: () => LiveHover | null,
    target: SelectorTarget,
    reach: "node" | "neighbors",
    invert: boolean,
): ElementPredicate {
    return (index): boolean => {
        const now = hover();
        if (now === null) {
            return false;
        }

        let inside: boolean;
        if (target === "edge") {
            inside = now.edges[index] === 1;
        } else {
            inside = reach === "node" ? index === now.node : now.neighbors[index] === 1;
        }

        return inside !== invert;
    };
}

/**
 * Parse an expression and refuse one that reads no attribute.
 * @param where - The expression as it was typed.
 * @returns The tree and the column paths it reads.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` when the expression does not parse, uses a
 *     JMESPath construct the subset does not implement, or reads no attribute.
 */
function parseReading(where: Query): { readonly parsed: ExpressionNode; readonly paths: readonly Path[] } {
    const parsed = parseExpression(where);
    const paths: Path[] = [];
    collectPaths(parsed, paths);

    // An expression that reads no attribute answers the same for every element, so it either
    // paints the whole graph or nothing -- a mistake either way. The usual one is an expression
    // wrapped whole in single quotes, which is a raw string and therefore always true.
    if (paths.length === 0) {
        let root = parsed;
        while (root.kind === "group") {
            root = root.inner;
        }

        const quoted = root.kind === "literal" && typeof root.value === "string";
        throw badSelector(
            quoted ? "quoted-whole-expression" : "reads-no-attribute",
            quoted
                ? "The selector is a quoted string literal, which is always true, so it would match every element. " +
                      "Remove the outer quotes so it is read as an expression"
                : "The selector reads no attribute of the element, so it answers the same for every element. " +
                      'Write { match: "everything" } for a layer that really is meant to paint the whole graph',
            where,
            0,
            { constant: true },
        );
    }

    return { parsed, paths: Object.freeze(paths) };
}

/**
 * Parse and compile `{match:"expression"}`.
 *
 * The parse happens HERE, once, when the layer is added or updated. An expression that is not in
 * the subset is refused at this call, in front of whoever typed it, rather than failing per
 * element later where nothing would report it.
 * @param where - The expression as it was typed.
 * @param columns - Where to read values.
 * @returns The test and the column paths it reads.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` when the expression does not parse or
 *     uses a JMESPath construct the subset does not implement.
 */
export function compileExpressionPredicate(
    where: Query,
    columns: ElementColumns,
): { readonly paths: readonly Path[]; readonly test: ElementPredicate } {
    const { parsed, paths } = parseReading(where);
    return { paths, test: compileTest(parsed, columns) };
}

/**
 * Parse and compile an expression into what it READS for one element, rather than whether it
 * matches: `data.nickname || data.name` gives the nickname, else the name, by JMESPath's rules. A
 * computed column (`session.data.derive`) is one of these. Same subset, same refusals.
 * @param where - The expression as it was typed.
 * @param columns - Where to read values.
 * @returns The reader, which answers null for nothing, and the column paths it reads.
 * @throws A `GraphtyError` with code `E_BAD_SELECTOR` as {@link compileExpressionPredicate} does.
 */
export function compileExpressionValue(
    where: Query,
    columns: ElementColumns,
): { readonly paths: readonly Path[]; readonly value: (index: number) => unknown } {
    const { parsed, paths } = parseReading(where);
    return { paths, value: compileValue(parsed, columns) };
}
