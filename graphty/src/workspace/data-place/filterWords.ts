/**
 * The Filters section's words (design/data/filter-cards.md section 5). Every count is
 * graphty-element's (`visibility.summary`, `visibility.conditionCounts`); every word is the app's.
 */

import type { HistoryCode, NodeId, RuleTree, TextMatchMode } from "@graphty/graphty-element/session";

import { formatCount } from "../settings/numberFormat";

/** What the words read from the session: an attribute's name and a node's name. */
export interface Namer {
    readonly attribute: (path: string) => string;
    readonly node: (id: NodeId) => string;
    /** One value of a path in words (a yes-or-no as Yes or No); absent writes it as it is. */
    readonly value?: (path: string, value: string) => string;
    /** A load's name, by its `data.sources()` key; absent writes the key. */
    readonly source?: (key: string) => string;
}

/**
 * A rule as one sentence: "weight is at least 4", "in the largest component", "within 2 hops of Ava".
 * @param rule - the rule.
 * @param names - reads attribute and node names.
 * @returns the sentence.
 */
export function ruleWords(rule: RuleTree, names: Namer): string {
    switch (rule.kind) {
        case "range":
            return rangeWords(rule, names);
        case "categories":
            return `${names.attribute(rule.attribute)} is ${rule.values
                .map((value) => names.value?.(rule.attribute, value) ?? value)
                .join(" or ")}`;
        case "text":
            return textWords(rule, names);
        case "threshold": {
            const name = names.attribute(rule.path);
            return rule.top === undefined
                ? `${name} is above ${String(rule.above ?? "")}`
                : `${name} is among the highest ${String(rule.top)}`;
        }
        case "not":
            // "Has no value" is the one negation a condition card makes.
            return rule.of.kind === "text" && rule.of.mode === "regex" && rule.of.text === ""
                ? `${names.attribute(rule.of.reads)} has no value`
                : `not: ${ruleWords(rule.of, names)}`;
        case "any":
            return rule.of.map((each) => ruleWords(each, names)).join(" or ");
        case "all":
            return rule.of.map((each) => ruleWords(each, names)).join(" and ");
        case "member":
            return rule.of === "largest-component" ? "in the largest component" : "in a set";
        case "degree":
            return degreeWords(rule);
        case "isolated":
            return "Isolated";
        case "self-loop":
            return "Self-loops";
        case "repeated-edge":
            return "Repeated edges";
        case "component":
            return `in component ${String(rule.id)}`;
        case "source":
            return `from ${rule.sources.map((key) => names.source?.(key) ?? key).join(" or ")}`;
        case "neighborhood": {
            // The hop count leads: a cut row still tells two steps on the same node apart.
            const who = rule.seeds.length === 1 ? names.node(rule.seeds[0]) : `${String(rule.seeds.length)} nodes`;
            const way = { in: "into ", out: "out from ", all: "of " }[rule.direction ?? "all"];
            return `within ${String(rule.depth)} ${rule.depth === 1 ? "hop" : "hops"} ${way}${who}`;
        }
        case "union": {
            // A selection built from steps: each group's steps in order, the groups joined by "or".
            // A group starting with nothing reads its first Add as the rule itself ("degree 6 to 10").
            const verbs = { add: "add", keep: "keep", except: "except" } as const;
            const groups = rule.branches.map((branch) =>
                branch.steps
                    .map((step, at) => {
                        const words = ruleWords(step.rule, names);
                        return at === 0 && branch.start !== "all" && step.op === "add"
                            ? words
                            : `${verbs[step.op]} ${words}`;
                    })
                    .join(", "),
            );
            return groups.filter((each) => each !== "").join(" or ") || "a selection";
        }
        default:
            return "a rule";
    }
}

/**
 * A degree leaf as its step's row says it: "Degree min 4", "Degree 3 to 7", "In degree max 2".
 * @param rule - the leaf.
 * @returns the words.
 */
function degreeWords(rule: Extract<RuleTree, { kind: "degree" }>): string {
    const name = { in: "In degree", out: "Out degree" }[rule.direction as string] ?? "Degree";
    if (rule.min !== undefined && rule.max !== undefined) {
        return `${name} ${formatCount(rule.min)} to ${formatCount(rule.max)}`;
    }
    if (rule.min !== undefined) {
        return `${name} min ${formatCount(rule.min)}`;
    }
    return rule.max === undefined ? name : `${name} max ${formatCount(rule.max)}`;
}

/**
 * A range leaf as a sentence: "weight is between 1 and 4", "weight is at least 4".
 * @param rule - the leaf.
 * @param names - reads attribute names.
 * @returns the sentence.
 */
function rangeWords(rule: Extract<RuleTree, { kind: "range" }>, names: Namer): string {
    const name = names.attribute(rule.attribute);
    if (rule.min !== undefined && rule.max !== undefined) {
        return `${name} is between ${String(rule.min)} and ${String(rule.max)}`;
    }
    if (rule.min !== undefined) {
        return `${name} is at least ${String(rule.min)}`;
    }
    return rule.max === undefined ? `${name} has a value` : `${name} is at most ${String(rule.max)}`;
}

/** A text test in words, by its mode. */
const TEXT_MODE_WORDS: Readonly<Record<TextMatchMode, string>> = {
    substring: "contains",
    "starts-with": "starts with",
    "ends-with": "ends with",
    exact: "is",
    regex: "matches",
};

/**
 * A text leaf as a sentence: "name contains Mme", "email has a value".
 * @param rule - the leaf.
 * @param names - reads attribute names and values.
 * @returns the sentence.
 */
function textWords(rule: Extract<RuleTree, { kind: "text" }>, names: Namer): string {
    const name = names.attribute(rule.reads);
    if (rule.mode === "regex" && rule.text === "") {
        return `${name} has a value`;
    }
    const value = names.value?.(rule.reads, rule.text) ?? rule.text;
    return `${name} ${TEXT_MODE_WORDS[rule.mode]} ${value}`;
}

/**
 * The header chip's name and tooltip, in the same words: how much is showing and which cards are
 * on ("Filter: 9 of 22 nodes, filtered by "kind is agency"").
 * @param words - the chip's own words, from `chipWords`.
 * @param on - the words of the cards that are on.
 * @returns the words.
 */
export function chipName(words: string, on: readonly string[]): string {
    const cards = on.map((card) => `"${card}"`).join(", ");
    return `Filter: ${words}, filtered by ${cards}`;
}

/** How much of the graph is showing, as the element's summary has it. */
interface Showing {
    readonly visibleNodes: number;
    readonly totalNodes: number;
    readonly visibleEdges: number;
    readonly totalEdges: number;
}

/**
 * The header chip: "9 of 22 nodes", and the edges too ("9 of 22 nodes, 20 of 41 edges") while a
 * card that is on hides edges by an edge value.
 * @param showing - the element's visibility summary.
 * @param edges - whether the edges are named too.
 * @returns the words.
 */
export function chipWords(showing: Showing, edges = false): string {
    const nodes = `${formatCount(showing.visibleNodes)} of ${formatCount(showing.totalNodes)} nodes`;
    return edges ? `${nodes}, ${formatCount(showing.visibleEdges)} of ${formatCount(showing.totalEdges)} edges` : nodes;
}

/**
 * The status line after a filter change: "Filter on: 9 of 22 nodes, 14 edges", or "Filter off"
 * once no card hides anything.
 * @param on - whether a card that hides is on.
 * @param showing - the element's visibility summary.
 * @returns the words.
 */
export function statusWords(on: boolean, showing: Showing): string {
    return on ? `Filter on: ${chipWords(showing)}, ${formatCount(showing.visibleEdges)} edges` : "Filter off";
}

/** What each filter history code did, as Undo and Redo name it. */
const DID: Partial<Record<HistoryCode, string>> = {
    "visibility.step-add": "adding",
    "visibility.step-edit": "editing",
    "visibility.step-on": "turning on",
    "visibility.step-off": "turning off",
    "visibility.step-remove": "deleting",
    "visibility.condition-add": "adding",
    "visibility.condition-edit": "editing",
    "visibility.condition-on": "turning on",
    "visibility.condition-off": "turning off",
    "visibility.condition-remove": "deleting",
};

/**
 * A filter change as Undo and Redo name it: `turning off the filter "weight is at least 4"`. It
 * says "the filter", since a style layer may hold the same words as its name.
 * @param code - the history step's code.
 * @param words - the card's words.
 * @returns the words, or null for a code that is not one card's.
 */
export function filterChangeWords(code: HistoryCode, words: string): string | null {
    const did = DID[code];
    return did === undefined ? null : `${did} the filter "${words}"`;
}
