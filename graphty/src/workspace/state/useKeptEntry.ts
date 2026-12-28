import { useCallback, useEffect, useRef } from "react";

import type { WorkspaceState } from "./store";
import { useWorkspace, useWorkspaceState } from "./WorkspaceContext";

/** The kept workspace records a mounted control keeps one entry of. */
type EntryField =
    | "conditionCardsOpen"
    | "conditionCards"
    | "conditionDrafts"
    | "stepDrafts"
    | "linksWhere"
    | "dataPageWork"
    | "textDrafts"
    | "bindingDrafts"
    | "bulkBindings"
    | "groupLists"
    | "matchesWork"
    | "questionPicks"
    | "layoutWork"
    | "analyzeWork"
    | "serverWork";

/** What one entry of such a record holds. */
type EntryOf<F extends EntryField> = WorkspaceState[F][string];

/** A new value for an entry, or a function of the entry as the store holds it now. */
type EntryChange<F extends EntryField> =
    EntryOf<F> | undefined | ((was: EntryOf<F> | undefined) => EntryOf<F> | undefined);

/**
 * One entry of a kept workspace record, held while the control that shows it is mounted: read from
 * the store, written back on each change, and gone when the control goes (its card closed), so a
 * reload puts it back only where the same control opens again.
 * @param field - the record.
 * @param key - the entry's key.
 * @returns the entry (undefined: none), and what sets it (undefined, or an empty object, removes it),
 *     to a value or by a function of the entry now, so changes made one after another all land.
 */
export function useKeptEntry<F extends EntryField>(
    field: F,
    key: string,
): readonly [EntryOf<F> | undefined, (change: EntryChange<F>) => void] {
    const { store } = useWorkspace();
    const value = useWorkspaceState((state) => state[field][key] as EntryOf<F> | undefined);
    const latest = useRef(value);
    latest.current = value;
    const set = useCallback(
        (change: EntryChange<F>) => {
            store.set((state) => {
                const { [key]: was, ...rest } = state[field];
                const next = typeof change === "function" ? change(was as EntryOf<F> | undefined) : change;
                const none = next === undefined || (typeof next === "object" && Object.keys(next).length === 0);
                return { [field]: none ? rest : { ...rest, [key]: next } };
            });
        },
        [store, field, key],
    );
    useEffect(() => {
        // StrictMode runs the removal below once at mount: put back what it took.
        if (latest.current !== undefined) {
            set(latest.current);
        }
        return () => {
            set(undefined);
        };
    }, [set]);
    return [value, set];
}
