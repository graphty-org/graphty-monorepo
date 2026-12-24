/**
 * Wireframe as a Shape option on the REAL graphty-element, driven by real input (decisions-v2,
 * section 7): Shape's settings page's "+" on Wireframe writes `node.wireframe` true with `node.meshDetail` "low"
 * as one step, and one Undo takes both back; Off writes it off and drops the detail; the minus
 * takes both away. Every assertion reads what the element's layer holds and its history.
 */

import { afterEach, assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { screen, waitFor } from "../../../test/test-utils";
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

describe("Wireframe in Shape", () => {
    beforeAll(async () => {
        await page.viewport(1024, 768);
    });

    it("Shape's settings page '+' on Wireframe writes wireframe and low detail in one step; one Undo removes both", async () => {
        const mounted = await mountElement();
        const { session } = mounted;
        const layer = await addNodeLayer(session);
        renderPanel(mounted, [layer]);
        const set = (): Record<string, unknown> => ({ ...session.styles.get(layer)?.set });
        const steps = session.history.position;

        await userEvent.click(
            page
                .elementLocator(section("node", "shape"))
                .getByRole("button", { name: "Node shape settings", exact: true }),
        );
        const settings = await screen.findByRole("dialog", { name: "Node shape" });
        await userEvent.click(
            page.elementLocator(settings).getByRole("button", { name: "Add node wireframe", exact: true }),
        );
        await waitFor(() => {
            assert.strictEqual(set()["node.wireframe"], true);
            assert.strictEqual(set()["node.meshDetail"], "low");
            // The layer holds the write a render before the panel draws its row.
            assert.isNotNull(section("node", "shape").querySelector('.ws-row[data-line="node.wireframe"]'));
        });
        assert.strictEqual(session.history.position, steps + 1, "one step");

        await session.undo();
        await waitFor(() => {
            assert.notProperty(set(), "node.wireframe");
            assert.notProperty(set(), "node.meshDetail");
        });
    });

    it("on two layers edited together, '+' on Wireframe writes wireframe and low detail on each", async () => {
        const session = await mountWorkspace();
        const alpha = await addNodeLayer(session, undefined, "Alpha");
        const beta = await addNodeLayer(session, undefined, "Beta");
        await session.styles.settled();
        const set = (id: typeof alpha): Record<string, unknown> => ({ ...session.styles.get(id)?.set });

        await userEvent.click(await treeRow("Beta"));
        await userEvent.click(await treeRow("Alpha"), { modifiers: ["Control"] });
        await screen.findByRole("heading", { name: "2 layers" });
        await userEvent.click(
            page
                .elementLocator(section("node", "shape"))
                .getByRole("button", { name: "Node shape settings", exact: true }),
        );
        const settings = await screen.findByRole("dialog", { name: "Node shape" });
        await userEvent.click(
            page.elementLocator(settings).getByRole("button", { name: "Add node wireframe", exact: true }),
        );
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
            const found = section("node", "shape").querySelector<HTMLElement>('.ws-row[data-line="node.wireframe"]');
            assert.isNotNull(found);
            return found;
        });

        await userEvent.click(page.elementLocator(row).getByLabelText(/^Node wireframe/));
        await userEvent.click(page.getByRole("option", { name: "Off", exact: true }));
        await waitFor(() => {
            assert.strictEqual(set()["node.wireframe"], false);
            assert.notProperty(set(), "node.meshDetail");
        });

        await userEvent.click(page.elementLocator(row).getByRole("button", { name: "Remove wireframe", exact: true }));
        await waitFor(() => {
            assert.notProperty(set(), "node.wireframe");
        });
    });
});
