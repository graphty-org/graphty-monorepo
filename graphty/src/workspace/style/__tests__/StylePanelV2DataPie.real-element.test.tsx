/**
 * Style panel v2's Pie, Chart and Record from data on the REAL graphty-element, by real clicks: the row starts fixed
 * and its link icon makes it calculated (owner, 2026-11-28), its entries picker only adds, a multi-pick written once
 * on Done is one undo step, Escape writes nothing, the entry line reads the sample node's parts, Unlink brings the
 * fixed slices back, a layer holding only a data spec still has its row, and the record and chart rows pick their
 * entries the same way.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { screen, waitFor, within } from "../../../test/test-utils";
import { clickOption, openGroup, openProject, openStyle, sectionOf, written } from "./v2Harness";

/**
 * The project with an animals list on each node.
 * @returns the session and the layer.
 */
async function withAnimals(): Promise<{ session: GraphSession; layer: string }> {
    const { session, id } = await openProject();
    await session.data.updateNodes([
        { id: "a", values: { animals: ["dog", "dog", "cat", "horse"], degreeish: 3 } },
        { id: "b", values: { animals: ["cat"], degreeish: 1 } },
        { id: "c", values: { degreeish: 2 } },
    ]);
    await session.styles.settled();
    return { session, layer: id };
}

/**
 * Adds a thing from a section's "+".
 * @param section - the section.
 * @param kind - "fill" or "text".
 * @param thing - the menu item.
 */
async function plus(section: HTMLElement, kind: "fill" | "text", thing: string): Promise<void> {
    await userEvent.click(
        page.elementLocator(section).getByRole("button", { name: new RegExp(`^Add to node ${kind}`), exact: true }),
    );
    await userEvent.click(page.getByRole("menuitem", { name: thing, exact: true }));
    // "+" opens the entries picker at once (design 5.1); Escape keeps the fixed values, for the steps that follow.
    await screen.findByRole("listbox", { name: `Node ${thing.toLowerCase()} data` });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => {
        assert.isNull(screen.queryByRole("listbox", { name: `Node ${thing.toLowerCase()} data` }));
    });
}

/**
 * Makes a row read fields by name: its link opens the one add list, each field is checked (drawn at once), then Done.
 * @param name - the list's name ("Node pie data").
 * @param fields - the fields to check.
 */
async function pick(name: string, fields: readonly string[]): Promise<void> {
    await userEvent.click(page.getByRole("button", { name: name.replace(/ data$/, " by data"), exact: true }));
    const list = await screen.findByRole("listbox", { name });
    for (const field of fields) {
        await userEvent.click(
            page.elementLocator(list).getByRole("option", { name: new RegExp(`^${field}\\b`), exact: true }),
        );
    }
    await userEvent.click(page.getByRole("button", { name: "Done", exact: true }));
}

/**
 * Starts a new Graph value from a row's link: its add list's "Graph value..." opens Calculate as a draft.
 * @param title - the row's title ("Node pie").
 */
async function graphValue(title: string): Promise<void> {
    await userEvent.click(page.getByRole("button", { name: `${title} by data`, exact: true }));
    const list = await screen.findByRole("listbox", { name: `${title} data` });
    await userEvent.click(page.elementLocator(list).getByRole("option", { name: /^Graph value/ }));
}

/**
 * The pop-over a settings button has open.
 * @param name - the start of the button's name.
 * @returns the pop-over.
 */
async function openFrom(name: string): Promise<HTMLElement> {
    return waitFor(() => {
        const button = document.querySelector<HTMLElement>(`button[aria-label^="${name}"]`);
        assert.isNotNull(button, name);
        assert.strictEqual(button.getAttribute("aria-expanded"), "true", `${name} is open`);
        const pop = document.getElementById(button.getAttribute("aria-controls") ?? "");
        assert.isNotNull(pop);
        return pop;
    });
}

/**
 * A pop-over opened beside another, by its title.
 * @param title - its title.
 * @returns its content.
 */
async function beside(title: string): Promise<HTMLElement> {
    return waitFor(() => {
        const found = document.querySelector<HTMLElement>(`[data-beside-pop="${title}"]`);
        assert.isNotNull(found, `${title} is open`);
        return found;
    });
}

describe("Style panel v2's data entries", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("starts a pie from a list field on Done, in one undo step, its entry line showing its setting", async () => {
        const { session, layer } = await withAnimals();
        const tab = await openStyle("Key people");
        await plus(sectionOf(tab, "node-fill"), "fill", "Pie");
        // Fixed slices are the row's value, never an option of a picker: calculated is the link (owner, 2026-11-28).
        assert.isNull(screen.queryByRole("combobox", { name: "Node pie data" }), "no picker while fixed");
        await waitFor(() => {
            assert.isDefined(written(session, layer, "node.pieColors"));
        });
        const before = session.history.position;
        await pick("Node pie data", ["animals"]);
        await waitFor(() => {
            assert.deepEqual(written(session, layer, "node.pieData"), { entries: [{ field: "data.animals" }] });
        });
        assert.isUndefined(written(session, layer, "node.pieColors"), "the fixed slices are unset in the same write");
        assert.strictEqual(session.history.position, before + 1, "one undo step");
        const merged = session.styles.explain({ node: "a" }).merged as Record<string, unknown>;
        assert.strictEqual(merged["node.pieSizes"], "0.25 0.5 0.25", "cat 1, dog 2, horse 1");
        // The entry line holds its source, the field it reads, never one node's values (the sidebar holds controls).
        await waitFor(() => {
            assert.strictEqual(screen.queryByRole<HTMLInputElement>("combobox", { name: "Field" })?.value, "animals");
        });
        assert.isNull(screen.queryByRole("button", { name: /cat 1, dog 2, horse 1/ }));
        // The link's add list only adds (one path to any control): the field listed is not offered again, so which
        // field an entry reads is its own Field picker's alone.
        await userEvent.click(page.getByRole("button", { name: "Node pie by data", exact: true }));
        const list = await screen.findByRole("listbox", { name: "Node pie data" });
        assert.isNull(within(list).queryByRole("option", { name: /^animals\b/ }), "animals is not offered again");
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("listbox", { name: "Node pie data" }));
        });

        await session.undo();
        await waitFor(() => {
            assert.isUndefined(written(session, layer, "node.pieData"));
        });
        assert.isDefined(written(session, layer, "node.pieColors"), "undo brings the fixed slices back");
    });

    it("writes nothing when the picker is left with Escape", async () => {
        const { session, layer } = await withAnimals();
        const tab = await openStyle("Key people");
        // "+" opens the entries picker at once.
        await userEvent.click(
            page.elementLocator(sectionOf(tab, "node-fill")).getByRole("button", { name: /^Add to node fill/ }),
        );
        await screen.findByRole("menuitem", { name: "Pie" });
        await userEvent.click(page.getByRole("menuitem", { name: "Pie", exact: true }));
        const list = await screen.findByRole("listbox", { name: "Node pie data" });
        await waitFor(() => {
            assert.isDefined(written(session, layer, "node.pieColors"));
        });
        const before = session.history.position;
        await userEvent.click(page.elementLocator(list).getByRole("option", { name: /^animals\b/, exact: true }));
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("listbox", { name: "Node pie data" }));
        });
        assert.strictEqual(session.history.position, before);
        assert.isUndefined(written(session, layer, "node.pieData"));
    });

    it("brings the fixed slices back with the link's Unlink, and shows a layer that holds only a data spec", async () => {
        const { session, layer } = await withAnimals();
        await session.styles.update(layer, {
            set: { "node.color": "#E8590C", "node.pieData": { entries: [{ field: "data.animals" }] } },
        });
        await session.styles.settled();
        await openStyle("Key people");
        await screen.findByRole("button", { name: /^Edit node pie/ });
        // No "Fixed ..." row: the link's Unlink makes it fixed (layout rule 9).
        await userEvent.click(page.getByRole("button", { name: "Node pie by data", exact: true }));
        const list = await screen.findByRole("listbox", { name: "Node pie data" });
        await userEvent.click(page.elementLocator(list).getByRole("option", { name: /^Unlink/ }));
        await waitFor(() => {
            assert.isUndefined(written(session, layer, "node.pieData"));
        });
        assert.isDefined(written(session, layer, "node.pieColors"));
    });

    it("picks a record's rows and a chart's values the same way", async () => {
        const { session, layer } = await withAnimals();
        const tab = await openStyle("Key people");
        await plus(sectionOf(tab, "node-text"), "text", "Record");
        await pick("Node record data", ["degreeish"]);
        await waitFor(() => {
            assert.deepEqual(written(session, layer, "node.recordData"), { entries: [{ field: "data.degreeish" }] });
        });
        assert.isUndefined(written(session, layer, "node.shapeTexts"));
        await waitFor(() => {
            // The entry line holds the field it reads, not one node's values.
            assert.strictEqual(screen.queryByRole<HTMLInputElement>("combobox", { name: "Field" })?.value, "degreeish");
        });

        await plus(sectionOf(tab, "node-fill"), "fill", "Chart");
        await pick("Node chart data", ["degreeish"]);
        await waitFor(() => {
            assert.deepEqual(written(session, layer, "node.chartData"), { entries: [{ field: "data.degreeish" }] });
        });
        assert.strictEqual(written(session, layer, "node.chartKind"), "bar", "the kind stays its own channel");
        // Two entries: the row's control shows what draws (its parts' swatches), never a count of entries.
        await pick("Node chart data", ["animals"]);
        await waitFor(() => {
            assert.lengthOf((written(session, layer, "node.chartData") as { entries: unknown[] }).entries, 2);
            const control = screen.getByRole("button", { name: /^Edit node chart/ });
            assert.notMatch(control.textContent ?? "", /entries/);
        });
    });

    it("counts each node's neighbors by a column from Calculate (owner's pie case 2)", async () => {
        const { session, layer } = await withAnimals();
        await session.data.addEdges([
            { source: "a", target: "b" },
            { source: "a", target: "c" },
        ]);
        await session.data.updateNodes([
            { id: "a", values: { community: "red" } },
            { id: "b", values: { community: "blue" } },
            { id: "c", values: { community: "red" } },
        ]);
        await session.styles.settled();
        const tab = await openStyle("Key people");
        await plus(sectionOf(tab, "node-fill"), "fill", "Pie");
        await graphValue("Node pie");
        // Calculate opened from the picker is a draft: nothing is written and no undo step is added until Done.
        const steps = session.history.position;
        const calculate = await beside("Calculate");
        await userEvent.click(page.elementLocator(calculate).getByText("Neighbors", { exact: true }));
        await userEvent.click(
            page.elementLocator(await beside("Calculate")).getByRole("combobox", { name: "Group by", exact: true }),
        );
        const fields = await screen.findByRole("listbox", { name: "Group by" });
        await userEvent.click(page.elementLocator(fields).getByRole("option", { name: /^community\b/, exact: true }));
        await session.styles.settled();
        assert.isUndefined(written(session, layer, "node.pieData"), "nothing is written before Done");
        assert.strictEqual(session.history.position, steps, "no undo step before Done");
        await userEvent.click(
            page.elementLocator(await beside("Calculate")).getByRole("button", { name: "Done", exact: true }),
        );
        await waitFor(() => {
            assert.deepEqual(written(session, layer, "node.pieData"), {
                entries: [
                    {
                        graph: {
                            over: "neighbors",
                            measure: "count",
                            groupBy: { by: "value", path: "data.community" },
                        },
                    },
                ],
            });
        });
        assert.strictEqual(session.history.position, steps + 1, "Done is one undo step");
        const merged = session.styles.explain({ node: "a" }).merged as Record<string, unknown>;
        assert.strictEqual(merged["node.pieSizes"], "0.5 0.5", "one blue neighbor, one red");
    });

    it("drops a Calculate opened from the picker on Escape, writing nothing", async () => {
        const { session, layer } = await withAnimals();
        const tab = await openStyle("Key people");
        await plus(sectionOf(tab, "node-fill"), "fill", "Pie");
        const steps = session.history.position;
        await graphValue("Node pie");
        await userEvent.click(page.elementLocator(await beside("Calculate")).getByText("Neighbors", { exact: true }));
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(document.querySelector('[data-beside-pop="Calculate"]'), "Calculate closed");
        });
        await session.styles.settled();
        assert.isUndefined(written(session, layer, "node.pieData"), "Escape writes nothing");
        assert.strictEqual(session.history.position, steps, "and adds no undo step");
    });

    it('opens an entry from its "...", renames a word from the Slices list, and draws a ring from its No values', async () => {
        const { session, layer } = await withAnimals();
        await session.styles.update(layer, {
            set: { "node.color": "#E8590C", "node.pieData": { entries: [{ field: "data.animals" }] } },
        });
        await session.styles.settled();
        await openStyle("Key people");
        const more = await screen.findByRole("button", { name: "animals settings" });
        await userEvent.hover(more.closest<HTMLElement>(".ws-row") ?? more);
        await userEvent.click(page.getByRole("button", { name: "animals settings", exact: true }));
        const entry = await openFrom("animals settings");
        await clickOption(entry, "Equal share");
        await waitFor(() => {
            const spec = written(session, layer, "node.pieData") as { entries: { each?: string }[] };
            assert.strictEqual(spec.entries[0].each, "equal");
        });
        await userEvent.keyboard("{Escape}");

        const settings = await waitFor(() => {
            const found = document.querySelector<HTMLElement>(
                '[data-line="node.pieData"] button[aria-label^="Node pie settings"]',
            );
            assert.isNotNull(found);
            return found;
        });
        await userEvent.click(settings);
        const pop = await openFrom("Node pie settings");
        // A word's name is its line of the Slices list, the one place a part is edited.
        await userEvent.click(page.elementLocator(pop).getByRole("button", { name: /^Edit slices/, exact: true }));
        const name = await screen.findByRole("textbox", { name: "dog name" });
        assert.strictEqual((name as HTMLInputElement).value, "dog", "unset, the name shows the category's name");
        await userEvent.clear(page.getByRole("textbox", { name: "dog name", exact: true }));
        await userEvent.type(page.getByRole("textbox", { name: "dog name", exact: true }), "Dogs{Enter}");
        await waitFor(() => {
            const spec = written(session, layer, "node.pieData") as { categories?: unknown };
            assert.deepEqual(spec.categories, { dog: { label: "Dogs" } });
        });
        const colors = await openGroup(pop, "Colors");
        // No values is a line of Colors, not a group of one line.
        await clickOption(colors, "Ring");
        await waitFor(() => {
            assert.strictEqual((written(session, layer, "node.pieData") as { empty?: string }).empty, "ring");
        });
    });
});
