/**
 * The inspector's Line section and its settings on the REAL graphty-element (issue #9295),
 * driven by real clicks and keys: an Edge opacity set in the Line row's settings is listed in the
 * Line section, and opening and closing the settings leaves the camera where it was.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { Layer } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import lesMiserables from "../../../../public/samples/les-miserables.gml?raw";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { showKind } from "../../style/__tests__/kindTab";
import { closeSettings, popoverLine } from "../../style/__tests__/v2Harness";
import { Workspace } from "../../Workspace";

describe("the Line section and the Edge line sheet", () => {
    it("lists an Edge opacity set in the Line settings, and opening and closing them leaves the camera", async () => {
        await page.viewport(1440, 900);
        render(<Workspace store={createWorkspaceStore({ project: { name: "Les Miserables", id: 1 } })} />);
        const element = await waitFor(() => {
            const found = document.querySelector("graphty-element");
            assert.isDefined(found?.session);
            return found;
        });
        const session = element?.session;
        if (element === null || session === undefined) {
            throw new Error("the element never came up");
        }
        await session.data.import({ type: "gml", name: "les-miserables.gml", config: { data: lesMiserables } });
        await session.styles.add({
            name: "Lines",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.color": "#ff0000", "edge.width": 2 },
        });
        await session.styles.settled();
        // The camera follows a running layout until it rests; the sheet is opened on a still drawing.
        assert.isTrue(await session.layout.settle(), "the layout came to rest");
        await element.waitForSettled();

        const tree = await screen.findByRole("tree", { name: "Style layers" });
        await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Lines, / }));
        const inspector = screen.getByRole("complementary", { name: "Inspector" });
        const style = await within(inspector).findByRole("tab", { name: "Style" });
        if (style.getAttribute("aria-selected") !== "true") {
            await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Style", exact: true }));
        }
        const tab = await screen.findByTestId("style-tab");
        await showKind("edge");
        const line = await waitFor(() => {
            const found = tab.querySelector<HTMLElement>('[data-section="edge-line"]');
            assert.isNotNull(found, "the Line section");
            return found;
        });
        if (line === null) {
            throw new Error("no Line section");
        }
        const before = element.getCameraState();

        // Opacity is a line of its own in the Line row's settings (owner, 2026-11-28), in a group of them.
        const row = page.elementLocator(line).getByCss('[data-thing="line"]');
        await userEvent.hover(row);
        await userEvent.click(row.getByRole("button", { name: /^Edge line settings/ }));
        const sheet = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-thing-popover]");
            assert.isNotNull(found, "the Line settings");
            return found;
        });
        const opacity = await popoverLine(sheet, '.ws-row[data-line="edge.opacity"]');
        await userEvent.click(
            page.elementLocator(opacity).getByCss('input[inputmode="decimal"], input[role="spinbutton"]').first(),
        );
        await userEvent.keyboard("{Control>}a{/Control}40{Enter}");
        await waitFor(() => {
            const lines = session.styles.list().find((layer: Layer) => layer.name === "Lines");
            assert.strictEqual(lines?.set?.["edge.opacity"], 0.4);
        });
        await closeSettings();

        // Listed like the other line values: in the color's opacity box where the field is wide
        // enough to draw it, else on its own line.
        await waitFor(() => {
            const shown = [...line.querySelectorAll<HTMLInputElement>("input")].filter(
                (input) => /opacity/i.test(input.getAttribute("aria-label") ?? "") && input.checkVisibility(),
            );
            assert.lengthOf(shown, 1, "one opacity the reader can see");
            assert.match(shown[0]?.value ?? "", /^40/);
        });
        assert.deepEqual(element.getCameraState(), before, "the camera did not move");
    });
});
