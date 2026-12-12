/**
 * Labels in Style panel v2's Text section, on the REAL graphty-element, driven by real input: a label from Text's "+"
 * whose words' link picks a number prints three significant digits, and its size's link binds the size to a run's
 * result. Every assertion reads what the element reports: the layer stack, the label the element draws, and the
 * bindings.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession, Layer } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { findValuePicker, render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { showKind } from "./kindTab";
import { addLinkedLabel } from "./v2Harness";

const NODES = [
    { id: "1", name: "Alpha", score: 1.234567 },
    { id: "2", name: "Beta", score: 0.0123456 },
    { id: "3", name: "Gamma", score: 98.7654 },
    { id: "4", name: "Delta", score: 4 },
];
const EDGES = [
    { source: "1", target: "2" },
    { source: "2", target: "3" },
    { source: "3", target: "4" },
    { source: "4", target: "1" },
    { source: "1", target: "3" },
];

/** The workspace with a project open, the element's session, its element and the store. */
interface Opened {
    readonly session: GraphSession;
    readonly element: HTMLElementTagNameMap["graphty-element"];
    readonly store: WorkspaceStore;
}

/**
 * Renders the workspace on the Everything row, waits for the element and loads the graph.
 * @returns the session, the element and the store.
 */
async function openWithGraph(): Promise<Opened> {
    const store = createWorkspaceStore({ project: { name: "Ring", id: 1 }, inspected: { kind: "everything-row" } });
    render(<Workspace store={store} />);
    let found: HTMLElementTagNameMap["graphty-element"] | null = null;
    await waitFor(() => {
        found = document.querySelector("graphty-element");
        assert.isDefined(found?.session);
    });
    if (found === null) {
        throw new Error("the element never came up");
    }
    const element: HTMLElementTagNameMap["graphty-element"] = found;
    await element.session.data.addNodes(NODES);
    await element.session.data.addEdges(EDGES);
    return { session: element.session, element, store };
}

/**
 * The reader's layer that writes a node channel.
 * @param session - the element's session.
 * @param channel - the channel.
 * @returns the layer, if any.
 */
function writer(
    session: GraphSession,
    channel: "node.label" | "node.labelStyle" | "node.labelSize",
): Layer | undefined {
    return session.styles.list().find((l) => l.set?.[channel] !== undefined || l.encode?.[channel] !== undefined);
}

/**
 * Adds a node label from Text's "+" and picks what its words read from its link's list, as a reader does.
 * @param field - the field's name in the list.
 * @returns the Style tab.
 */
async function labelBy(field: string): Promise<HTMLElement> {
    const tab = await screen.findByTestId("style-tab");
    await showKind("node");
    const list = await addLinkedLabel(tab, "node", "Node label");
    await userEvent.click(page.elementLocator(list).getByRole("option", { name: new RegExp(`^${field}(,|$)`) }));
    return tab;
}

describe("labels on the real element", () => {
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("the size's link binds label size to degree", async () => {
        const { session } = await openWithGraph();
        const { runId } = await session.runs.start("degree");
        await session.styles.settled();
        const tab = await labelBy("name");
        await waitFor(() => {
            assert.isDefined(writer(session, "node.label"));
        });
        // The label's Size line is drawn on the panel; its link shows on the hovered line (design layout rule 12).
        await userEvent.hover(page.elementLocator(tab).getByLabelText("Node label size", { exact: true }).first());
        await userEvent.click(
            page.elementLocator(tab).getByRole("button", { name: "Node label size by attribute", exact: true }),
        );
        const list = await findValuePicker();
        await userEvent.click(page.elementLocator(list).getByRole("option", { name: /^Degree(,|$)/ }));
        const path = session.results.path(runId);
        await waitFor(() => {
            const size = writer(session, "node.labelSize")?.encode?.["node.labelSize"];
            assert.equal(size !== undefined && "by" in size ? size.by : undefined, path);
        });
        // The line redraws after the frame that shows the binding (`afterFrame`): its value is the binding's button.
        assert.isNotNull(await within(tab).findByRole("button", { name: /^Node label size: / }));
    });

    it("a label bound to a number prints three significant digits", async () => {
        const { session, element } = await openWithGraph();
        await labelBy("score");
        await waitFor(() => {
            const binding = writer(session, "node.label")?.encode?.["node.label"];
            assert.deepEqual(binding !== undefined && "format" in binding ? binding.format : undefined, {
                maximumSignificantDigits: 3,
            });
            assert.equal(element.labelOf("1")?.text, "1.23");
            assert.equal(element.labelOf("2")?.text, "0.0123");
            assert.equal(element.labelOf("3")?.text, "98.8");
        });
    });
});
