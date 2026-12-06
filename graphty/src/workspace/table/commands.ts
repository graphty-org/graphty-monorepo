import { defineRegistration } from "../commands/registry";
import { focusOnceDrawn } from "../frame/focus";

/** The Table dock package's commands: Table (Shift+T) opens the dock, with focus in its table, and closes it. */
export const registration = defineRegistration({
    owner: "table",
    commands: [
        {
            id: "table.toggle",
            label: "Table",
            group: "Data",
            keys: ["Shift+T"],
            keywords: ["rows", "spreadsheet", "nodes", "edges", "columns"],
            description: "Show or hide the table of nodes and edges",
            disabled: ({ workspace, session }) => {
                if (workspace.get().project === null) {
                    return "No project is open";
                }
                if (session === null) {
                    return "The graph is still loading";
                }
                // A loaded source, or nodes added without one (through the element's API).
                const empty =
                    session.data.sources().length === 0 && session.data.statistics({ scope: "all" }).nodeCount === 0;
                return empty ? "No data yet" : null;
            },
            run: ({ workspace }) => {
                const opening = !workspace.get().dockOpen;
                // While a selection workspace is open, the table waits hidden under it and focus stays
                // in the workspace.
                if (opening && workspace.get().selectionWorkspace === null) {
                    // A command that opens a region puts focus in it: the table's own Tab stop, at
                    // once, so keys typed right after Shift+T reach the table.
                    focusOnceDrawn(
                        () => {
                            workspace.set({ dockOpen: opening });
                        },
                        () => document.querySelector<HTMLElement>('.ws-dock [role="grid"] [tabindex="0"]'),
                    );
                } else {
                    workspace.set({ dockOpen: opening });
                }
            },
        },
    ],
});
