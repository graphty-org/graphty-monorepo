import type { GraphSession } from "@graphty/graphty-element/session";
import { assert } from "vitest";

import { createWorkspaceStore, type WorkspaceState } from "../workspace/state/store";
import { Workspace } from "../workspace/Workspace";
import { render, waitFor } from "./test-utils";

/** Three people on a line, joined a-b and b-c, spread out so each node and edge is easy to click. */
const NODES = ["a", "b", "c"].map((id, i) => ({
    id,
    name: id.toUpperCase(),
    position: { x: (i - 1) * 8, y: 0, z: 0 },
}));
const EDGES = [
    { source: "a", target: "b" },
    { source: "b", target: "c" },
];

export type Element = HTMLElementTagNameMap["graphty-element"];

/**
 * Renders the workspace with a project open and loads the a-b-c line where the data puts it, on
 * the real element (the test file registers it).
 * @param state - more of the workspace's starting state.
 * @returns the session and the element.
 */
export async function openLineGraph(
    state: Partial<WorkspaceState> = {},
): Promise<{ session: GraphSession; element: Element }> {
    render(<Workspace store={createWorkspaceStore({ project: { name: "People", id: 1 }, ...state })} />);
    let element: Element | null = null;
    await waitFor(() => {
        element = document.querySelector("graphty-element");
        assert.isDefined(element?.session);
    });
    if (element === null) {
        throw new Error("the element never came up");
    }
    const { session } = element as Element;
    await session.layout.set("fixed");
    await session.data.addNodes(NODES);
    await session.data.addEdges(EDGES);
    return { session, element };
}

/**
 * Where a node is on screen.
 * @param element - the element.
 * @param id - the node.
 * @returns its position on the canvas.
 */
export function nodeAt(element: Element, id: string): { x: number; y: number } {
    const p = element.nodeScreenPosition(id);
    if (p?.visible !== true) {
        throw new Error(`node ${id} is not on screen`);
    }
    return { x: p.x, y: p.y };
}
