/**
 * The Style package's commands before there is a graph to style, without the element: in Quick
 * actions each is listed, cannot be run and says why while the graph is still loading.
 * The element is not registered in this file, so an open project's graph never finishes loading.
 */
import { assert, describe, it } from "vitest";
import { userEvent } from "vitest/browser";

import { render, screen, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/**
 * Opens Quick actions with Control+K and finds a command's row by its label.
 * @param label - the command's label.
 * @returns the row.
 */
async function quickAction(label: string): Promise<HTMLElement> {
    await userEvent.keyboard("{Control>}k{/Control}");
    const list = await screen.findByRole("listbox");
    const pattern = new RegExp(`^${label.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
    return within(list).getByRole("option", { name: pattern });
}

describe("the Style commands before the graph is up", () => {
    it("keeps each closed while the graph is still loading, and says why", async () => {
        const store = createWorkspaceStore({ project: { name: "People", id: 1 } });
        render(<Workspace store={store} />);

        const reasons: Record<string, string> = {
            "Save styles": "Open a graph first",
            "Load styles...": "Open a graph first",
            "Add label line": "Open a graph first",
            "Add custom model...": "The graph is still loading",
            "Add Shader...": "The graph is still loading",
        };
        for (const [label, reason] of Object.entries(reasons)) {
            const row = await quickAction(label);
            assert.equal(row.getAttribute("aria-disabled"), "true", label);
            assert.isNotNull(within(row).getByText(reason), label);
            await userEvent.keyboard("{Escape}");
        }
    });
});
