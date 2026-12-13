/**
 * The inspector on the REAL graphty-element past the plain cases: a neighborhood whose center node
 * is removed keeps its header, with no color swatch for a node the element no longer draws; and a
 * node's Results list only the runs that finished, never one that failed.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { act, render, screen, waitFor, type Within, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/** A ring of four labeled nodes. */
const NODES = ["a", "b", "c", "d"].map((id) => ({ id, label: `Node ${id}` }));
const EDGES = NODES.map((node, i) => ({ source: node.id, target: NODES[(i + 1) % NODES.length].id }));

/** The inspector panel. */
const inspector = (): Within => within(screen.getByRole("complementary", { name: "Inspector" }));

/**
 * The workspace holding the ring, named by its labels.
 * @returns the session.
 */
async function openRing(): Promise<GraphSession> {
    render(<Workspace store={createWorkspaceStore({ project: { name: "Ring", id: 1 } })} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    await session.config.set({ data: { knownFields: { nodeLabelPath: "label" } } });
    await session.data.addNodes(NODES);
    await session.data.addEdges(EDGES);
    return session;
}

describe("the inspector when its node leaves the graph", () => {
    it("keeps a neighborhood's header after its center is removed", async () => {
        const session = await openRing();
        await act(async () => {
            await session.selection.apply({ nodes: ["a"] });
        });
        await userEvent.click(await inspector().findByRole("button", { name: "Node actions" }));
        await userEvent.click(page.getByRole("menuitem", { name: /^Neighborhood/ }));
        await inspector().findByRole("group", { name: "Node a and 2 connections" });

        await act(async () => {
            await session.data.removeNodes(["a"]);
        });
        // The center left with its label, so the header names it by its id, under the same kind, and
        // shows no color chip for a node nothing draws any more.
        const title = await inspector().findByRole("heading", { name: "a" });
        const header = title.parentElement;
        assert.isNotNull(header);
        assert.isNull(header.querySelector(".mantine-ColorSwatch-root"));
        assert.isNotNull(inspector().getByText("Neighborhood", { exact: true }));
    });

    it("lists a node's results from the runs that finished, leaving out one that failed", async () => {
        const session = await openRing();
        // Katz with an attenuation too large for the graph never settles.
        const failed = session.runs.start("katz", { alpha: 0.5 });
        const degree = session.runs.start("degree");
        await act(async () => {
            await Promise.resolve(failed).catch(() => undefined);
            await degree;
            await session.styles.settled();
        });
        assert.equal(session.runs.get(failed.id)?.status, "failed");
        await act(async () => {
            await session.selection.apply({ nodes: ["b"] });
        });
        const results = await inspector().findByText("Results");
        const section = results.closest<HTMLElement>("[role=group]");
        assert.isNotNull(section);
        assert.include(section.textContent, "Degree2, #1 of 4");
        assert.notInclude(section.textContent, "Katz");
    });
});
