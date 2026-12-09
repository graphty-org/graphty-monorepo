/**
 * What every workspace component reads: the chrome store, the command registry, and the element
 * with its session once it has come up.
 */

import type { Graphty as GraphtyElement } from "@graphty/graphty-element";
import { GraphtyLogger } from "@graphty/graphty-element/logging";
import { type GraphSession, isGraphtyError, isGraphtyErrorCode } from "@graphty/graphty-element/session";
import { createContext, useContext } from "react";

import { detail, setCommandAllowlist } from "../../lib/analytics";
import type { Command, CommandContext, WorkspaceCommands } from "../commands/registry";
import { errorWords } from "../project/words";
import { useStoreValue, type WorkspaceState, type WorkspaceStore } from "./store";

/** The workspace context's value. */
export interface WorkspaceValue extends CommandContext {
    readonly store: WorkspaceStore;
    readonly registry: WorkspaceCommands;
    /**
     * Runs a command by id, unless it is a stub or disabled.
     * @param id - the command id.
     */
    run: (id: string) => void;
}

export const WorkspaceContext = createContext<WorkspaceValue | null>(null);

/**
 * The workspace context.
 * @returns the store, registry, session and element.
 */
export function useWorkspace(): WorkspaceValue {
    const value = useContext(WorkspaceContext);
    if (value === null) {
        throw new Error("useWorkspace must be used inside <Workspace>");
    }
    return value;
}

/**
 * Reads one value of the chrome state.
 * @param select - picks the value.
 * @returns the value, re-read on every change.
 */
export function useWorkspaceState<T>(select: (state: WorkspaceState) => T): T {
    return useStoreValue(useWorkspace().store, select);
}

/** A door's view of one command. */
export interface CommandDoor {
    readonly command: Command;
    /** Why it cannot run now, or null. */
    readonly disabledReason: string | null;
    /** The tooltip's name: the command's `tooltip`, else its label. */
    readonly tip: string;
    /** Runs it. */
    readonly run: () => void;
}

/**
 * What a door shows of a command now, as one comparable value.
 * @param workspace - the workspace.
 * @param id - the command id.
 * @returns whether it is shown, why it is disabled and its tip.
 */
function doorKey(workspace: WorkspaceValue, id: string): string {
    const command = workspace.registry.built(id);
    if (command === undefined || command.shown?.(workspace) === false) {
        return "";
    }
    return JSON.stringify([command.disabled?.(workspace) ?? null, command.tooltip?.(workspace) ?? command.label]);
}

/**
 * One built command for a door, or null when it is a stub, not registered or not shown now (so the
 * door is not drawn).
 * @param id - the command id.
 * @returns the door's view, re-read on each render.
 */
export function useCommand(id: string): CommandDoor | null {
    const workspace = useWorkspace();
    // Re-render on a chrome change that changes what the door shows (`shown`, `disabled` and the
    // tip read the chrome), not on every chrome write: each write redrew every door (#11868).
    useStoreValue(workspace.store, () => doorKey(workspace, id));
    const command = workspace.registry.built(id);
    if (command === undefined || command.shown?.(workspace) === false) {
        return null;
    }
    return {
        command,
        disabledReason: command.disabled?.(workspace) ?? null,
        tip: command.tooltip?.(workspace) ?? command.label,
        run: () => {
            workspace.run(id);
        },
    };
}

/**
 * The context value for a store, registry, session and element.
 * @param store - the chrome store.
 * @param registry - the commands.
 * @param session - the element's session, or null.
 * @param element - the element, or null.
 * @returns the value.
 */
export function makeWorkspaceValue(
    store: WorkspaceStore,
    registry: WorkspaceCommands,
    session: GraphSession | null,
    element: GraphtyElement | null,
): WorkspaceValue {
    // The registered command ids are the only `control` and `command` values usage data may carry.
    setCommandAllowlist(registry.all.map((command) => command.id));
    const value: WorkspaceValue = {
        store,
        registry,
        session,
        element,
        workspace: store,
        run: (id) => {
            const command = registry.built(id);
            if (
                command === undefined ||
                command.shown?.(value) === false ||
                (command.disabled?.(value) ?? null) !== null
            ) {
                return;
            }
            GraphtyLogger.getLogger(["graphty", "workspace"]).info("command", { id });
            detail("command_run", { command: id });
            const outcome = command.run(value);
            if (outcome instanceof Promise) {
                outcome.catch((error: unknown) => {
                    const code = isGraphtyError(error) && isGraphtyErrorCode(error.code) ? error.code : undefined;
                    detail("command_failed", { command: id, code });
                    store.set({ notice: { message: errorWords(`${command.label} failed`, error) } });
                });
            }
        },
    };
    return value;
}
