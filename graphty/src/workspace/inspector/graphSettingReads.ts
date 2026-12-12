/**
 * What both Graph settings panels read: the lighting options' words, and the settings that change
 * nothing in the current view.
 */

import { type Lighting, LIGHTING_VALUES } from "@graphty/graphty-element/schema";
import type { GraphSession, GraphSettingKey } from "@graphty/graphty-element/session";
import { useEffect, useState } from "react";

import type { WorkspaceState, WorkspaceStore } from "../state/store";
import { useWorkspaceState } from "../state/WorkspaceContext";
import { settingsNotInEffect, SHOWN_SETTINGS } from "./settingsInEffect";

/** Lighting's options, in the app's words. */
const LIGHTING_WORDS: Readonly<Record<Lighting, string>> = {
    studio: "Studio",
    headlight: "Headlight",
    matte: "Matte",
    flat: "Flat",
};

/** Lighting's options for a drop-down, in the app's words. */
export const LIGHTING_OPTIONS = LIGHTING_VALUES.map((value) => ({ value, label: LIGHTING_WORDS[value] }));

/**
 * Sets the reader's lighting from a drop-down's pick, ignoring a value that is not a lighting.
 * @param store - the workspace store.
 * @param picked - the picked value.
 */
export function pickLighting(store: WorkspaceStore, picked: string | number | null): void {
    const next = LIGHTING_VALUES.find((value) => value === picked);
    if (next !== undefined) {
        store.set({ lighting: next });
    }
}

/**
 * The reader's label settings, which Graph settings shows and the element host writes on the element.
 * @returns them, re-read on every change.
 */
export function useLabelSettings(): Pick<
    WorkspaceState,
    "labelsAvoid" | "keepUpright" | "labelText" | "labelSampleCell"
> {
    return {
        labelsAvoid: useWorkspaceState((state) => state.labelsAvoid),
        keepUpright: useWorkspaceState((state) => state.keepUpright),
        labelText: useWorkspaceState((state) => state.labelText),
        labelSampleCell: useWorkspaceState((state) => state.labelSampleCell),
    };
}

/**
 * The settings that change nothing in the current view, held in state and re-read on every
 * project change (the view is project state). Read during render instead, the answer changed only
 * when something else happened to re-render the panel: a render React threw away because its
 * state had not changed still recorded the new keys, so the focus keeper's effect never ran for
 * them and focus fell to the panel's last row.
 * @param session - the element's session, or null.
 * @param shown - the settings the panel draws, by key.
 * @returns the hidden settings' keys.
 */
export function useNotInEffect(
    session: GraphSession | null,
    shown: Readonly<Partial<Record<GraphSettingKey, string>>> = SHOWN_SETTINGS,
): readonly GraphSettingKey[] {
    // on reload: fresh: read: read again from graphty-element at start
    const [hidden, setHidden] = useState(() => notInEffectKey(session, shown));
    useEffect(() => {
        const update = (): void => {
            setHidden(notInEffectKey(session, shown));
        };
        update();
        return session?.on("project:changed", update);
    }, [session, shown]);
    return hidden === "" ? [] : (hidden.split(",") as GraphSettingKey[]);
}

/**
 * The hidden settings as one string, so an unchanged answer is an unchanged state.
 * @param session - the element's session, or null.
 * @param shown - the settings the panel draws, by key.
 * @returns the keys, comma-separated.
 */
function notInEffectKey(
    session: GraphSession | null,
    shown: Readonly<Partial<Record<GraphSettingKey, string>>>,
): string {
    return session === null ? "" : settingsNotInEffect(session, shown).join(",");
}
