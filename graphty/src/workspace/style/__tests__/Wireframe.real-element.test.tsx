/**
 * Wireframe as an Effects option on the REAL graphty-element, driven by real input (Style panel v2
 * design, section 2): Effects' "+" > Wireframe writes `node.wireframe` true with `node.meshDetail` "low"
 * as one step, and one Undo takes both back; Off writes it off and drops the detail; the minus
 * takes both away. Every assertion reads what the element's layer holds and its history.
 */

import { afterEach, assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { screen, waitFor, within } from "../../../test/test-utils";
import {
    addNodeLayer,
    mountElement,
    mountWorkspace,
    removeElement,
    renderPanel,
    section,
    treeRow,
} from "./shaderHarness";

afterEach(removeElement);

/**
 * The Effects section's Wireframe row, if it is drawn.
 * @returns the row, or null.
 */
function wireframeRow(): HTMLElement | null {
    return section("node", "effects").querySelector<HTMLElement>('[data-thing="wireframe"]');
}

/** Adds Wireframe from Effects' "+", as a reader does. */
async function addWireframe(): Promise<void> {
    await userEvent.click(
        page.elementLocator(section("node", "effects")).getByRole("button", { name: /^Add to node effects/ }),
    );
    await userEvent.click(page.getByRole("menuitem", { name: "Wireframe", exact: true }));
}

describe("Wireframe in Effects", () => {
    beforeAll(async () => {
        await page.viewport(1024, 768);
    });

    it("Effects' '+' > Wireframe writes wireframe and low detail in one step; one Undo removes both", async () => {
        const mounted = await mountElement();
        const { session } = mounted;
        const layer = await addNodeLayer(session);
        renderPanel(mounted, [layer]);
        const set = (): Record<string, unknown> => ({ ...session.styles.get(layer)?.set });
        const steps = session.history.position;

        await addWireframe();
        await waitFor(() => {
            assert.strictEqual(set()["node.wireframe"], true);
            assert.strictEqual(set()["node.meshDetail"], "low");
            // The layer holds the write a render before the panel draws its row.
            assert.isNotNull(wireframeRow());
        });
        assert.strictEqual(session.history.position, steps + 1, "one step");

        await session.undo();
        await waitFor(() => {
            assert.notProperty(set(), "node.wireframe");
            assert.notProperty(set(), "node.meshDetail");
        });
    });

    it("on two layers edited together, Effects' '+' > Wireframe writes wireframe and low detail on each", async () => {
        const session = await mountWorkspace();
        const alpha = await addNodeLayer(session, undefined, "Alpha");
        const beta = await addNodeLayer(session, undefined, "Beta");
        await session.styles.settled();
        const set = (id: typeof alpha): Record<string, unknown> => ({ ...session.styles.get(id)?.set });

        await userEvent.click(await treeRow("Beta"));
        await userEvent.click(await treeRow("Alpha"), { modifiers: ["Control"] });
        await screen.findByRole("heading", { name: "2 layers" });
        await addWireframe();
        await waitFor(() => {
            for (const id of [alpha, beta]) {
                assert.strictEqual(set(id)["node.wireframe"], true);
                assert.strictEqual(set(id)["node.meshDetail"], "low");
            }
        });
    });

    it("Off writes the wireframe off and drops the detail; the minus takes both away", async () => {
        const mounted = await mountElement();
        const { session } = mounted;
        const layer = await addNodeLayer(session, { "node.wireframe": true, "node.meshDetail": "low" });
        renderPanel(mounted, [layer]);
        const set = (): Record<string, unknown> => ({ ...session.styles.get(layer)?.set });
        const row = await waitFor(() => {
            const found = wireframeRow();
            assert.isNotNull(found);
            return found;
        });

        // A segment is picked by its label, as a reader clicks it.
        const off = within(row).getByRole("radio", { name: "Off" });
        await userEvent.click(page.elementLocator(row).getByCss(`label[for="${CSS.escape(off.id)}"]`));
        await waitFor(() => {
            assert.strictEqual(set()["node.wireframe"], false);
            assert.notProperty(set(), "node.meshDetail");
        });

        await userEvent.click(
            page.elementLocator(row).getByRole("button", { name: "Remove node wireframe", exact: true }),
        );
        await waitFor(() => {
            assert.notProperty(set(), "node.wireframe");
        });
    });
});
