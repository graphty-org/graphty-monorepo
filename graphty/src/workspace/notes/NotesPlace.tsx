import "./notes.css";

import { ControlSection, SegmentedControl } from "@graphty/compact-mantine";
import type { GraphSession, Note, NoteTarget, NoteTargetInput } from "@graphty/graphty-element/session";
import {
    ActionIcon,
    Button,
    Group,
    Input,
    Pill,
    Select,
    Stack,
    TagsInput,
    Text,
    Textarea,
    Tooltip,
} from "@mantine/core";
import React, { useEffect, useRef, useState } from "react";

import { CommandButton } from "../frame/CommandButton";
import { GLYPHS } from "../glyphs";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import { aboutWords, type NoteSort, noteTimeWords, sortNotes, targetStateWords, targetWords } from "./words";

/**
 * Re-renders whenever the notes change, and when the filter or the data change what a target
 * points at.
 * @param session - the element's session, or null.
 * @returns a number that changes with each change.
 */
function useNotesVersion(session: GraphSession | null): number {
    // on reload: fresh: derived: a redraw count, read again from the session's notes
    const [version, setVersion] = useState(0);
    useEffect(() => {
        if (session === null) {
            return undefined;
        }
        const bump = (): void => {
            setVersion((v) => v + 1);
        };
        const offs = (["note:changed", "visibility:changed", "project:changed", "run:changed"] as const).map((event) =>
            session.on(event, bump),
        );
        return () => {
            offs.forEach((off) => {
                off();
            });
        };
    }, [session]);
    return version;
}

/**
 * Opens a note's target in the inspector: selects its node or edges, clears the selection for the
 * graph, or opens a run's row.
 * @param session - the session.
 * @param note - the note.
 * @param index - which of its targets.
 * @param openRun - opens a run's row.
 */
function openTarget(session: GraphSession, note: Note, index: number, openRun: (run: string) => void): void {
    const target = note.targets[index];
    if ("graph" in target) {
        session.selection.clear({ cause: "user" });
    } else if ("result" in target) {
        openRun(target.result);
    } else {
        void session.selection.apply({ note: note.id, target: index }, "replace", { cause: "user" });
    }
}

/**
 * How a note is named inside its controls' names, so two notes' controls never share a name:
 * its first line, cut at 40 characters.
 * @param text - the note's text.
 * @returns the words.
 */
function noteName(text: string): string {
    const line = text.trim().split("\n")[0] ?? "";
    return line.length > 40 ? `${line.slice(0, 39).trimEnd()}...` : line;
}

/** Props for Chips. */
interface ChipsProps {
    readonly session: GraphSession;
    readonly targets: readonly (NoteTarget | NoteTargetInput)[];
    /** What each target points at now; absent for the editor's targets. */
    readonly states?: readonly (string | null)[];
    /** Opens a target; absent for the editor's targets, which are only shown. */
    readonly onOpen?: (index: number) => void;
    /** Whether the chips are in the Tab order. */
    readonly tabbable?: boolean;
    /** The note's text, which each chip's name ends with; absent for the editor's targets. */
    readonly note?: string;
}

/**
 * A note's target chips: each target's name, a button that opens it, with the words for a target
 * the filter hides or the data no longer holds.
 * @param props - Component props
 * @param props.session - The session
 * @param props.targets - The targets
 * @param props.states - What each target points at now, in words or null
 * @param props.onOpen - Opens a target
 * @param props.tabbable - Whether the chips are in the Tab order
 * @param props.note - The note's text, which each chip's name ends with
 * @returns The chips
 */
function Chips({ session, targets, states, onOpen, tabbable = true, note }: ChipsProps): React.JSX.Element {
    return (
        <Group gap={4}>
            {targets.map((target, index) => {
                const words = targetWords(session, target);
                const state = states?.[index] ?? null;
                return (
                    <Group key={`${String(index)}:${words}`} gap={4} wrap="nowrap">
                        {onOpen === undefined ? (
                            <Text size="xs" fw={600}>
                                {words}
                            </Text>
                        ) : (
                            <Button
                                size="xs"
                                variant="light"
                                tabIndex={tabbable ? 0 : -1}
                                aria-label={note === undefined ? undefined : `${words}, in note: ${noteName(note)}`}
                                onClick={() => {
                                    onOpen(index);
                                }}
                            >
                                {words}
                            </Button>
                        )}
                        {state !== null && (
                            <Text size="xs" c="dimmed">
                                {state}
                            </Text>
                        )}
                    </Group>
                );
            })}
        </Group>
    );
}

/**
 * The editor at the top of the list: what the note is about, the text, Save and Cancel. Mod+Enter
 * saves from anywhere in it; Esc closes an empty one and leaves a written one open with its text.
 * @param props - Component props
 * @param props.onSaved - Called with the new note's id once it is saved
 * @param props.onClosed - Called once Cancel, or Esc on an empty note, has closed it
 * @returns The editor, or null when no note is being written
 */
function Editor({
    onSaved,
    onClosed,
}: Readonly<{ onSaved: (id: string) => void; onClosed: () => void }>): React.JSX.Element | null {
    const { session, store } = useWorkspace();
    const draft = useWorkspaceState((state) => state.noteDraft);
    const warningClosed = useWorkspaceState((state) => state.authorWarningClosed);
    // on reload: fresh: notice: why the last save was refused
    const [error, setError] = useState<string | null>(null);
    // Add note while a note is open (its text kept, or new targets) puts the cursor back in it:
    // notes.add writes a fresh `targets`, typing does not.
    const field = useRef<HTMLTextAreaElement>(null);
    const targets = draft?.targets;
    useEffect(() => {
        field.current?.focus();
    }, [targets]);
    if (session === null || draft === null) {
        return null;
    }
    const close = (): void => {
        store.set({ noteDraft: null });
        onClosed();
    };
    const save = (): void => {
        if (draft.text.trim() === "") {
            setError("Write something first");
            return;
        }
        let id: string;
        try {
            id = session.notes.add({ text: draft.text, targets: draft.targets, tags: draft.tags ?? [] });
        } catch {
            setError("This note could not be saved");
            return;
        }
        setError(null);
        store.set({ noteDraft: null, announcement: `Note added about ${aboutWords(session, draft.targets)}` });
        onSaved(id);
    };
    return (
        <Stack
            gap={6}
            px="md"
            py="xs"
            className="nt-editor"
            // Mod+Enter saves from anywhere in the editor, its buttons too.
            onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    save();
                }
            }}
        >
            {session.config.author === undefined && !warningClosed && (
                <Group gap={4} wrap="nowrap">
                    <GLYPHS.warning size={14} aria-hidden />
                    <Text size="xs" style={{ flex: 1 }}>
                        No author name
                    </Text>
                    <Button
                        size="compact-xs"
                        variant="subtle"
                        onClick={() => {
                            store.set({ dialog: "settings:general" });
                        }}
                    >
                        Set name
                    </Button>
                    <Tooltip label="Dismiss">
                        <ActionIcon
                            variant="subtle"
                            size="sm"
                            aria-label="Dismiss"
                            onClick={() => {
                                store.set({ authorWarningClosed: true });
                            }}
                        >
                            <GLYPHS.close size={14} aria-hidden />
                        </ActionIcon>
                    </Tooltip>
                </Group>
            )}
            <Input.Wrapper label="About" size="xs">
                <Chips session={session} targets={draft.targets} />
            </Input.Wrapper>
            <Textarea
                ref={field}
                label="Note"
                size="xs"
                autosize
                minRows={3}
                data-autofocus
                autoFocus
                value={draft.text}
                error={error}
                onChange={(event) => {
                    store.set({ noteDraft: { ...draft, text: event.currentTarget.value } });
                }}
                onKeyDown={(event) => {
                    if (event.key === "Escape" && draft.text.trim() === "") {
                        event.preventDefault();
                        close();
                    }
                }}
            />
            <TagsInput
                label="Tags"
                size="xs"
                data={session.notes.tags()}
                value={[...(draft.tags ?? [])]}
                clearable
                onChange={(tags) => {
                    store.set({ noteDraft: { ...draft, tags } });
                }}
            />
            <Group gap={6} justify="flex-end">
                <Button size="compact-sm" variant="subtle" onClick={close}>
                    Cancel
                </Button>
                <Button size="compact-sm" onClick={save}>
                    Save note
                </Button>
            </Group>
        </Stack>
    );
}

/**
 * A list of notes, each its text, its target chips, when it was written and Delete. The list is
 * one Tab stop; Up and Down move between notes, Delete removes the focused one, and focus then
 * goes to the next note, or to `onEmptied` when none is left. The Notes place lists every note;
 * the inspector's Notes tab lists the notes about what it shows.
 * @param props - Component props
 * @param props.notes - The notes, in the order shown
 * @param props.pending - The note to focus once the list has drawn it; a note just saved sets it
 * @param props.onEmptied - Called when Delete removes the last note, to put focus somewhere
 * @returns The list
 */
export function NoteList({
    notes,
    pending: given,
    onEmptied,
}: Readonly<{
    notes: readonly Note[];
    pending?: React.RefObject<string | null>;
    onEmptied?: () => void;
}>): React.JSX.Element | null {
    const { session, store } = useWorkspace();
    // on reload: fresh: pointer: the note the arrow keys are on
    const [active, setActive] = useState(0);
    const items = useRef<(HTMLLIElement | null)[]>([]);
    const own = useRef<string | null>(null);
    // The note to focus once the list has drawn it: the next one after a delete.
    const pending = given ?? own;
    const current = Math.min(active, Math.max(notes.length - 1, 0));
    useEffect(() => {
        const index = notes.findIndex((note) => note.id === pending.current);
        if (index >= 0) {
            pending.current = null;
            setActive(index);
            items.current[index]?.focus();
        }
    }, [notes, pending]);
    if (session === null || notes.length === 0) {
        return null;
    }

    const focusAt = (index: number): void => {
        setActive(index);
        items.current[index]?.focus();
    };
    const remove = (index: number): void => {
        const note = notes.at(index);
        if (note === undefined) {
            return;
        }
        // The next note, or the one above when the last one goes, or onEmptied when none is left.
        const next = notes.at(index + 1) ?? (index > 0 ? notes.at(index - 1) : undefined);
        if (next === undefined) {
            onEmptied?.();
        } else {
            pending.current = next.id;
        }
        session.notes.remove(note.id);
    };
    const openRun = (run: string): void => {
        store.set({ inspected: { kind: "run-row", id: run } });
    };

    return (
        <ul className="nt-list" aria-label="Notes">
            {notes.map((note, index) => {
                const status = session.notes.status(note.id);
                const tabbable = index === current;
                return (
                    <li // eslint-disable-line jsx-a11y/no-noninteractive-element-interactions -- a note in a roving list; arrow keys move between notes, as the ARIA practices describe
                        key={note.id}
                        ref={(node) => {
                            items.current[index] = node;
                        }}
                        tabIndex={tabbable ? 0 : -1} // eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- the roving tab stop of the note list
                        aria-label={note.text}
                        className="nt-note"
                        onFocus={(event) => {
                            if (event.target === event.currentTarget) {
                                setActive(index);
                            }
                        }}
                        onKeyDown={(event) => {
                            if (event.target !== event.currentTarget) {
                                return;
                            }
                            if (event.key === "ArrowDown" && index < notes.length - 1) {
                                event.preventDefault();
                                focusAt(index + 1);
                            } else if (event.key === "ArrowUp" && index > 0) {
                                event.preventDefault();
                                focusAt(index - 1);
                            } else if (event.key === "Delete") {
                                event.preventDefault();
                                remove(index);
                            }
                        }}
                    >
                        <Text
                            size="sm"
                            className="nt-note-text"
                            td={note.done === undefined ? undefined : "line-through"}
                        >
                            {note.text}
                        </Text>
                        {note.tags !== undefined && (
                            <Group gap={4} aria-label="Tags">
                                {note.tags.map((tag) => (
                                    // eslint-disable-next-line graphty/no-value-free-pills -- a note's tags are the note's own labels, shown as tags
                                    <Pill key={tag} size="xs">
                                        {tag}
                                    </Pill>
                                ))}
                            </Group>
                        )}
                        <div className="nt-note-foot">
                            <Chips
                                session={session}
                                targets={note.targets}
                                states={status.targets.map((target) => targetStateWords(target.state))}
                                tabbable={tabbable}
                                note={note.text}
                                onOpen={(target) => {
                                    openTarget(session, note, target, openRun);
                                }}
                            />
                            <Text size="xs" c="dimmed">
                                {[note.author, noteTimeWords(note.time, note.edited)]
                                    .filter((part) => part !== undefined)
                                    .join(", ")}
                            </Text>
                            <Tooltip label={note.done === undefined ? "Mark done" : "Mark open"}>
                                <ActionIcon
                                    variant={note.done === undefined ? "subtle" : "light"}
                                    size="sm"
                                    aria-label={`${note.done === undefined ? "Mark done" : "Mark open"}: ${noteName(note.text)}`}
                                    aria-pressed={note.done !== undefined}
                                    tabIndex={tabbable ? 0 : -1}
                                    onClick={() => {
                                        session.notes.update(note.id, { done: note.done === undefined });
                                    }}
                                >
                                    <GLYPHS.check size={14} aria-hidden />
                                </ActionIcon>
                            </Tooltip>
                            <Tooltip label="Delete note">
                                <ActionIcon
                                    variant="subtle"
                                    size="sm"
                                    aria-label={`Delete note: ${noteName(note.text)}`}
                                    tabIndex={tabbable ? 0 : -1}
                                    onClick={() => {
                                        remove(index);
                                    }}
                                >
                                    <GLYPHS.delete size={14} aria-hidden />
                                </ActionIcon>
                            </Tooltip>
                        </div>
                    </li>
                );
            })}
        </ul>
    );
}

/** The Notes place's filter and order: every field "all" or null shows every note. */
export interface NoteView {
    readonly status: "all" | "open" | "done";
    readonly tag: string | null;
    readonly author: string | null;
    readonly sort: NoteSort;
}

const ALL_NOTES: NoteView = { status: "all", tag: null, author: null, sort: "newest" };

/**
 * The filters over the notes: Status, Tag and Author (each only once a note has one), and Sort.
 * @param props - Component props
 * @param props.view - The filter and order now
 * @param props.tags - Every tag in use
 * @param props.authors - Every author in use
 * @param props.onChange - Called with the new filter and order
 * @returns The row
 */
function NoteFilters({
    view,
    tags,
    authors,
    onChange,
}: Readonly<{
    view: NoteView;
    tags: readonly string[];
    authors: readonly string[];
    onChange: (view: NoteView) => void;
}>): React.JSX.Element {
    // A one-of under six is grouped buttons, each on its own line; Tag and Author, the two lists
    // of what is in use, share one line (the input rules).
    const grouped = (
        label: string,
        value: string,
        data: { value: string; label: string }[],
        set: (v: string) => void,
    ): React.JSX.Element => (
        <Input.Wrapper label={label} size="xs">
            <SegmentedControl fullWidth size="xs" data={data} value={value} onChange={set} />
        </Input.Wrapper>
    );
    const pick = (
        label: string,
        value: string,
        values: readonly string[],
        set: (v: string) => void,
    ): React.JSX.Element => (
        <Select
            size="xs"
            label={label}
            data={[{ value: "", label: "All" }, ...values.map((entry) => ({ value: entry, label: entry }))]}
            value={value}
            allowDeselect={false}
            comboboxProps={{ withinPortal: false }}
            style={{ flex: "1 1 0", minWidth: 0 }}
            onChange={(picked) => {
                if (picked !== null) {
                    set(picked);
                }
            }}
        />
    );
    return (
        <Stack gap={4} px="md" py={4} className="nt-filters">
            {grouped(
                "Status",
                view.status,
                [
                    { value: "all", label: "All" },
                    { value: "open", label: "Open" },
                    { value: "done", label: "Done" },
                ],
                (status) => {
                    onChange({ ...view, status: status as NoteView["status"] });
                },
            )}
            {tags.length + authors.length > 0 && (
                <Group gap={6} wrap="nowrap" align="flex-end">
                    {tags.length > 0 &&
                        pick("Tag", view.tag ?? "", tags, (tag) => {
                            onChange({ ...view, tag: tag === "" ? null : tag });
                        })}
                    {authors.length > 0 &&
                        pick("Author", view.author ?? "", authors, (author) => {
                            onChange({ ...view, author: author === "" ? null : author });
                        })}
                </Group>
            )}
            {grouped(
                "Sort",
                view.sort,
                [
                    { value: "newest", label: "Newest" },
                    { value: "oldest", label: "Oldest" },
                    { value: "element", label: "Element" },
                ],
                (sort) => {
                    onChange({ ...view, sort: sort as NoteSort });
                },
            )}
        </Stack>
    );
}

/**
 * The Notes place (tier2-design.md section 3): the editor when a note is being written, the
 * filter row, then the notes, newest first unless the reader picked another order (`NoteList`). A saved note takes focus itself; Cancel, or deleting the last
 * note, puts focus on "+".
 * @returns The Notes place
 */
export function NotesPlace(): React.JSX.Element {
    const { session, store } = useWorkspace();
    // Re-reads the notes on every change to them, or to what their targets point at.
    useNotesVersion(session);
    const editing = useWorkspaceState((state) => state.noteDraft !== null);
    // The reader's Status, Tag, Author and Sort live in the kept notesView, so a reload keeps them.
    const view = useWorkspaceState((state) => state.notesView) ?? ALL_NOTES;
    const setView = (next: NoteView): void => {
        store.set({ notesView: next });
    };
    const any = (session?.notes.counts().notes ?? 0) > 0;
    const tags = session?.notes.tags() ?? [];
    const authors = session?.notes.authors() ?? [];
    // A tag or author no note carries any more shows every note again.
    const tag = view.tag !== null && tags.includes(view.tag) ? view.tag : undefined;
    const author = view.author !== null && authors.includes(view.author) ? view.author : undefined;
    const notes =
        session === null
            ? []
            : sortNotes(
                  session,
                  session.notes.list({
                      ...(view.status === "all" ? {} : { done: view.status === "done" }),
                      ...(tag === undefined ? {} : { tag }),
                      ...(author === undefined ? {} : { author }),
                  }),
                  view.sort,
              );
    const plus = useRef<HTMLSpanElement>(null);
    // The note to focus once the list has drawn it: the one just saved.
    const pending = useRef<string | null>(null);
    const focusWhenDrawn = (id: string): void => {
        pending.current = id;
    };
    const focusPlus = (): void => {
        plus.current?.querySelector("button")?.focus();
    };

    return (
        <section className="nt" aria-label="Notes place">
            <ControlSection
                label="Notes"
                collapsible={false}
                actions={
                    <span ref={plus}>
                        <CommandButton id="notes.add" icon={<GLYPHS.add size={14} aria-hidden />} />
                    </span>
                }
            >
                {/* A saved note takes focus itself, so it reads whole: focus on "+" opened its
                    tooltip over the note just written. A closed one hands focus to "+", where it
                    was opened, rather than dropping it to the page. */}
                <Editor onSaved={focusWhenDrawn} onClosed={focusPlus} />
                {any && <NoteFilters view={view} tags={tags} authors={authors} onChange={setView} />}
                {notes.length === 0 ? (
                    !editing && (
                        <Text size="sm" c="dimmed" px="md" py="xs">
                            {any ? "No matching notes." : "No notes."}
                        </Text>
                    )
                ) : (
                    <NoteList notes={notes} pending={pending} onEmptied={focusPlus} />
                )}
            </ControlSection>
        </section>
    );
}
