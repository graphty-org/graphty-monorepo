import React, { lazy, Suspense, useMemo } from "react";

import { modelName } from "../canvas/models";
import { useWorkspace, useWorkspaceState } from "../state/WorkspaceContext";
import { CUSTOM_MODEL, failureWords } from "./words";

/** The dialog's own chunk: it reaches the Style panel's rows, which the start page never shows. */
const CustomModelDialog = lazy(() => import("./dialogs").then((module) => ({ default: module.CustomModelDialog })));

/**
 * The Load custom model dialog opened from the Main menu's Add custom model..., which has no layer to
 * write to: Add to project adds the model to the project, where the Models pop-over shows it, with
 * the settings chosen in the dialog as its own (one undo step), and says so in a notice.
 * Open while the workspace dialog is "custom-model". Opened by a project model's pencil in the Models
 * pop-over (`customModelDraft.editing`), it edits that model instead, and Save model says it is saved.
 * @returns The dialog, or nothing while closed.
 */
export function CustomModelHost(): React.JSX.Element | null {
    const { store, session } = useWorkspace();
    const opened = useWorkspaceState((state) => state.dialog === "custom-model");
    // Read as the dialog opens: Save model clears the kept draft before onAdd.
    const editing = useMemo(() => opened && store.get().customModelDraft?.editing !== undefined, [opened, store]);
    if (!opened || session === null) {
        return null;
    }
    return (
        <Suspense fallback={null}>
            <CustomModelDialog
                forLayer={false}
                onAdd={(ref, _settings, refs, saveDefaults) => {
                    const name = modelName(session, ref);
                    let message = refs.length > 1 ? CUSTOM_MODEL.addedMany(refs.length) : CUSTOM_MODEL.added(name);
                    if (editing) {
                        message = CUSTOM_MODEL.saved(name);
                    }
                    store.set({ dialog: null, notice: { message } });
                    // The dialog's settings are the model's own: every layer drawing it starts from them.
                    if (saveDefaults !== undefined) {
                        session.transaction(CUSTOM_MODEL.settingsStep(name), saveDefaults).catch((error: unknown) => {
                            store.set({
                                notice: { message: failureWords("Model settings", "kept", error), error: true },
                            });
                        });
                    }
                }}
                onClose={() => {
                    store.set({ dialog: null });
                }}
            />
        </Suspense>
    );
}
