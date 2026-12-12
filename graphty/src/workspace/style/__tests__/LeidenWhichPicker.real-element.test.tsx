/**
 * The owner's report (2026-10-14): "by iterating through different selections on a Leiden layer
 * I've broken the entire application and now I can't choose 'Which elements' on any layer
 * anymore". On the REAL graphty-element with Les Miserables, driven by real clicks and keys: run
 * Leiden from Analyze, delete its folder, add its layers back from Analyze, then walk a group
 * layer's Which picker through each group alone, all of them and back to one; every layer's Which
 * picker still opens on its cards, and no panel falls into its error boundary.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import lesMiserables from "../../../../public/samples/les-miserables.gml?raw";
import { withFeatures } from "../../../test/features";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

// Every experiment stays off here.
withFeatures([]);

/**
 * The workspace on Les Miserables.
 * @returns the session.
 */
async function openScene(): Promise<GraphSession> {
    await page.viewport(1440, 900);
    render(<Workspace store={createWorkspaceStore({ project: { name: "Untitled", id: 1 } })} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.import({ type: "gml", name: "les-miserables.gml", config: { data: lesMiserables } });
    // The starting rows a new project in the app gets: Everything, Selected and Hovered.
    await session.config.set({ startingRows: true, hideUnpainted: true });
    await session.styles.settled();
    return session;
}

/**
 * Runs Leiden from the Analyze popover, or, once its run exists, adds its layers back from there,
 * and waits for its folder.
 * @param session - the session.
 * @param button - the popover's button: "Run" the first time, "Add Leiden layers" after.
 */
async function runLeiden(session: GraphSession, button: "Run" | "Add Leiden layers"): Promise<void> {
    const toolbar = screen.getByRole("toolbar", { name: "Canvas tools" });
    await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: "Analyze", exact: true }));
    await userEvent.type(page.getByRole("combobox", { name: "Filter analyses", exact: true }), "Leiden");
    await userEvent.click(page.getByRole("option", { name: /^Leiden/ }));
    await userEvent.click(page.getByRole("button", { name: new RegExp(`^${button}\\b`) }));
    await waitFor(() => {
        assert.equal(session.runs.list().find((r) => r.algorithm === "leiden")?.status, "succeeded");
        assert.isNotNull(within(tree()).queryByRole("treeitem", { name: /^Leiden, folder/ }), "its folder");
    });
    await session.styles.settled();
}

/** The style tree. */
const tree = (): HTMLElement => screen.getByRole("tree", { name: "Style layers" });

/**
 * A tree row by its name's start.
 * @param name - the row's leading words.
 * @returns its locator.
 */
const row = (name: RegExp): Locator => page.elementLocator(tree()).getByRole("treeitem", { name });

/**
 * Opens a layer's Which picker from its Style tab.
 * @param name - the tree row's leading words.
 * @returns the picker's card group.
 */
async function openWhich(name: RegExp): Promise<HTMLElement> {
    await userEvent.click(row(name));
    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    const style = await within(inspector).findByRole("tab", { name: "Style" });
    if (style.getAttribute("aria-selected") !== "true") {
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Style", exact: true }));
    }
    const picker = await within(await screen.findByTestId("style-tab")).findByTestId("which-picker");
    await userEvent.click(page.elementLocator(picker).getByRole("button", { name: /^Select (nodes|edges)\.\.\./ }));
    return screen.findByRole("group", { name: "Cards" });
}

/** Closes the Which picker's workspace with Done and waits until it has gone. */
async function closeWhich(): Promise<void> {
    await userEvent.click(page.getByRole("button", { name: "Done", exact: true }));
    await waitFor(() => {
        assert.isNull(screen.queryByRole("group", { name: "Cards" }), "the cards closed");
    });
}

describe("a Leiden layer's selection, cycled", () => {
    it("leaves every layer's Which picker working after a delete, a re-run and every group choice", async () => {
        const session = await openScene();
        await runLeiden(session, "Run");
        await userEvent.click(row(/^Leiden, folder/));
        await userEvent.keyboard("{Shift>}{F10}{/Shift}");
        await userEvent.click(page.getByRole("menuitem", { name: /^Delete/ }));
        await waitFor(() => {
            assert.isNull(within(tree()).queryByRole("treeitem", { name: /^Leiden, folder/ }), "the folder is gone");
        });
        await runLeiden(session, "Add Leiden layers");
        await userEvent.click(row(/^Leiden, folder/));
        await userEvent.keyboard("{ArrowRight}");
        await within(tree()).findByRole("treeitem", { name: /^Group 1, / });

        // By id: a layer's name may follow what it selects.
        const groupOneId = session.styles.list().find((l) => l.name === "Group 1")?.id ?? "";
        const cards = await openWhich(/^Group 1, /);
        const values = within(cards).getByRole("group", { name: "Leiden values" });
        const boxes = (): HTMLInputElement[] => [...values.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
        const labels = boxes().map((box) => box.getAttribute("aria-label") ?? "");
        assert.isAbove(labels.length, 2, "Leiden found several groups");
        const box = (label: string): Locator => page.elementLocator(values).getByRole("checkbox", { name: label });
        // What the layer matches is the sum of the checked groups' counts ("Group 2, 16 nodes").
        const sizes = labels.map((label) => Number(/, (\d+) nodes?$/.exec(label)?.[1]));
        const valuesOf = (checked: readonly boolean[]): void => {
            const expected = sizes.reduce((sum, size, i) => sum + (checked[i] ? size : 0), 0);
            assert.equal(session.styles.counts(groupOneId).matched, expected, JSON.stringify(checked));
        };

        // One group at a time: check the next, then uncheck the one before.
        for (let at = 1; at < labels.length; at++) {
            await userEvent.click(box(labels[at]));
            await userEvent.click(box(labels[at - 1]));
            await waitFor(() => {
                assert.deepEqual(
                    boxes().map((b) => b.checked),
                    labels.map((_, i) => i === at),
                );
                valuesOf(labels.map((_, i) => i === at));
            });
        }
        // Then every group, then the first alone again.
        for (const label of labels.slice(0, -1)) {
            await userEvent.click(box(label));
        }
        await waitFor(() => {
            assert.isTrue(
                boxes().every((b) => b.checked),
                "every group checked",
            );
        });
        for (const label of labels.slice(1)) {
            await userEvent.click(box(label));
        }
        await waitFor(() => {
            valuesOf(labels.map((_, i) => i === 0));
        });
        await closeWhich();
        await waitFor(() => {
            assert.equal(session.styles.counts(groupOneId).matched, sizes[0], "Done keeps the first group alone");
        });

        // Every layer's Which picker still opens on its cards.
        const names = [...tree().querySelectorAll<HTMLElement>("[role=treeitem]")]
            .map((item) => item.getAttribute("aria-label") ?? "")
            .filter((name) => !/, folder,/.test(name))
            .map((name) => name.split(", ")[0]);
        assert.include(names, "Group 1");
        assert.isAbove(names.length, 3, names.join(", "));
        for (const name of names) {
            const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
            const opened = await openWhich(new RegExp(`^${escaped}, `));
            assert.isNotNull(opened, name);
            await closeWhich();
        }
        assert.isNull(screen.queryByRole("button", { name: "Reload panel" }), "no panel broke");
    });
});
