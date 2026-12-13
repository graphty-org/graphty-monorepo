import {
    ActionRow,
    ControlSection,
    DataRow,
    DataRowHeader,
    HistogramRow,
    InfoCircle,
    SegmentedControl,
} from "@graphty/compact-mantine";
import type { GraphStatistics, Histogram, ScopeInput, ValueCounts } from "@graphty/graphty-element/session";
import { Button, Text, Tooltip } from "@mantine/core";
import React, { useState } from "react";

import { weightName } from "../analyze/words";
import { TEXT_WORD, YES_NO_WORD } from "../data-place/words";
import { GLYPHS } from "../glyphs";
import { SettingsPopout } from "../options/SettingsPopout";
import { useSessionEvents, VISIBILITY_EVENTS } from "../sessionEvents";
import { useWorkspace } from "../state/WorkspaceContext";
import { designate } from "../time/timeActions";
import { DistributionRows } from "./Distribution";
import { settingsNotInEffect } from "./settingsInEffect";
import {
    count,
    degreeLabel,
    directionNote,
    directionWords,
    formatNumber,
    measurementGloss,
    measurementWord,
    rangeWords,
    valueWord,
} from "./words";

/** Which degree the Degree section shows on a directed graph. */
type DegreeKind = "all" | "in" | "out";

const DEGREE_NOTE =
    "A node's degree is how many edges touch it. On a directed graph, in-degree counts the edges that arrive and out-degree the edges that leave.";

/**
 * The graph's Degree section: the element's degree histogram (its bins chosen within a budget, so a
 * large graph never draws thousands of bars), then Lowest, Median, Mean and Highest, one per row.
 * A directed graph offers All, In and Out. Transitivity follows when the element measured it.
 * @param props - Component props
 * @param props.statistics - the element's statistics
 * @param props.label - the section's name: "Degree showing" while something is hidden
 * @returns The section
 */
function DegreeSection({
    statistics,
    label,
}: Readonly<{ statistics: GraphStatistics; label: string }>): React.JSX.Element {
    // on reload: fresh: pointer: which degree the histogram shows, picked for a look
    const [kind, setKind] = useState<DegreeKind>("all");
    const directed = statistics.inDegreeHistogram !== undefined && statistics.outDegreeHistogram !== undefined;
    const histograms: Record<DegreeKind, Histogram | undefined> = {
        all: statistics.degreeHistogram,
        in: statistics.inDegreeHistogram,
        out: statistics.outDegreeHistogram,
    };
    const shown = directed ? kind : "all";
    const histogram = histograms[shown];
    const [low, high] = statistics.degreeRange;
    const figures =
        shown === "all"
            ? { min: low, median: histogram?.median, mean: statistics.meanDegree, max: high }
            : { min: histogram?.min, median: histogram?.median, max: histogram?.max };
    const name = { all: "Degree", in: "In-degree", out: "Out-degree" }[shown];
    const last = histogram?.bins.at(-1);
    return (
        <ControlSection label={label} collapsible={false} headingLevel={3} info={DEGREE_NOTE}>
            {directed && (
                <SegmentedControl
                    fullWidth
                    aria-label="Which degree"
                    value={kind}
                    data={[
                        { value: "all", label: "All" },
                        { value: "in", label: "In" },
                        { value: "out", label: "Out" },
                    ]}
                    onChange={(picked) => {
                        setKind(picked as DegreeKind);
                    }}
                />
            )}
            {histogram !== undefined && last !== undefined && (
                <HistogramRow
                    label={name}
                    bins={histogram.bins.map((bin) => ({
                        label: `${rangeWords(bin.from, bin.to)}: ${count(bin.count, "node")}`,
                        count: bin.count,
                    }))}
                    minLabel={formatNumber(histogram.bins[0].from)}
                    maxLabel={formatNumber(last.to)}
                />
            )}
            <DistributionRows figures={figures} />
            {statistics.transitivity !== undefined && (
                <DataRow stat name="Transitivity" value={formatNumber(statistics.transitivity)} />
            )}
        </ControlSection>
    );
}

/**
 * "19 of 20", exact counts.
 * @param part - how many are showing.
 * @param whole - how many the graph holds.
 * @returns the words.
 */
function ofWords(part: number, whole: number): string {
    return `${part.toLocaleString()} of ${whole.toLocaleString()}`;
}

/**
 * The basic distance figures, read from the element when the section opens: its searches cost one
 * breadth-first search per node searched from, so they run on demand, never while it is closed.
 * @returns Density's companions: diameter and average path length
 */
function DistanceRows(): React.JSX.Element | null {
    const { session } = useWorkspace();
    if (session === null) {
        return null;
    }
    const { diameter, averagePathLength, exact } = session.data.distances();
    return (
        <>
            {!Number.isNaN(diameter) && (
                <DataRow
                    stat
                    name="Diameter"
                    value={exact ? formatNumber(diameter) : `at least ${formatNumber(diameter)}`}
                />
            )}
            {!Number.isNaN(averagePathLength) && (
                <DataRow
                    stat
                    name="Average path length"
                    value={exact ? formatNumber(averagePathLength) : `about ${formatNumber(averagePathLength)}`}
                />
            )}
        </>
    );
}

const DISTANCE_NOTE =
    "Diameter is the most steps between two nodes that can reach each other, and average path length the typical number, both over the largest component. On a large graph they are measured from a sample of nodes.";

/**
 * The whole graph's All statistics section (app-shell-progressive-disclosure-design.md, "All
 * statistics"; the owner, 2026-09-07: basic options inline, advanced statistics in the pop-over).
 * It opens onto the three figures a reader opens it for -- density, diameter and average path
 * length -- and its More statistics pop-over holds the long tail.
 * @param props - Component props
 * @param props.statistics - the whole graph's statistics
 * @returns The section
 */
function AllStatistics({ statistics }: Readonly<{ statistics: GraphStatistics }>): React.JSX.Element {
    const { components } = statistics;
    // ControlSection keeps a closed section's children mounted, so the distance rows are gated on
    // this state: a closed section runs no breadth-first search.
    // on reload: fresh: pointer: a section opened for a look
    const [opened, setOpened] = useState(false);
    const advanced = (
        <>
            {components.count > 1 && (
                <DataRow
                    stat
                    name="Largest component share"
                    value={`${formatNumber((components.largestSize / statistics.nodeCount) * 100)}%`}
                />
            )}
            {/* Text, not links, until graphty-element can select the isolated nodes it counts
                (#931) and the self-loops and repeated edges (#899). */}
            {components.isolatedCount > 0 && (
                <DataRow name={`${count(components.isolatedCount, "node")} joined to no other node`} />
            )}
            {statistics.selfLoopCount > 0 && (
                <DataRow name={`${count(statistics.selfLoopCount, "edge")} from a node to itself`} />
            )}
            {statistics.repeatedEdgeCount > 0 && (
                <DataRow name={count(statistics.repeatedEdgeCount, "repeated edge")} />
            )}
            {statistics.transitivity !== undefined && (
                <DataRow stat name="Clustering" value={formatNumber(statistics.transitivity)} />
            )}
        </>
    );
    return (
        <ControlSection
            label="All statistics"
            opened={opened}
            onOpenChange={setOpened}
            headingLevel={3}
            info={DISTANCE_NOTE}
            actions={
                <SettingsPopout label="More statistics" icon={<GLYPHS.measure size={14} aria-hidden />}>
                    {advanced}
                </SettingsPopout>
            }
        >
            <DataRow stat name="Density" value={formatNumber(statistics.density)} />
            {opened && <DistanceRows />}
        </ControlSection>
    );
}

/**
 * The graph's Values tab, the Overview (tier1-design.md section 2.7, task T6): every count the
 * element publishes about the graph's shape, each that can be selected a link that selects it.
 * While a filter step is on, the Overview holds the element's measures of what is showing (counts,
 * density, components), and the whole graph's go in a section of their own, "Full graph" (the key's word for the same scope), so a reader does
 * not take them for what is showing.
 * @returns The Overview
 */
export function Overview(): React.JSX.Element | null {
    const { session, store } = useWorkspace();
    useSessionEvents(session, VISIBILITY_EVENTS);
    if (session === null) {
        return null;
    }
    // The whole graph's, named: shown whole when nothing is hidden, and under "Full graph" when
    // something is.
    const statistics = session.data.statistics({ scope: "all" });
    // With no time field yet, the column the element reads as time is offered once: a door to its
    // home, Data > Fields, with the Time entry added and that column chosen.
    const found = session.time.field === null ? session.time.candidates().at(0) : undefined;
    const timeFound =
        found === undefined ? null : (
            <ActionRow
                state={`Time: ${found.column}`}
                reveal="always"
                actions={
                    <Button
                        size="compact-xs"
                        variant="default"
                        onClick={() => {
                            const source =
                                found.unit === undefined
                                    ? { start: found.column }
                                    : { start: found.column, unit: found.unit };
                            const side = found.kind === "edge" ? "edges" : "nodes";
                            designate(session, store, { [side]: source });
                            store.set({ page: "panels", place: "data", fieldsEntry: `${side}:time` });
                        }}
                    >
                        Set in Data
                    </Button>
                }
            />
        );
    if (statistics.nodeCount === 0) {
        return (
            <Text size="xs" c="dimmed" p="md">
                No nodes to draw
            </Text>
        );
    }
    const select = (scope: ScopeInput) => () => {
        void session.selection.apply({ scope }, "replace", { cause: "user" });
    };
    const weight = session.data.loadedWeight();
    // A timeline window changes only the drawing, so it limits nothing that is showing.
    const filtered = session.visibility.conditions.some((c) => c.on && c.effect !== "select");
    const showing = session.visibility.summary;

    // The graph's counts: the Overview's rows (or the Full graph section's, while filtered).
    const whole = (
        <>
            <DataRow stat name="Nodes" value={statistics.nodeCount} />
            <DataRow stat name="Edges" value={statistics.edgeCount} />
            <DataRow
                stat
                name="Direction"
                value={directionWords(statistics)}
                trailing={<InfoCircle label="Direction">{directionNote(statistics)}</InfoCircle>}
            />
            {weight !== null && (
                <DataRow stat name="Loaded weight" value={weightName(weight.attribute, weight.meaning)} />
            )}
            <DataRow stat name="Components" value={statistics.components.count} />
            {statistics.components.count > 1 && (
                <DataRow
                    stat
                    name="Largest component"
                    value={count(statistics.components.largestSize, "node")}
                    onClick={select("largest-component")}
                />
            )}
        </>
    );

    const otherView = settingsNotInEffect(session).length;
    const tail = (
        <>
            {/* Over what is showing (the working graph): its degrees are the legend's. */}
            <DegreeSection statistics={session.data.statistics()} label={degreeLabel(session)} />
            {otherView > 0 && (
                <Text size="xs" c="dimmed" px="md" data-testid="settings-other-view">
                    {`${count(otherView, "graph setting")} ${otherView === 1 ? "applies" : "apply"} only in another view`}
                </Text>
            )}
        </>
    );
    if (!filtered) {
        return (
            <>
                <ControlSection label="Overview" collapsible={false} headingLevel={3}>
                    {timeFound}
                    {whole}
                </ControlSection>
                <AllStatistics statistics={statistics} />
                {tail}
            </>
        );
    }
    const shown = session.data.statistics({ scope: "visible" });
    return (
        <>
            <ControlSection label="Overview" collapsible={false} headingLevel={3}>
                {timeFound}
                <DataRow stat name="Nodes showing" value={ofWords(showing.visibleNodes, showing.totalNodes)} />
                <DataRow stat name="Edges showing" value={ofWords(showing.visibleEdges, showing.totalEdges)} />
                {/* The element measures what is showing, so a reader compares it with the Full graph's. */}
                <DataRow stat name="Density" value={formatNumber(shown.density)} />
                <DataRow stat name="Components" value={shown.components.count} />
            </ControlSection>
            <ControlSection label="Full graph" collapsible={false} headingLevel={3}>
                {whole}
            </ControlSection>
            <AllStatistics statistics={statistics} />
            {tail}
        </>
    );
}

const ORIGIN_WORDS = { imported: "From the file", joined: "Joined", computed: "Computed", result: "Result" } as const;

/**
 * An attribute's inspector (tier1-design.md section 2.7, picked in Data > Attributes): Summary
 * (its table, its kind and origin as plain rows, how complete it is). Its values histogram waits for
 * graphty-element to publish a column's distribution (#897).
 * @param props - Component props
 * @param props.path - The attribute's path, such as `data.age`
 * @returns The Summary, or nothing when the graph has no such attribute
 */
export function AttributeValues({ path }: Readonly<{ path: string }>): React.JSX.Element | null {
    const { session } = useWorkspace();
    const column = session?.data.attributes().find((candidate) => candidate.path === path);
    if (column === undefined) {
        return null;
    }
    // A yes-or-no column is named as one; graphty-element measures it as categories too.
    const yesNo = column.type === "boolean";
    // A column of free text (the element reads it as text: too many values to be groups) is text.
    const text =
        !yesNo &&
        column.measurement === "categorical" &&
        session?.data.readableValues().find((value) => value.on === column.kind && value.path === path)?.kind ===
            "text";
    let measurement = column.measurement === undefined ? undefined : measurementWord(column.measurement);
    let gloss = measurementGloss(column.measurement);
    if (yesNo) {
        measurement = YES_NO_WORD;
        gloss = "Each value is yes or no.";
    } else if (text) {
        measurement = TEXT_WORD;
        gloss = "Each value is its own text, such as a name: too many different values to be groups.";
    }
    return (
        <ControlSection label="Summary" collapsible={false} headingLevel={3}>
            <DataRow stat name="Table" value={column.kind === "node" ? "Nodes" : "Edges"} />
            {/* Facts, not controls: plain rows on the rows' own grid. The kind's word is short, so
                what it means rides in a tooltip on the word, reachable by Tab too. */}
            {measurement !== undefined && (
                <DataRow
                    stat
                    name="Value type"
                    value={
                        <Tooltip label={gloss} multiline w={220}>
                            <span
                                tabIndex={0} // eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- focusable so a keyboard reader can open the tooltip that explains the measurement
                            >
                                {measurement}
                            </span>
                        </Tooltip>
                    }
                />
            )}
            <DataRow stat name="Origin" value={ORIGIN_WORDS[column.origin]} />
            <DataRow stat name="Has a value" value={`${formatNumber(column.completeness * 100)}%`} />
            {column.uniqueCount !== undefined && <DataRow stat name="Distinct values" value={column.uniqueCount} />}
            <DistributionRows figures={{ min: column.min, max: column.max }} />
            {/* Groups and yes-or-no name their values, each with how many hold it; numbers have
                their figures above, and free text is a value per element. */}
            {session !== null && column.min === undefined && !text && (
                <ValueCountRows
                    counts={session.data.valueCounts(path, { kind: column.kind })}
                    type={column.type}
                    noun={column.kind}
                />
            )}
        </ControlSection>
    );
}

/** How many of a column's values the inspector lists before "N more values". */
const VALUES_LISTED = 20;

/**
 * A column's values, commonest first, each with how many elements hold it, under a caption.
 * @param props - Component props
 * @param props.counts - the element's `data.valueCounts` for the column.
 * @param props.type - the column's type, so a yes-or-no reads Yes or No.
 * @param props.noun - what holds the values: node or edge.
 * @returns The rows, or nothing for a column with no value
 */
function ValueCountRows({
    counts,
    type,
    noun,
}: Readonly<{ counts: ValueCounts; type: string | undefined; noun: string }>): React.JSX.Element | null {
    if (counts.values.length === 0) {
        return null;
    }
    const listed = counts.values.slice(0, VALUES_LISTED);
    return (
        <>
            <DataRowHeader label="Values" unit={`${noun}s`} />
            {listed.map((entry) => (
                <DataRow key={String(entry.value)} stat name={valueWord(entry.value, type)} value={entry.count} />
            ))}
            {counts.values.length > listed.length && (
                <Text size="sm" c="dimmed" px="md">
                    {count(counts.values.length - listed.length, "more value")}
                </Text>
            )}
        </>
    );
}
