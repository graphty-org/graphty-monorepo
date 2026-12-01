import { KEYMAP_DESCRIPTORS, type KeymapAction } from "@graphty/graphty-element/catalog";
import type { GraphSession } from "@graphty/graphty-element/session";

import { defineRegistration } from "../commands/registry";
import { selectionClearedWords } from "../inspector/words";
import { unlessUnsaved } from "../project/actions";
import { askIfDraftOpen } from "../source-steps/preview";
import { newProjectId, type WorkspaceStore } from "../state/store";
import { panelsInView } from "../time/timeActions";
import { nothingDrawn } from "../toolbar/disabledReasons";
import { cyclePanel } from "./focus";
import { historyTip, undoOrRedo } from "./historyWords";

/**
 * Undo or Redo, asking Commit / Discard / Cancel when a source card's draft holds the history
 * (`E_DRAFT_OPEN`, the source-steps experiment).
 * @param session - the element's session.
 * @param undo - true for Undo.
 * @param workspace - the workspace store.
 * @returns settles once done or asked.
 */
async function historyStep(session: GraphSession, undo: boolean, workspace: WorkspaceStore): Promise<void> {
    try {
        await undoOrRedo(session, undo, workspace);
    } catch (error) {
        if (!askIfDraftOpen(workspace, error, () => historyStep(session, undo, workspace))) {
            throw error;
        }
    }
}

/**
 * The keys graphty-element publishes for one of its graph keys, so Undo, Redo and Clear selection
 * show exactly the keys the element's keymap answers. The keys themselves are answered by that
 * keymap (`attachKeymap`, attached by `useCommandKeys`), never dispatched as these commands.
 * @param action - The keymap action.
 * @returns Its keys.
 */
function graphKeys(action: KeymapAction): readonly string[] {
    return KEYMAP_DESCRIPTORS.find((entry) => entry.action === action)?.keys ?? [];
}

/** Where Help > Documentation goes. */
const DOCUMENTATION_URL = "https://graphty.app/docs/";

/**
 * The Frame's own commands: New project, Rename, Undo and Redo, the two places, selecting all and
 * clearing the selection, and Help.
 */
export const registration = defineRegistration({
    owner: "frame",
    commands: [
        {
            id: "project.new",
            label: "New project",
            group: "Project",
            run: (ctx) => {
                unlessUnsaved(ctx, () => {
                    ctx.workspace.set((state) => ({
                        project: { name: "Untitled", id: newProjectId(state), blank: true },
                        page: "panels",
                        place: "graph",
                        inspected: null,
                        dialog: null,
                    }));
                });
            },
        },
        {
            id: "project.rename",
            label: "Rename",
            group: "Project",
            keys: ["F2"],
            disabled: ({ workspace }) => (workspace.get().project === null ? "No project is open" : null),
            run: ({ workspace }) => {
                workspace.set({ renaming: true });
            },
        },
        {
            id: "history.undo",
            label: "Undo",
            group: "Project",
            keys: graphKeys("undo"),
            disabled: ({ session }) => (session?.canUndo === true ? null : "Nothing to undo"),
            tooltip: ({ session }) => historyTip(session, true),
            run: async ({ session, workspace }) => {
                if (session === null) {
                    return;
                }
                // Undo names the step it took back (tier2-design.md section 1).
                await historyStep(session, true, workspace);
            },
        },
        {
            id: "history.redo",
            label: "Redo",
            group: "Project",
            keys: graphKeys("redo"),
            disabled: ({ session }) => (session?.canRedo === true ? null : "Nothing to redo"),
            tooltip: ({ session }) => historyTip(session, false),
            run: async ({ session, workspace }) => {
                if (session !== null) {
                    await historyStep(session, false, workspace);
                }
            },
        },
        {
            id: "place.graph",
            label: "Graph",
            group: "Go to",
            run: ({ workspace }) => {
                workspace.set({ page: "panels", place: "graph", ...panelsInView() });
            },
        },
        {
            id: "place.data",
            label: "Data",
            group: "Go to",
            run: ({ workspace }) => {
                workspace.set({ page: "panels", place: "data", ...panelsInView() });
            },
        },
        {
            // One button and one key hide and show both side panels together (owner, 2026-09-14:
            // no locks, no autohide, no button per panel).
            id: "view.toggle-panels",
            label: "Hide or show panels",
            group: "View",
            keys: ["Mod+\\"],
            tooltip: ({ workspace }) => (workspace.get().panelsHidden ? "Show panels" : "Hide panels"),
            run: ({ workspace }) => {
                workspace.set((state) => ({ panelsHidden: !state.panelsHidden }));
            },
        },
        {
            // F6 and Shift+F6 move between the panels, as in a desktop application, so a
            // keyboard reader crosses from the layer list to the inspector in one press.
            id: "focus.next-panel",
            label: "Next panel",
            group: "Go to",
            keys: ["F6"],
            run: () => {
                cyclePanel(1);
            },
        },
        {
            id: "focus.previous-panel",
            label: "Previous panel",
            group: "Go to",
            keys: ["Shift+F6"],
            run: () => {
                cyclePanel(-1);
            },
        },
        {
            // Every node the drawing shows: a node a filter hides is not one the reader can see
            // selected. The selection's own announcement says how many.
            id: "selection.all",
            label: "Select all",
            group: "Selection",
            keys: ["Mod+A"],
            disabled: ({ session }) => nothingDrawn(session),
            run: async ({ session }) => {
                await session?.selection.apply({ scope: "visible" }, "replace", { cause: "user" });
            },
        },
        {
            // Esc closes the innermost open thing first (each menu and dialog takes its own Esc),
            // then clears the selection, leaving the graph's panel open (tier1-design.md 2.3):
            // graphty-element's keymap answers it, and this command is the menus' Clear selection.
            id: "selection.clear",
            label: "Clear selection",
            group: "Selection",
            keys: graphKeys("deselect"),
            disabled: ({ session }) => {
                if (session === null) {
                    return "Nothing is drawn";
                }
                return session.selection.size === 0 ? "Nothing is selected" : null;
            },
            run: ({ session, workspace }) => {
                if (session === null) {
                    return;
                }
                // Says what went, so an Escape pressed for something else is not silent; a rule in
                // the find box stays there, so Enter brings the selection back.
                const message = selectionClearedWords(session.selection.nodes.length, session.selection.edges.length);
                session.selection.clear({ cause: "user" });
                workspace.set({ notice: { message, endsWithSelection: true } });
            },
        },
        {
            id: "help.shortcuts",
            label: "Keyboard shortcuts",
            group: "Settings and help",
            keys: ["?"],
            run: ({ workspace }) => {
                workspace.set({ dialog: "shortcuts" });
            },
        },
        {
            id: "help.documentation",
            label: "Documentation",
            group: "Settings and help",
            run: () => {
                window.open(DOCUMENTATION_URL, "_blank", "noopener");
            },
        },
        {
            id: "help.about",
            label: "About",
            group: "Settings and help",
            run: ({ workspace }) => {
                workspace.set({ dialog: "about" });
            },
        },
    ],
});
