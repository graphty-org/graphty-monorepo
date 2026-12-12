/**
 * Styles from files on the REAL graphty-element, driven by real input: the Settings switch, the
 * Data page's checkbox, Export's Include styles, the Shape picker's flat shapes and the Width
 * property are offered, and a property a layer already sets keeps its row.
 */
// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { act, render, screen, waitFor, within } from "../../test/test-utils";
import { openGroup } from "../data-page/__tests__/pageGroups";
import { openDataPage } from "../data-page/request";
import { createWorkspaceStore } from "../state/store";
import { popoverLine } from "../style/__tests__/v2Harness";
import { Workspace } from "../Workspace";

const GEXF = `<?xml version="1.0" encoding="UTF-8"?>
<gexf xmlns="http://gexf.net/1.3" xmlns:viz="http://gexf.net/1.3/viz" version="1.3">
<graph defaultedgetype="undirected"><nodes>
<node id="a"><viz:color r="255" g="0" b="0"/></node><node id="b"><viz:color r="0" g="0" b="255"/></node>
</nodes><edges><edge source="a" target="b"/></edges></graph></gexf>`;

/**
 * Opens a project holding two nodes and a "Key" layer that sets their shape and anything else asked.
 * @param set - what the layer sets beside the shape.
 * @returns the session.
 */
async function openProject(set: Record<string, unknown> = {}): Promise<GraphSession> {
    await page.viewport(1440, 900);
    const store = createWorkspaceStore({ project: { name: "Untitled", id: 1 } });
    render(<Workspace store={store} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.addNodes([{ id: "a" }, { id: "b" }]);
    await session.data.addEdges([{ source: "a", target: "b" }]);
    await session.styles.add({
        name: "Key",
        target: "node",
        selector: { match: "everything" },
        set: { "node.shape": "box", ...set },
    });
    await session.styles.settled();
    return session;
}

/**
 * Opens the Key layer's Style tab.
 * @returns the Style tab.
 */
async function openStyle(): Promise<HTMLElement> {
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Key, / }));
    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    const style = await within(inspector).findByRole("tab", { name: "Style" });
    if (style.getAttribute("aria-selected") !== "true") {
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Style", exact: true }));
    }
    return screen.findByTestId("style-tab");
}

/**
 * The names the Shape field's list offers.
 * @param tab - the Style tab.
 * @returns the option names.
 */
async function shapeChoices(tab: HTMLElement): Promise<string[]> {
    await userEvent.click(page.elementLocator(tab).getByRole("button", { name: /^Node shape(,|$)/ }));
    const list = await screen.findByRole("listbox");
    const names = within(list)
        .getAllByRole("option")
        .map((option) => (option.textContent ?? "").replace(/\d+ nodes?$/, ""));
    await userEvent.keyboard("{Escape}");
    return names;
}

/**
 * What the shape section's "+" offers.
 * @param tab - the Style tab.
 * @returns the menu's item names.
 */
async function shapeAdds(tab: HTMLElement): Promise<string[]> {
    await userEvent.click(page.elementLocator(tab).getByRole("button", { name: "Add to node shape", exact: true }));
    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    await userEvent.keyboard("{Escape}");
    return items;
}

/**
 * Whether Settings offers the import-styles switch.
 * @returns true when it does.
 */
async function settingsSwitch(): Promise<boolean> {
    await userEvent.keyboard("{Control>},{/Control}");
    await screen.findByRole("dialog", { name: "Settings" });
    // The dialog's General page opens first; its Number format is always there.
    await screen.findByText("Number format");
    const found = screen.queryByRole("switch", { name: /^Import styles from files/ }) !== null;
    await userEvent.keyboard("{Escape}");
    return found;
}

/**
 * Whether the Data page, opened from the empty app as New from data... does, offers the
 * import-styles checkbox in Load options for a styled GEXF.
 * @returns true when it does.
 */
async function dataPageCheckbox(): Promise<boolean> {
    const store = createWorkspaceStore();
    render(<Workspace store={store} />);
    act(() => {
        openDataPage(store, { intent: "new" });
    });
    await screen.findByRole("heading", { name: "Open as a new graph" });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([GEXF], "two.gexf", { type: "application/xml" }));
    const region = screen.getByRole("region", { name: "Data page" });
    for (const type of ["dragover", "drop"]) {
        region.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }
    await screen.findByTestId("model-strip", {});
    // The checkbox is a load option, under the table pane's "...".
    const options = await openGroup("Load options");
    return within(options).queryByRole("checkbox", { name: "Import styles from the file" }) !== null;
}

/**
 * Whether Export offers Include styles for GraphML.
 * @returns true when it does.
 */
async function includeStyles(): Promise<boolean> {
    await userEvent.keyboard("{Control>}e{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Export" });
    // With no table showing Export opens on Image.
    await userEvent.click(
        page
            .elementLocator(dialog)
            .getByRole("grid", { name: "What to export", exact: true })
            .getByText("Data", { exact: true }),
    );
    await userEvent.click(page.elementLocator(dialog).getByRole("combobox", { name: "Format", exact: true }));
    await userEvent.click(page.getByRole("option", { name: "GraphML", exact: true }));
    await waitFor(() => {
        assert.notInclude(within(dialog).getByLabelText("Preview of the exported data").textContent, "Writing");
    });
    return within(dialog).queryByRole("checkbox", { name: "Include styles" }) !== null;
}

describe("the doors to styles from files", () => {
    it("offers the Settings switch", async () => {
        await openProject();
        assert.isTrue(await settingsSwitch());
    });

    it("offers the Settings switch on the start screen, before any project", async () => {
        render(<Workspace store={createWorkspaceStore()} />);
        await userEvent.click(page.getByRole("button", { name: /settings/i }));
        await screen.findByText("Number format");
        assert.isNotNull(screen.queryByRole("switch", { name: /^Import styles from files/ }));
    });

    it("offers Export's Include styles", async () => {
        await openProject();
        assert.isTrue(await includeStyles());
    });

    it("offers the Data page's checkbox", async () => {
        assert.isTrue(await dataPageCheckbox());
    });
});

describe("the Style tab", () => {
    it("offers the flat shapes and Width", async () => {
        await openProject();
        const tab = await openStyle();
        assert.include(await shapeChoices(tab), "Rectangle");
        // Width is a line of Size's settings, beside Height (W | H).
        assert.include(await shapeAdds(tab), "Size");
        await userEvent.click(page.elementLocator(tab).getByRole("button", { name: "Add to node shape", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Size", exact: true }));
        await waitFor(() => {
            const found = tab.querySelector<HTMLElement>('[data-section="node-shape"] [data-thing="size"]');
            assert.isNotNull(found, "the Size row");
        });
        if (document.querySelector("[data-thing-popover]") === null) {
            const located = page.getByCss('[data-testid="style-tab"] [data-section="node-shape"] [data-thing="size"]');
            await userEvent.hover(located);
            await userEvent.click(located.getByRole("button", { name: /^Node size settings/ }));
        }
        const pop = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-thing-popover]");
            assert.isNotNull(found, "the Size pop-over");
            return found;
        });
        assert.isNotNull(await popoverLine(pop, '.ws-row[data-line="node.width"]'));
    });

    it("shows a Width and a flat shape a layer already sets", async () => {
        await openProject({ "node.shape": "rectangle", "node.width": 3 });
        const tab = await openStyle();
        await waitFor(() => {
            assert.isNotNull(tab.querySelector('.ws-row[data-line="node.width"]'));
        });
        assert.isTrue((await shapeChoices(tab)).some((name) => name.startsWith("Rectangle")));
    });
});
