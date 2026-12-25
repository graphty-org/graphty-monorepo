import { ControlSection, DataRow, DataRowHeader, HistogramRow, PANEL_GRID } from "@graphty/compact-mantine";
import {
    type GraphSession,
    type GraphtyErrorCode,
    RESULT_SHAPE_CONTRACTS,
    type Run,
    type RunId,
    type ScopeInput,
} from "@graphty/graphty-element/session";
import { Button, Group, Progress, Stack, Text } from "@mantine/core";
import React, { useEffect } from "react";

import { isPathFollow, ranOptionWords, weightRead, wordsFor } from "../analyze/words";
import { focusInspectorTitle } from "../frame/focus";
import { GLYPHS } from "../glyphs";
import { drawnYet } from "../options/notYetDrawn";
import { OptionsForm } from "../options/OptionsForm";
import { SettingsPopout } from "../options/SettingsPopout";
import { splitOptions } from "../options/splitOptions";
import { runName } from "../runWords";
import type { WorkspaceStore } from "../state/store";
import { useWorkspace } from "../state/WorkspaceContext";
import { attributeName, valueName } from "../style/words";
import { unitOf } from "../time/timeActions";
import { useAsyncValue } from "./hooks";
import { groupInspected, groupKey, nodeKey } from "./inspected";
import {
    type Draft,
    measuredNoun,
    rowKindOf,
    selectNode,
    settingsChanged,
    settingsOf,
    takePathValuesFocus,
} from "./reads";
import {
    correctionName,
    count,
    formatNumber,
    groupName,
    modularityBandName,
    nodeName,
    queuedWords,
    rankedName,
    routeWords,
    runFailureWords,
    runTime,
    staleWords,
} from "./words";

/** How many top elements and group members a Values tab lists. */
const TOP = 10;

/** The adjusted p under which a group's value is listed as over-represented. */
const SIGNIFICANT = 0.05;

/**
 * The state bar (tier1-design.md section 2.7): at most two buttons, only when needed.
 * @param props - Component props
 * @param props.run - The run
 * @param props.draft - The reader's changes to its settings
 * @param props.onDraft - Replaces the changes
 * @returns The bar: its words alone are the live region, and it draws nothing when nothing needs saying
 */
export function RunStateBar({
    run,
    draft,
    onDraft,
}: Readonly<{
    run: Run;
    draft: Draft;
    onDraft: (draft: Draft) => void;
}>): React.JSX.Element | null {
    const { session, store } = useWorkspace();
    let words: string;
    let buttons: React.ReactNode;
    if (run.status === "queued" || run.status === "running") {
        words = run.status === "queued" ? queuedWords(run.queuePosition) : "Running";
        buttons = run.cancelable && (
            <Button
                size="compact-xs"
                variant="default"
                onClick={() => {
                    run.cancel();
                }}
            >
                Cancel
            </Button>
        );
    } else if (run.status === "failed") {
        words = runFailureWords(run.error?.code);
    } else if (settingsChanged(run, draft)) {
        words = "Settings changed since the run";
        buttons = (
            <>
                <Button
                    size="compact-xs"
                    onClick={() => {
                        startAgain(store, () =>
                            session?.runs.start(run.algorithm, settingsOf(run, draft), { as: run.id }),
                        );
                        onDraft({});
                        // The bar and its Rerun go once the run is current, so focus would fall
                        // to the page: it goes to the inspector's title, as after any run.
                        focusInspectorTitle();
                    }}
                >
                    Rerun
                </Button>
                <Button
                    size="compact-xs"
                    variant="default"
                    onClick={() => {
                        onDraft({});
                    }}
                >
                    Revert
                </Button>
            </>
        );
    } else if (run.status === "succeeded" && run.stale !== null) {
        // Nothing reruns by itself (tier2-design.md section 7): the reader starts it, here.
        const { scopeSpec } = run.stale;
        words = staleWords(run.stale, session === null ? "ms" : unitOf(session));
        buttons = (
            <Button
                size="compact-xs"
                onClick={() => {
                    startAgain(store, () =>
                        session?.runs.start(run.algorithm, run.params, { as: run.id, scope: scopeSpec }),
                    );
                    focusInspectorTitle();
                }}
            >
                Rerun
            </Button>
        );
    } else {
        words = "";
    }
    // The words are the live region, and it stays mounted while the run is shown, so a change of
    // state is spoken once, without its buttons; with no state the bar draws nothing.
    const showing = words !== "";
    return (
        <Group
            // The one place outside the "..." menu where the inspector draws verb buttons.
            data-state-bar
            gap={6}
            px={showing ? "md" : 0}
            py={showing ? 4 : 0}
            justify="space-between"
            wrap="nowrap"
            bg={showing ? "var(--mantine-color-default-hover)" : undefined}
        >
            <Text size="xs" role="status">
                {words}
            </Text>
            <RunProgress run={run} />
            {buttons ? (
                <Group gap={4} wrap="nowrap">
                    {buttons}
                </Group>
            ) : null}
        </Group>
    );
}

/**
 * How far a running run has got, as the element reports it.
 * @param props - Component props
 * @param props.run - The run
 * @returns The bar while the run runs: the element's own fraction, or with none a full moving bar,
 *     never an invented one
 */
function RunProgress({ run }: Readonly<{ run: Run }>): React.JSX.Element | null {
    if (run.status !== "running") {
        return null;
    }
    const { fraction } = run.progress;
    return (
        <Progress
            flex={1}
            value={fraction === null ? 100 : fraction * 100}
            animated={fraction === null}
            aria-label="Progress"
        />
    );
}

/**
 * Starts a run again, and says in words why the element refused or the run failed, instead of
 * leaving the rejection unhandled.
 * @param store - the chrome store.
 * @param start - starts the run.
 */
function startAgain(store: WorkspaceStore, start: () => PromiseLike<unknown> | undefined): void {
    const report = (error: unknown): void => {
        const { code } = error as { code?: GraphtyErrorCode };
        store.set({ notice: { message: runFailureWords(code), error: true } });
    };
    try {
        start()?.then(undefined, report);
    } catch (error) {
        report(error);
    }
}

/**
 * Made with (tier1-design.md section 2.7, runs only): the algorithm and its settings, editable;
 * a change raises the state bar's Rerun and Revert.
 * @param props - Component props
 * @param props.run - The run
 * @param props.draft - The reader's changes
 * @param props.onDraft - Replaces the changes
 * @returns The section
 */
function MadeWith({
    run,
    draft,
    onDraft,
}: Readonly<{
    run: Run;
    draft: Draft;
    onDraft: (draft: Draft) => void;
}>): React.JSX.Element {
    const { session } = useWorkspace();
    const descriptor = session?.catalog.algorithms().find((algorithm) => algorithm.key === run.algorithm);
    const settings = settingsOf(run, draft);
    const date = runTime(run.startedAt);
    const weighted = (descriptor?.weightMeaning ?? null) !== null && drawnYet(run.algorithm, "weight");
    // The run's nodes (a path's From and To) are facts like Analysis and Ran: rows, in line with
    // them. The weight is one row too, saying what the run read, so it is stated once.
    const options = (descriptor?.options ?? []).filter((o) => drawnYet(run.algorithm, o.name));
    const rows = options.filter((o) => o.type === "node-id" && o.advanced !== true && o.internal !== true);
    // A path's Follow is a row, like its ends, and only on a directed graph: undirected, it changes nothing.
    const follow = options.find((o) => isPathFollow(run.algorithm, o.name));
    const fields = options.filter((o) => !rows.includes(o) && o !== follow && !(weighted && o.name === "weight"));
    const { key, advanced } = splitOptions(fields);
    const form = (shown: typeof options, fieldInset?: "md"): React.JSX.Element | null =>
        session === null || descriptor === undefined ? null : (
            <OptionsForm
                session={session}
                options={shown}
                values={settings}
                words={(option) => ranOptionWords(run, option)}
                weightReads={descriptor.weightMeaning ?? null}
                algorithm={run.algorithm}
                canUseSelectedNode
                fieldInset={fieldInset}
                onChange={(name, value) => {
                    onDraft({ ...draft, [name]: value });
                }}
            />
        );

    return (
        <ControlSection label="Made with" collapsible={false} headingLevel={3}>
            <DataRow
                stat
                name="Analysis"
                value={descriptor === undefined ? run.algorithm : wordsFor(descriptor).name}
                trailing={
                    advanced.length > 0 && (
                        // Named for the panel, so it is never taken for a popover's own settings.
                        <SettingsPopout
                            label="Advanced run settings"
                            icon={<GLYPHS.more size={14} aria-hidden />}
                            changed={advanced.some((o) => settings[o.name] !== undefined)}
                        >
                            <Stack gap={8}>{form(advanced)}</Stack>
                        </SettingsPopout>
                    )
                }
            />
            {date !== null && <DataRow stat name="Ran" value={date} />}
            {form(rows)}
            {follow !== undefined && session?.status.directed === true && (
                <DataRow
                    stat
                    name={ranOptionWords(run, follow).label}
                    value={ranOptionWords(run, follow).choice(
                        typeof settings.direction === "string" ? settings.direction : "all",
                    )}
                />
            )}
            {run.status === "succeeded" && weighted && <WeightRow run={run} />}
            {key.length > 0 && form(key, "md")}
        </ControlSection>
    );
}

/**
 * Made with's Weight: a short value in the row, and its explanation on a line of its own under
 * it, so the value column never holds a wrapped sentence.
 * @param props - Component props
 * @param props.run - The run
 * @returns The row and its note
 */
function WeightRow({ run }: Readonly<{ run: Run }>): React.JSX.Element {
    const { value, note } = weightRead(run.caveats);
    return (
        <>
            <DataRow stat name="Weight" value={value} />
            {note !== null && (
                <Text size="sm" c="dimmed" pl={PANEL_GRID.PAD_LEFT} pr={PANEL_GRID.PAD_RIGHT} pb={8}>
                    {note}
                </Text>
            )}
        </>
    );
}

/**
 * The measure's values: the histogram with its caption, then the top 10 with ties kept whole,
 * each name selecting what it names.
 * @param props - Component props
 * @param props.session - The session
 * @param props.run - The run
 * @param props.field - The field the run is read by
 * @returns The sections
 */
function MeasureValues({
    session,
    run,
    field,
}: Readonly<{
    session: GraphSession;
    run: Run;
    field: string;
}>): React.JSX.Element | null {
    const { result } = run;
    if (result === undefined) {
        return null;
    }
    const summary = result.summary();
    const histogram = result.histogram(field);
    const labels = new Map(summary.top.map((entry) => [nodeKey(entry.id), entry.label]));
    const top = result.top(field, TOP);
    const first = histogram.bins.at(0);
    const last = histogram.bins.at(-1);

    return (
        <>
            <ControlSection label="Distribution" collapsible={false} headingLevel={3}>
                {first !== undefined && last !== undefined && (
                    <HistogramRow
                        label={runName(session, run)}
                        bins={histogram.bins.map((bin) => ({
                            label: `${formatNumber(bin.from)} to ${formatNumber(bin.to)}: ${count(bin.count, measuredNoun(run))}`,
                            count: bin.count,
                        }))}
                        minLabel={formatNumber(first.from)}
                        maxLabel={formatNumber(last.to)}
                    />
                )}
                {summary.min !== null && summary.max !== null && summary.median !== null && (
                    // On the section's content edge, where the histogram draws its end labels.
                    <Text size="sm" c="dimmed">
                        {`${formatNumber(summary.measured)} of ${formatNumber(summary.count)} have a value, ${formatNumber(summary.min)} to ${formatNumber(summary.max)}, median ${formatNumber(summary.median)}`}
                    </Text>
                )}
            </ControlSection>
            <ControlSection label={`Top ${String(TOP)}`} collapsible={false} headingLevel={3}>
                {top.entries.map((entry) => (
                    <DataRow
                        key={nodeKey(entry.id)}
                        name={labels.get(nodeKey(entry.id)) ?? String(entry.id)}
                        value={formatNumber(entry.value)}
                        onClick={() => {
                            selectNode(session, entry.id);
                        }}
                    />
                ))}
            </ControlSection>
        </>
    );
}

/**
 * A grouping run's values: Summary (how many groups, the quality score when the run has one),
 * then Sizes: one bar per group until graphty-element bins groups by size (#932), and the ten
 * largest groups, each opening its row.
 * @param props - Component props
 * @param props.run - The run
 * @returns The sections
 */
function GroupsValues({ run }: Readonly<{ run: Run }>): React.JSX.Element | null {
    const { session, store } = useWorkspace();
    const { groups, groupCount } = run.result?.summary() ?? {};
    if (session === null || run.result === undefined || groups === undefined || groupCount === undefined) {
        return null;
    }
    const { modularity } = run.result.graph;
    const band = run.result.band("modularity");

    return (
        <>
            <ControlSection label="Summary" collapsible={false} headingLevel={3}>
                <DataRow stat name="Groups" value={groupCount} />
                {typeof modularity === "number" && (
                    <DataRow
                        stat
                        name="Modularity"
                        value={
                            band === undefined
                                ? formatNumber(modularity)
                                : `${formatNumber(modularity)}, ${modularityBandName(band)}`
                        }
                    />
                )}
            </ControlSection>
            <ControlSection label="Sizes" collapsible={false} headingLevel={3}>
                <HistogramRow
                    label="Group sizes"
                    bins={groups.map((group) => ({
                        label: `${groupName(group)}: ${count(group.size, "node")}`,
                        count: group.size,
                    }))}
                    minLabel={rankedName(groups.at(0))}
                    maxLabel={rankedName(groups.at(-1))}
                />
                {groups.length < groupCount && <DataRowHeader label={`Largest ${String(TOP)}`} />}
                {groups.slice(0, TOP).map((group) => (
                    <DataRow
                        key={String(group.group)}
                        name={groupName(group)}
                        value={group.size}
                        onClick={() => {
                            store.set({ inspected: groupInspected(session, run.id, group.group) });
                        }}
                    />
                ))}
            </ControlSection>
        </>
    );
}

/**
 * A path run's values: how big the path is, its total named by the weight column when it read a
 * distance weight ("Total minutes"), then its nodes from source to target, each selecting that node.
 * @param props - Component props
 * @param props.session - The session
 * @param props.run - The run
 * @param props.summaryLabel - The first section's heading: "Route" inside a layer's Values tab,
 *   which has its own Summary
 * @returns The sections
 */
export function PathValues({
    session,
    run,
    summaryLabel = "Summary",
}: Readonly<{ session: GraphSession; run: Run; summaryLabel?: string }>): React.JSX.Element | null {
    // After Find path, focus goes to the inspector's title once the route is drawn: the result the
    // reader asked for, not the canvas, the control that opened the form, or a node row whose
    // ring would read as picked.
    useEffect(() => {
        if (run.result !== undefined && takePathValuesFocus(run.id)) {
            focusInspectorTitle();
        }
    });
    const { result } = run;
    if (result === undefined) {
        return null;
    }
    const { length, hops, cost } = result.graph;
    const nodes = result
        .ranking("order")
        .filter((entry) => Number.isFinite(entry.value))
        .sort((a, b) => a.value - b.value);
    const { weight } = run.caveats;
    // Named by its column, so the total carries its unit: "Total minutes 14", not "Total distance".
    const total = weight?.meaning === "distance" && typeof cost === "number" ? cost : null;
    return (
        <>
            <ControlSection label={summaryLabel} collapsible={false} headingLevel={3}>
                {typeof length === "number" && typeof hops === "number" && (
                    <DataRow stat name="Path" value={routeWords(length, hops)} />
                )}
                {total !== null && (
                    <DataRow stat name={`Total ${weight?.attribute ?? ""}`} value={formatNumber(total)} />
                )}
            </ControlSection>
            <ControlSection label="Nodes in order" collapsible={false} headingLevel={3}>
                {nodes.map((entry) => (
                    <DataRow
                        key={nodeKey(entry.id)}
                        name={nodeName(session, entry.id)}
                        value={formatNumber(entry.value + 1)}
                        onClick={() => {
                            selectNode(session, entry.id);
                        }}
                    />
                ))}
            </ControlSection>
        </>
    );
}

/**
 * A set run's values: how many nodes or edges it holds.
 * @param props - Component props
 * @param props.run - The run
 * @returns The section
 */
function SetValues({ run }: Readonly<{ run: Run }>): React.JSX.Element | null {
    const size = run.result?.graph.count;
    if (typeof size !== "number") {
        return null;
    }
    return (
        <ControlSection label="Summary" collapsible={false} headingLevel={3}>
            <DataRow stat name="Holds" value={count(size, measuredNoun(run))} />
        </ControlSection>
    );
}

/**
 * Which values view a finished run gets, from its shape's contract and its primary field's type:
 * a grouping's summary, a path's route, a set's size, a number's histogram, or none.
 * @param run - the run.
 * @returns the view.
 */
function viewOf(run: Run): "groups" | "path" | "set" | "measure" | null {
    const contract = RESULT_SHAPE_CONTRACTS[run.shape];
    const { nodeFields }: { nodeFields: readonly string[] } = contract;
    if (run.status !== "succeeded" || contract.primaryField === null) {
        return null;
    }
    if (rowKindOf(run) === "run-row") {
        return "groups";
    }
    if (contract.layer === "highlight") {
        return nodeFields.includes("order") ? "path" : "set";
    }
    const type = run.fields.find((field) => field.name === contract.primaryField)?.type;
    return type === "number" || type === "integer" ? "measure" : null;
}

/**
 * A run row's Values tab (tier1-design.md section 2.7): a measure's histogram and top 10, a
 * grouping's summary and sizes, a path's route or a set's size; then Made with.
 * @param props - Component props
 * @param props.run - The run
 * @param props.draft - The reader's changes to its settings
 * @param props.onDraft - Replaces the changes
 * @returns The tab
 */
export function RunValues({
    run,
    draft,
    onDraft,
}: Readonly<{
    run: Run;
    draft: Draft;
    onDraft: (draft: Draft) => void;
}>): React.JSX.Element | null {
    const { session } = useWorkspace();
    if (session === null) {
        return null;
    }
    const field = RESULT_SHAPE_CONTRACTS[run.shape].primaryField;
    const view = viewOf(run);
    return (
        <>
            {view === "measure" && field !== null && <MeasureValues session={session} run={run} field={field} />}
            {view === "groups" && <GroupsValues run={run} />}
            {view === "path" && <PathValues session={session} run={run} />}
            {view === "set" && <SetValues run={run} />}
            <MadeWith run={run} draft={draft} onDraft={onDraft} />
        </>
    );
}

/**
 * The elements of one group, as a scope graphty-element resolves.
 * @param run - the grouping run.
 * @param field - the field its groups are read by.
 * @param group - the group.
 * @returns the scope.
 */
function groupScope(run: RunId, field: string, group: string | number): ScopeInput {
    return {
        define: {
            kind: "rule",
            where: { kind: "item", item: { result: run, key: { field, value: group } } },
            reading: "induced",
        },
    };
}

/** One group of a grouping run, and a number that changes whenever the element reports a change. */
type GroupProps = Readonly<{ run: Run; group: string | number; version: number }>;

/**
 * A group row's Values tab (tier1-design.md section 2.7): Summary (its size, a link that selects
 * its members), its first members, each a link that selects that node, called by its name, and the
 * values over-represented in it (adjusted p under 0.05), headed by the correction graphty-element
 * applied.
 * @param props - Component props
 * @param props.run - The grouping run
 * @param props.group - The group
 * @param props.version - Changes whenever the element reports a change
 * @returns The tab
 */
export function GroupValues({ run, group, version }: GroupProps): React.JSX.Element | null {
    const { session } = useWorkspace();
    const field = RESULT_SHAPE_CONTRACTS[run.shape].primaryField;
    const scope = field === null ? null : groupScope(run.id, field, group);
    const members = useAsyncValue(
        () => (scope === null ? null : (session?.scope.resolve(scope) ?? null)),
        `${String(version)}:${groupKey(run.id, group)}`,
        groupKey(run.id, group),
    );
    if (session === null || scope === null) {
        return null;
    }
    const size = run.result?.summary().groups?.find((g) => g.group === group)?.size;

    return (
        <>
            <ControlSection label="Summary" collapsible={false} headingLevel={3}>
                {size !== undefined && (
                    <DataRow
                        name="Size"
                        value={size}
                        onClick={() => {
                            void session.selection.apply({ scope }, "replace", { cause: "user" });
                        }}
                    />
                )}
                <DataRow stat name="Made by" value={runName(session, run)} />
            </ControlSection>
            {members !== undefined && (
                <ControlSection label="Members" collapsible={false} headingLevel={3}>
                    <DataRowHeader label={`First ${String(Math.min(TOP, members.nodeCount))}`} />
                    {[...members.nodes].slice(0, TOP).map((id) => (
                        <DataRow
                            key={nodeKey(id)}
                            name={nodeName(session, id)}
                            onClick={() => {
                                selectNode(session, id);
                            }}
                        />
                    ))}
                </ControlSection>
            )}
            <OverRepresented run={run} group={group} version={version} />
        </>
    );
}

/**
 * The values over-represented in one group of a grouping run (adjusted p under 0.05), headed by
 * the correction graphty-element applied: in the group's own Values tab and in the Values tab of
 * the layer a run paints the group with.
 * @param props - Component props
 * @param props.run - The grouping run
 * @param props.group - The group
 * @param props.version - Changes whenever the element reports a change
 * @returns The section, or null when nothing is over-represented
 */
export function OverRepresented({ run, group, version }: GroupProps): React.JSX.Element | null {
    const { session } = useWorkspace();
    const field = RESULT_SHAPE_CONTRACTS[run.shape].primaryField;
    // Read again whenever the element reports a change, not on every render: it walks every node.
    const profile = useAsyncValue(
        () =>
            session === null || field === null
                ? null
                : Promise.resolve(session.data.overRepresented(session.results.path(run.id, field))),
        `${String(version)}:${run.id}:${String(field)}`,
        `${run.id}:${String(field)}`,
    );
    const over = (profile?.groups.find((g) => g.group === group)?.values ?? [])
        .filter((row) => row.adjustedP < SIGNIFICANT)
        .slice(0, TOP);
    if (session === null || profile === undefined || over.length === 0) {
        return null;
    }
    return (
        <ControlSection label="Over-represented" collapsible={false} headingLevel={3}>
            <DataRowHeader label={`Adjusted p (${correctionName(profile.correction)})`} />
            {over.map((row) => (
                <DataRow
                    key={`${row.path}:${String(row.value)}`}
                    name={`${attributeName(session, row.path)}: ${valueName(session, row.path, row.value)}`}
                    value={formatNumber(row.adjustedP)}
                />
            ))}
        </ControlSection>
    );
}
