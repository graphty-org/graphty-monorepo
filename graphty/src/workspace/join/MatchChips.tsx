import { EntityChip } from "@graphty/compact-mantine";
import type { JoinChoices, JoinReport } from "@graphty/graphty-element/session";
import { Text } from "@mantine/core";
import React from "react";

import { formatNumber } from "../inspector/words";
import { LabeledChoice } from "../LabeledChoice";
import { type JoinShow, shownChips } from "./shownChips";

/** Props for MatchChips. */
interface MatchChipsProps {
    /** The chips row's id: the screen's description. */
    id: string;
    /** The element's counts for the join as chosen. */
    report: JoinReport;
    /** The join as chosen. */
    choices: JoinChoices;
    /** Takes changed choices (Keep first, Keep both). */
    onChange: (choices: JoinChoices) => void;
    /** What the Show choice narrows the tables to now. */
    show: JoinShow;
    /** Takes a new Show. */
    onShow: (show: JoinShow) => void;
    /** Whether the repeated-key warning was ignored. */
    repeatedIgnored: boolean;
    /** Ignores the repeated-key warning. */
    onIgnoreRepeated: () => void;
}

/**
 * A count with its noun, singular for one.
 * @param count - the count.
 * @param one - the noun for one.
 * @param many - the noun for more.
 * @returns the words, such as "1 repeated key".
 */
function counted(count: number, one: string, many: string): string {
    return `${formatNumber(count)} ${count === 1 ? one : many}`;
}

/**
 * One labeled choice of the row, as a list item.
 * @param props - Component props, as {@link LabeledChoice} takes them
 * @returns the item
 */
function ChoiceItem(props: Readonly<React.ComponentProps<typeof LabeledChoice>>): React.JSX.Element {
    return (
        <li className="jn-choice">
            <LabeledChoice size="xs" {...props} />
        </li>
    );
}

/** The words of the count each Show narrows the tables to. */
const SHOW_WORDS: Readonly<Record<Exclude<JoinShow, null>, (report: JoinReport) => string>> = {
    added: (report) => counted(report.newEdges, "edge added", "edges added"),
    "new-end": (report) => counted(report.newNodes, "new node", "new nodes"),
    matched: (report) => `${formatNumber(report.matched)} matched`,
    "not-in-graph": (report) => `${formatNumber(report.notInGraph)} not in graph`,
    "without-value": (report) => `${formatNumber(report.withoutValue)} no value`,
};

/**
 * The counts no Show narrows to: facts, not choices. Each is a count in its node or edge chip, then
 * plain words, never words in a pill (owner, 2026-11-07).
 * @param props - Component props
 * @param props.report - the element's counts
 * @param props.choices - the join as chosen
 * @param props.toggles - the counts the Show choice holds
 * @returns the chips
 */
function CountFacts({
    report,
    choices,
    toggles,
}: Readonly<{ report: JoinReport; choices: JoinChoices; toggles: readonly JoinShow[] }>): React.JSX.Element {
    const shape = choices.shape ?? "node-values";
    const edges = shape === "edges";
    const kind = shape === "edge-values" ? "edge" : "node";
    return (
        <>
            {!edges && !toggles.includes("matched") ? (
                <li>
                    <EntityChip kind={kind}>{formatNumber(report.matched)}</EntityChip> matched
                </li>
            ) : null}
            {!edges && report.withoutValue > 0 && !toggles.includes("without-value") ? (
                <li>
                    <EntityChip kind={kind}>{formatNumber(report.withoutValue)}</EntityChip> no value
                </li>
            ) : null}
            {edges && report.updatedNodes > 0 ? (
                <li>
                    <EntityChip kind="node">{formatNumber(report.updatedNodes)}</EntityChip>{" "}
                    {report.updatedNodes === 1 ? "node updated" : "nodes updated"}
                </li>
            ) : null}
            {report.unreadRows > 0 ? (
                <li>
                    <Text span size="xs" c="var(--cm-text-warning)">
                        {counted(report.unreadRows, "line not read", "lines not read")}
                    </Text>
                </li>
            ) : null}
        </>
    );
}

/**
 * The join screen's live counts (spec section 3.6), every number from graphty-element's join
 * report. The counts the tables can narrow to are one Show choice (All, then each count that is
 * not zero); a count that names no rows is a chip. What becomes of rows not in the graph, of
 * repeated keys and of unknown ends is each a labeled choice, drawn while its count is not zero.
 * The matches Ignore case and Ignore spaces would add are counted on their boxes under the Match
 * row's "...".
 * @param props - Component props
 * @param props.id - The row's id
 * @param props.report - The element's counts
 * @param props.choices - The join as chosen
 * @param props.onChange - Takes changed choices
 * @param props.show - What the Show choice narrows the tables to now
 * @param props.onShow - Takes a new Show
 * @param props.repeatedIgnored - Whether the repeated-key warning was ignored
 * @param props.onIgnoreRepeated - Ignores it
 * @returns The chips
 */
export function MatchChips({
    id,
    report,
    choices,
    onChange,
    show,
    onShow,
    repeatedIgnored,
    onIgnoreRepeated,
}: Readonly<MatchChipsProps>): React.JSX.Element {
    const shape = choices.shape ?? "node-values";
    const edges = shape === "edges";
    const toggles = shownChips(report, choices).filter((each) => each !== null);
    const addable = shape === "node-values" && choices.keys.length === 1 && choices.via === undefined;
    return (
        <ul className="jn-chips" aria-label="Matches" id={id} style={{ alignItems: "flex-end" }}>
            {toggles.length === 0 ? null : (
                <ChoiceItem
                    label="Show"
                    value={show ?? "all"}
                    data={[
                        { value: "all", label: "All" },
                        ...toggles.map((which) => ({ value: which, label: SHOW_WORDS[which](report) })),
                    ]}
                    onChange={(value) => {
                        onShow(value === "all" ? null : (value as JoinShow));
                    }}
                />
            )}
            <CountFacts report={report} choices={choices} toggles={toggles} />
            {addable && report.notInGraph > 0 ? (
                <ChoiceItem
                    label="Rows not in graph"
                    value={choices.unmatchedRows === "add" ? "add" : "leave-out"}
                    data={[
                        { value: "add", label: "Add as new nodes" },
                        { value: "leave-out", label: "Leave out" },
                    ]}
                    onChange={(value) => {
                        onChange({ ...choices, unmatchedRows: value === "add" ? "add" : "leave-out" });
                    }}
                />
            ) : null}
            {report.repeatedKeys > 0 && !repeatedIgnored ? (
                <ChoiceItem
                    label={counted(report.repeatedKeys, "repeated key", "repeated keys")}
                    value={choices.repeated === "both" ? "both" : "first"}
                    data={[
                        { value: "first", label: "Keep first" },
                        { value: "both", label: "Keep both" },
                        { value: "ignore", label: "Ignore" },
                    ]}
                    onChange={(value) => {
                        if (value === "ignore") {
                            onIgnoreRepeated();
                        } else {
                            onChange({ ...choices, repeated: value === "both" ? "both" : "first" });
                        }
                    }}
                />
            ) : null}
            {edges && report.unknownEndRows > 0 ? (
                <ChoiceItem
                    label={counted(report.unknownEndRows, "unknown end", "unknown ends")}
                    value={choices.unknownEnds === "leave-out" ? "leave-out" : "add"}
                    data={[
                        { value: "add", label: "Add as new nodes" },
                        { value: "leave-out", label: "Leave out" },
                    ]}
                    onChange={(value) => {
                        onChange({ ...choices, unknownEnds: value === "leave-out" ? "leave-out" : "add" });
                    }}
                />
            ) : null}
        </ul>
    );
}
