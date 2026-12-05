import {
    ControlSection,
    DataRow,
    DataRowHeader,
    FieldRow,
    PANEL_GRID,
    PanelField,
    PanelLabelsProvider,
    SegmentedControl,
    UiGlyph,
} from "@graphty/compact-mantine";
import type { GraphSession, NodeId, SelectionDirection, SelectionStatistics } from "@graphty/graphty-element/session";
import { ActionIcon, Button, Stack, Text, Tooltip } from "@mantine/core";
import React, { useEffect, useRef, useState } from "react";

import { writeCondition } from "../data-place/filterCards";
import { copyText } from "../data-place/resultItems";
import { focusInspectorTitle } from "../frame/focus";
import { GLYPHS } from "../glyphs";
import { orNotice } from "../graph-place/actions";
import { useSessionEvents, VISIBILITY_EVENTS } from "../sessionEvents";
import type { WorkspaceStore } from "../state/store";
import { useWorkspace } from "../state/WorkspaceContext";
import { edgeEnds, type RecordKind, typeValue } from "../table/columns";
import { timeValue } from "../time/timeActions";
import { useAsyncValue } from "./hooks";
import { groupInspected, neighborhoodKey, nodeKey } from "./inspected";
import { finishedRuns, hidden, selectNode, takeValuesFocus } from "./reads";
import {
    attributeSummary,
    count,
    DEGREE_ROW_WORDS,
    degreeLabel,
    edgeName,
    formatNumber,
    groupName,
    NEIGHBOR_FILTER_APPLIED_WORDS,
    NEIGHBOR_FILTER_WORDS,
    neighborhoodWords,
    rangeWords,
    valueText,
} from "./words";

/** How many of a node's attributes show before "N more attributes". */
const ATTRIBUTES_SHOWN = 6;

/**
 * Set when Esc leaves a neighbor list, so the node's view that replaces it puts keyboard focus
 * back on Degree instead of dropping it to the page.
 */
let returnToDegree = false;

/**
 * Set by a Hops or Follow change to that control's row id. The change reselects, which closes
 * the list and opens it again; the list that opens puts focus back on that control's choice
 * instead of on Hops, as a list opened for a new center does.
 */
let refocusControl: string | null = null;

/**
 * One element's attributes from the file, the first few shown and the rest behind one link.
 * @param props - Component props
 * @param props.rows - The attributes as name and value
 * @returns The rows
 */
function AttributeRows({ rows }: Readonly<{ rows: readonly (readonly [string, unknown])[] }>): React.JSX.Element {
    // on reload: fresh: pointer: the rest of the attributes opened for a look
    const [all, setAll] = useState(false);
    const shown = all ? rows : rows.slice(0, ATTRIBUTES_SHOWN);
    return (
        <>
            {shown.map(([name, value]) => (
                <DataRow key={name} stat name={name} value={isEmpty(value) ? NO_VALUE : valueText(value)} />
            ))}
            {!all && rows.length > ATTRIBUTES_SHOWN && (
                <Button
                    variant="subtle"
                    size="compact-xs"
                    ml="md"
                    onClick={() => {
                        setAll(true);
                    }}
                >
                    {count(rows.length - ATTRIBUTES_SHOWN, "more attribute")}
                </Button>
            )}
        </>
    );
}

/**
 * The file's attributes an element carries, in the order graphty-element lists its columns.
 * @param session - the session.
 * @param kind - nodes or edges.
 * @param record - the element's record.
 * @returns name and value pairs, an empty value among them: every column of the kind shows, as the
 * table shows it.
 */
function fileAttributes(
    session: GraphSession,
    kind: "node" | "edge",
    record: Readonly<Record<string, unknown>> | undefined,
): [string, unknown][] {
    if (record === undefined) {
        return [];
    }
    return session.data
        .attributes()
        .filter(
            (column) =>
                column.kind === kind &&
                // The id, source and target columns are listed too, until graphty-element marks a
                // column's role (#893) and the inspector can leave out what the header shows.
                (column.origin === "imported" || column.origin === "joined"),
        )
        .map((column): [string, unknown] => [
            column.plainName,
            // A date column reads as the timeline writes dates; the Time role alone changes nothing.
            timeValue(session, record[column.name], column.type === "time"),
        ]);
}

/** What a value row reads when the element carries nothing for that column. */
const NO_VALUE = "No value";

/**
 * Whether an element carries nothing for a column.
 * @param value - the value.
 * @returns true for nothing at all, or empty text.
 */
function isEmpty(value: unknown): boolean {
    return value === undefined || value === null || value === "";
}

/**
 * One node's Values tab (tier1-design.md section 2.7 and task T12): Summary (the file's
 * attributes; Degree is a link that opens the neighbors), then Results (each with its rank),
 * then Memberships.
 * @param props - Component props
 * @param props.id - The node
 * @returns The tab
 */
export function NodeValues({ id }: Readonly<{ id: NodeId }>): React.JSX.Element | null {
    const { session, store, run: runCommand } = useWorkspace();
    const degree = useRef<HTMLDivElement>(null);
    const summary = useRef<HTMLDivElement>(null);
    // After every render, not only a mount: the node's Values need not remount between the
    // neighbor list and Back. Back (or Esc) returns focus to the Degree link that opened the list;
    // its ring shows for a keyboard reader only, as every ring does. A find pick (also on the node
    // already shown) puts it on the inspector's title, never on Degree: a ring on a value row there
    // reads as a choice the reader did not make.
    useEffect(() => {
        const back = degree.current?.querySelector("button");
        if (returnToDegree && back !== null && back !== undefined) {
            returnToDegree = false;
            takeValuesFocus();
            back.focus();
        } else if (summary.current !== null && takeValuesFocus()) {
            focusInspectorTitle();
        }
    });
    if (session === null) {
        return null;
    }
    const runs = finishedRuns(session);
    const ranked = runs.flatMap((run) => {
        const values = run.result.node(id);
        const value = values?.[run.field];
        const rank = values?.rank;
        return typeof value === "number" && typeof rank === "number" ? [{ run, value, rank }] : [];
    });
    const memberships = runs.flatMap((run) => {
        const group = run.result.node(id)?.[run.field];
        const { groups } = run.result.summary();
        if (groups === undefined || (typeof group !== "string" && typeof group !== "number")) {
            return [];
        }
        return [{ run, group, name: groupName(groups.find((g) => g.group === group) ?? { group, size: 0 }) }];
    });
    // The "connections" count is the neighbor list's total, so the two always agree (#784).
    const connections = session.data.neighbors(id, { limit: 0 }).total;

    return (
        <>
            <ControlSection label="Summary" collapsible={false} headingLevel={3}>
                <div // eslint-disable-line jsx-a11y/prefer-tag-over-role -- an ARIA group naming the rows of label and value; a fieldset is for form controls
                    ref={summary}
                    role="group"
                    aria-label="Summary values"
                >
                    <TypeRow session={session} kind="node" id={id} />
                    <SourceRow session={session} kind="node" id={id} />
                    <AttributeRows rows={fileAttributes(session, "node", session.data.node(id))} />
                    {/* The row changes the selection, so it says so: in a tooltip for the pointer
                        and as its description for a screen reader; the command says the change. */}
                    <Tooltip label={DEGREE_ROW_WORDS} position="left">
                        <div ref={degree}>
                            <DataRow
                                name={degreeLabel(session)}
                                value={connections}
                                description={DEGREE_ROW_WORDS}
                                trailing={<UiGlyph name="chevronRight" size={PANEL_GRID.GLYPH} />}
                                onClick={() => {
                                    runCommand("selection.neighborhood");
                                }}
                            />
                        </div>
                    </Tooltip>
                </div>
            </ControlSection>
            {/* A heading of its own, as Memberships has: a caption among the rows read as one more row. */}
            {ranked.length > 0 && (
                <ControlSection label="Results" collapsible={false} headingLevel={3}>
                    {ranked.map(({ run, value, rank }) => (
                        <DataRow
                            key={run.id}
                            stat
                            name={run.label}
                            value={`${formatNumber(value)}, #${String(rank)} of ${formatNumber(run.result.measured.nodes)}`}
                            // A reading a keyboard reader reaches by Tab, as every other row here:
                            // it opens the run it comes from, as a Memberships row opens its group.
                            onClick={() => {
                                store.set({ inspected: { kind: "measure-row", id: run.id } });
                                requestAnimationFrame(() => {
                                    focusInspectorTitle();
                                });
                            }}
                        />
                    ))}
                </ControlSection>
            )}
            {memberships.length > 0 && (
                <ControlSection label="Memberships" collapsible={false} headingLevel={3}>
                    {memberships.map(({ run, group, name }) => (
                        <DataRow
                            key={run.id}
                            name={run.label}
                            value={name}
                            onClick={() => {
                                store.set({ inspected: groupInspected(session, run.id, group) });
                                // This row goes with the node's Values: focus follows the reader
                                // into the group's layer, on its heading, which names it.
                                requestAnimationFrame(() => {
                                    focusInspectorTitle();
                                });
                            }}
                        />
                    ))}
                </ControlSection>
            )}
        </>
    );
}

/** The element's events after which a node may be pinned or let go: a pin, a drag, an undo, a load. */
const PIN_EVENTS = ["history:changed", "project:changed"] as const;

/**
 * A node's header buttons: Pin (or Unpin) holds it where it is through graphty-element's
 * `session.positions`, so a layout leaves it there; Copy id puts its id on the clipboard.
 * @param props - Component props
 * @param props.id - The node, or undefined when no single node is inspected
 * @returns The buttons, or nothing
 */
export function NodeHeaderActions({ id }: Readonly<{ id: NodeId | undefined }>): React.JSX.Element | null {
    const { session, store } = useWorkspace();
    useSessionEvents(session, PIN_EVENTS);
    if (session === null || id === undefined) {
        return null;
    }
    const pinned = session.positions.pinned.has(id);
    const pinWord = pinned ? "Unpin" : "Pin";
    const PinGlyph = pinned ? GLYPHS.unpin : GLYPHS.pin;
    return (
        <>
            <Tooltip label={pinWord}>
                <ActionIcon
                    variant="subtle"
                    size="sm"
                    ml="auto"
                    aria-label={pinWord}
                    onClick={() => {
                        const { positions } = session;
                        void orNotice(
                            store,
                            pinWord.toLowerCase(),
                            pinned ? positions.unpin([id]) : positions.pin([id]),
                        );
                    }}
                >
                    <PinGlyph size={14} />
                </ActionIcon>
            </Tooltip>
            <Tooltip label="Copy id">
                <ActionIcon
                    variant="subtle"
                    size="sm"
                    aria-label="Copy id"
                    onClick={() => {
                        copyText(store, "id", String(id));
                    }}
                >
                    <GLYPHS.copy size={14} />
                </ActionIcon>
            </Tooltip>
        </>
    );
}

/** The Follow control's choices, shown only on a directed graph. */
const FOLLOW: readonly { value: SelectionDirection; label: string }[] = [
    { value: "out", label: "Out" },
    { value: "in", label: "In" },
    { value: "all", label: "All" },
];

/** Neighbor names in reading order, numbers by value ("Node 2" before "Node 10"). */
const BY_NAME = new Intl.Collator("en", { numeric: true });

/**
 * Selects a center's neighborhood, opens it in the inspector and puts its size on the status
 * line once: "Ava and 14 connections".
 * @param session - the element's session.
 * @param store - the chrome store.
 * @param center - the node at the center.
 * @param hops - how many hops out.
 * @param direction - which way edges are followed.
 */
async function showNeighborhood(
    session: GraphSession,
    store: WorkspaceStore,
    center: NodeId,
    hops: number,
    direction: SelectionDirection,
): Promise<void> {
    await session.selection.apply({ neighborsOf: [center], depth: hops, direction }, "replace", { cause: "user" });
    const around = session.selection.nodes.filter((node) => node !== center).length;
    // The selection change closes the open row, so it is opened again on the new reach.
    store.set({
        inspected: { kind: "neighborhood", id: neighborhoodKey(center, hops, direction) },
        announcement: neighborhoodWords(session.data.nodeName(center).name, around, hops),
    });
}

/**
 * A node's neighbors (tier1-design.md task T12; tier2-design.md section 6): "Javert and 17
 * connections", each by name, in name order at every hop count (a weighted one hop shows each
 * tie value beside it), read whole from graphty-element's `data.neighbors()`. Each name selects
 * that node; Back to the center, or Esc, returns to the node at the center.
 *
 * Its header picks how far out (Hops, a whole number from 1) and, on a directed graph, which way
 * edges are followed (Follow: Out | In | All); a change reselects and relists. Past one hop it lists the
 * selected nodes other than the center, under the same heading form. Filter to neighbors adds
 * one filter step keeping the same neighborhood, or turns that step back on; only the step's
 * checkbox in Filters turns it off.
 * @param props - Component props
 * @param props.center - The node at the center
 * @param props.hops - How many hops out the neighborhood reaches
 * @param props.direction - Which way edges are followed
 * @returns The list
 */
export function NeighborList({
    center,
    hops = 1,
    direction = "all",
}: Readonly<{ center: NodeId; hops?: number; direction?: SelectionDirection }>): React.JSX.Element | null {
    const { session, store } = useWorkspace();
    // Filter to neighbors reads the steps, so it follows each change to them.
    useSessionEvents(session, VISIBILITY_EVENTS);
    const heading = useRef<HTMLElement>(null);
    const hopsLabel = `neighbor-hops-${nodeKey(center)}`;
    // The list takes focus as it opens. A Hops or Follow change keeps focus on the control that
    // made it.
    useEffect(() => {
        const region = heading.current;
        if (region === null || session === null) {
            return;
        }
        // Focus goes to the Hops field: a control, never a ring around the whole list, and never
        // a neighbor row, which would read as a pick nobody made. After a Hops or Follow change it
        // goes back to the control that made it (Follow's checked choice).
        const label = CSS.escape(refocusControl ?? hopsLabel);
        refocusControl = null;
        if (!region.contains(document.activeElement)) {
            region.querySelector<HTMLElement>(`#${label} input:not([type="radio"]), #${label} input:checked`)?.focus();
        }
    }, [center, session, hopsLabel]);
    if (session === null) {
        return null;
    }
    const reach = Number.isInteger(hops) && hops >= 1 ? hops : 1;
    const { directed } = session.status;
    const follow = directed ? direction : "all";
    const centerName = session.data.nodeName(center).name;

    let words: string;
    let rows: React.JSX.Element[];
    let tie: string | undefined;
    if (reach > 1) {
        const around = session.selection.nodes
            .filter((node) => node !== center)
            .map((node) => ({ node, name: session.data.nodeName(node).name }))
            .sort((a, b) => BY_NAME.compare(a.name, b.name));
        // The Hops control under the heading shows the reach, so the heading leaves it out; the
        // status line after a change still says it.
        words = neighborhoodWords(centerName, around.length);
        rows = around.map(({ node, name }) => (
            <DataRow
                key={nodeKey(node)}
                name={name}
                onClick={() => {
                    selectNode(session, node);
                }}
            />
        ));
    } else {
        let page;
        try {
            // By name, as past one hop, where there are no tie values to rank by.
            page = session.data.neighbors(center, { limit: Infinity, direction: follow, sort: { by: "name" } });
        } catch (error) {
            // E_UNKNOWN_ELEMENT: the node left the graph.
            hidden("data.neighbors", error, "E_UNKNOWN_ELEMENT");
            return null;
        }
        tie = page.measuredBy?.attribute;
        words = neighborhoodWords(centerName, page.total);
        rows = page.records.map((neighbor) => (
            <DataRow
                key={nodeKey(neighbor.node.id)}
                name={neighbor.name}
                value={tie === undefined ? undefined : neighbor.weight}
                onClick={() => {
                    selectNode(session, neighbor.node.id);
                }}
            />
        ));
    }
    // The neighbors card seeded on this center, at any reach: one center has one such card, so
    // pressing never adds a second. The card at this reach wins.
    const seeded = session.visibility.conditions.filter(
        (s) =>
            s.effect === "keep" &&
            s.rule.kind === "neighborhood" &&
            s.rule.seeds.length === 1 &&
            s.rule.seeds[0] === center,
    );
    const shown = (rule: (typeof seeded)[number]["rule"]): boolean =>
        rule.kind === "neighborhood" && rule.depth === reach && (rule.direction ?? "all") === follow;
    const filtered = seeded.find((s) => shown(s.rule)) ?? seeded.at(0);
    // That step already on at the reach and direction shown: a press would change nothing, so the command is
    // drawn disabled and its tooltip says why (data-disabled, so the tooltip still shows on hover).
    const applied = filtered?.on === true && shown(filtered.rule);
    const followLabel = `neighbor-follow-${nodeKey(center)}`;

    return (
        // Esc anywhere in the list returns to the center node, unless a control used it first (the
        // Hops field takes back what was typed).
        <section // eslint-disable-line jsx-a11y/no-static-element-interactions -- Esc is a shortcut on the list, not a control; every control in it is native
            ref={heading}
            onKeyDown={(event) => {
                if (event.key === "Escape" && !event.defaultPrevented) {
                    event.preventDefault();
                    returnToDegree = true;
                    selectNode(session, center);
                }
            }}
        >
            {/* The way back to the node's own Values, for a pointer; Esc is the keyboard's. */}
            <Button
                variant="subtle"
                size="compact-xs"
                mx="md"
                mt={4}
                leftSection={<UiGlyph name="chevronLeft" size={PANEL_GRID.CHEVRON} />}
                onClick={() => {
                    returnToDegree = true;
                    selectNode(session, center);
                }}
            >
                {`Back to ${centerName}`}
            </Button>
            {/* The heading is a section title, as Summary is on the node, never smaller than its rows. */}
            <ControlSection label={words} collapsible={false} wrapLabel>
                <Stack gap={4} px="md" py={6}>
                    {/* Each name is the small label above its control (the input rules), drawn once. */}
                    <PanelLabelsProvider showLabels>
                        <FieldRow id={hopsLabel}>
                            {/* A number field, so any reach can be asked for: the walk stops on its own once
                                it has reached everything connected. Arrow keys step it, as typing does. */}
                            <PanelField
                                label="Hops"
                                kind="number"
                                width="fill"
                                value={reach}
                                min={1}
                                step={1}
                                decimalScale={0}
                                onChange={(picked) => {
                                    const next = Number(picked);
                                    if (next === reach || !Number.isInteger(next) || next < 1) {
                                        return;
                                    }
                                    refocusControl = hopsLabel;
                                    void showNeighborhood(session, store, center, next, follow);
                                }}
                            />
                        </FieldRow>
                        {directed && (
                            <FieldRow id={followLabel}>
                                <SegmentedControl
                                    label="Follow"
                                    fullWidth
                                    size="xs"
                                    value={follow}
                                    data={[...FOLLOW]}
                                    onChange={(picked) => {
                                        const next = FOLLOW.find((choice) => choice.value === picked)?.value ?? "all";
                                        refocusControl = followLabel;
                                        void showNeighborhood(session, store, center, reach, next);
                                    }}
                                />
                            </FieldRow>
                        )}
                    </PanelLabelsProvider>
                    {/* Beside the button (the theme flips it left at the window's edge): below, it would cover
                        the first neighbor's name, part of the answer. */}
                    <Tooltip position="right" label={applied ? NEIGHBOR_FILTER_APPLIED_WORDS : NEIGHBOR_FILTER_WORDS}>
                        <Button
                            variant="default"
                            size="compact-xs"
                            style={{ alignSelf: "flex-start" }}
                            aria-disabled={applied || undefined}
                            data-disabled={applied || undefined}
                            onClick={() => {
                                if (applied) {
                                    return;
                                }
                                // A command, never a toggle: it adds this center's card at the
                                // reach shown, or turns that card on; only the card's own checkbox
                                // in Filters turns it off.
                                const rule = {
                                    kind: "neighborhood",
                                    seeds: [center],
                                    depth: reach,
                                    ...(follow === "all" ? {} : { direction: follow }),
                                } as const;
                                const { visibility } = session;
                                void writeCondition(store, () =>
                                    filtered === undefined
                                        ? visibility.addCondition({ effect: "keep", rule })
                                        : visibility.updateCondition(filtered.id, { on: true, rule }),
                                );
                            }}
                        >
                            Filter to neighbors
                        </Button>
                    </Tooltip>
                </Stack>
                {tie !== undefined && <DataRowHeader label="Neighbor" unit={tie} />}
                {rows}
            </ControlSection>
        </section>
    );
}

/**
 * One edge's Values tab: its two ends, each a link that selects that node, and the file's
 * attributes, then Results: what each run measured on it. An edge is reached from the Edges table
 * (tier1-design.md task T12) or by a click on it on the canvas.
 * @param props - Component props
 * @param props.id - The edge
 * @returns The tab
 */
export function EdgeValues({ id }: Readonly<{ id: string }>): React.JSX.Element | null {
    const { session } = useWorkspace();
    const edge = session?.data.edge(id);
    // A find pick of this edge puts focus on the inspector's title, as the node view does.
    useEffect(() => {
        if (edge !== undefined && takeValuesFocus()) {
            focusInspectorTitle();
        }
    });
    if (session === null || edge === undefined) {
        return null;
    }
    // What each finished run measured on this edge (edge betweenness and the like).
    const results = finishedRuns(session).flatMap((run) => {
        const value = run.result.edge(id)?.[run.field];
        return typeof value === "number" ? [{ run, value }] : [];
    });
    const [from, to] = edgeEnds(session);
    return (
        <>
            <ControlSection label="Summary" collapsible={false} headingLevel={3}>
                <DataRow
                    name={from}
                    value={String(edge.source)}
                    onClick={() => {
                        selectNode(session, edge.source);
                    }}
                />
                <DataRow
                    name={to}
                    value={String(edge.target)}
                    onClick={() => {
                        selectNode(session, edge.target);
                    }}
                />
                <TypeRow session={session} kind="edge" id={id} />
                <SourceRow session={session} kind="edge" id={id} />
                <AttributeRows rows={fileAttributes(session, "edge", edge)} />
            </ControlSection>
            {results.length > 0 && (
                <ControlSection label="Results" collapsible={false} headingLevel={3}>
                    {results.map(({ run, value }) => (
                        <DataRow key={run.id} stat name={run.label} value={formatNumber(value)} />
                    ))}
                </ControlSection>
            )}
        </>
    );
}

/**
 * The type a join or an import gave a node or an edge, named as the Table's column of types is.
 * @param props - Component props
 * @param props.session - the element's session
 * @param props.kind - nodes or edges
 * @param props.id - the node or edge
 * @returns the row, as the other stat rows are, "No value" for a record with no type; nothing while the graph's
 * records of its kind have no types
 */
function TypeRow({
    session,
    kind,
    id,
}: Readonly<{ session: GraphSession; kind: RecordKind; id: NodeId }>): React.JSX.Element | null {
    const value = typeValue(session, kind);
    if (value === undefined) {
        return null;
    }
    return <DataRow stat name={value.plainName} value={session.data.typeOf(kind, id) ?? NO_VALUE} />;
}

/**
 * The files a node or an edge came from, read from graphty-element's `session.data.sourcesOf`
 * and named as `session.data.sources()` names them (#11540).
 * @param props - Component props
 * @param props.session - the element's session
 * @param props.kind - nodes or edges
 * @param props.id - the node or edge
 * @returns the row, "Sources" when several loads supplied it; nothing when no load recorded it
 */
function SourceRow({
    session,
    kind,
    id,
}: Readonly<{ session: GraphSession; kind: RecordKind; id: NodeId }>): React.JSX.Element | null {
    const keys = session.data.sourcesOf(id, { kind });
    if (keys.length === 0) {
        return null;
    }
    const loads = session.data.sources();
    const names = keys.map((key) => loads.find((each) => each.key === key)?.name ?? key);
    return <DataRow stat name={names.length > 1 ? "Sources" : "Source"} value={names.join(", ")} />;
}

/** How many selected edges the list names before "N more edges". */
const EDGES_LISTED = 20;

/**
 * The selected edges, each by its two ends' names and, when a rule selected them, the value of
 * each column the rule tested: a list answers with names, not counts.
 * @param props - Component props
 * @param props.session - the element's session.
 * @returns The section, or nothing with no edge selected
 */
function SelectedEdges({ session }: Readonly<{ session: GraphSession }>): React.JSX.Element | null {
    const ids = session.selection.edges;
    if (ids.length === 0) {
        return null;
    }
    const records = ids.slice(0, EDGES_LISTED).flatMap((id) => session.data.edge(id) ?? []);
    const testedPaths = session.selection.originPaths;
    const tested = session.data
        .attributes()
        .filter((column) => column.kind === "edge" && testedPaths.includes(column.path));
    return (
        <ControlSection label="Selected edges" collapsible={false} headingLevel={3}>
            {tested.length > 0 && <DataRowHeader label="Edge" unit={tested.map((c) => c.plainName).join(" / ")} />}
            {records.map((edge) => (
                <DataRow
                    key={edge.id}
                    stat
                    name={edgeName(session, edge)}
                    value={tested
                        .map((c) =>
                            edge[c.name] === undefined || edge[c.name] === null ? "" : valueText(edge[c.name]),
                        )
                        .join(" / ")}
                />
            ))}
            {ids.length > records.length && (
                <Text size="sm" c="dimmed" pl={PANEL_GRID.PAD_LEFT} pr={PANEL_GRID.PAD_RIGHT} py={2}>
                    {count(ids.length - records.length, "more edge")}
                </Text>
            )}
        </ControlSection>
    );
}

/**
 * The selection's attribute rows: every attribute the selected nodes carry, then every node column
 * from the file none of them carries ("0 of 4 have a value"), so a missing column is said, not
 * left out.
 * @param session - the element's session.
 * @param statistics - the selection's statistics.
 * @returns the rows, as path, name and words.
 */
function summaryRows(
    session: GraphSession,
    statistics: SelectionStatistics,
): { path: string; name: string; value: string }[] {
    if (statistics.nodes === 0) {
        return [];
    }
    const columns = session.data.attributes();
    const carried = statistics.attributes.map((attribute) => ({
        path: attribute.path,
        name: attribute.plainName,
        value: attributeSummary(
            attribute,
            columns.find((column) => column.kind === "node" && column.path === attribute.path),
            statistics.nodes,
        ),
    }));
    const empty = columns
        .filter(
            (column) =>
                column.kind === "node" &&
                (column.origin === "imported" || column.origin === "joined") &&
                !statistics.attributes.some((attribute) => attribute.path === column.path),
        )
        .map((column) => ({
            path: column.path,
            name: column.plainName,
            value: attributeSummary({ count: 0 }, column, statistics.nodes),
        }));
    return [...carried, ...empty];
}

/**
 * Several elements' Values (tier1-design.md section 2.7): what the selection adds up to, from
 * graphty-element's `selection.statistics()`.
 * @param props - Component props
 * @param props.version - Changes whenever the element reports a change
 * @returns The Summary
 */
export function SeveralValues({ version }: Readonly<{ version: number }>): React.JSX.Element | null {
    const { session } = useWorkspace();
    const statistics = useAsyncValue(() => session?.selection.statistics() ?? null, version);
    if (statistics === undefined || session === null) {
        return null;
    }
    return (
        <>
            <ControlSection label="Summary" collapsible={false} headingLevel={3}>
                {statistics.nodes > 0 && <DataRow stat name="Nodes" value={statistics.nodes} />}
                {statistics.edges > 0 && <DataRow stat name="Edges" value={statistics.edges} />}
                {/* Edges that join two selected nodes, selected or not: only meaningful for two or more
                nodes, and named so it is not read as more selected edges. */}
                {statistics.nodes >= 2 && (
                    <DataRow stat name="Edges joining these nodes" value={statistics.inducedEdges} />
                )}
                {statistics.degree !== undefined && (
                    <DataRow
                        stat
                        name={degreeLabel(session)}
                        value={rangeWords(statistics.degree.min, statistics.degree.max)}
                    />
                )}
                {summaryRows(session, statistics).map(({ path, name, value }) => (
                    <DataRow key={path} stat name={name} value={value} />
                ))}
            </ControlSection>
            <SelectedEdges session={session} />
        </>
    );
}
