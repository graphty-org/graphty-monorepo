/**
 * Style panel v2's Chart from data on the REAL graphty-element, by real clicks: a pattern picked with "All matching",
 * the Kind as grouped icon buttons in the chart's pop-over in data mode (one write of the kind alone), Series Name part,
 * the Scale group, and a monthly Graph value built in the Calculate pop-over.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { screen, waitFor, within } from "../../../test/test-utils";
import { clickOption, linkTo, openGroup, openProject, openStyle, sectionOf, settingsName, written } from "./v2Harness";

/**
 * The project with expression columns on each node.
 * @returns the session and the layer.
 */
async function withExpression(): Promise<{ session: GraphSession; layer: string }> {
    const { session, id } = await openProject();
    await session.data.updateNodes([
        { id: "a", values: { exprC1: 5.2, exprC2: 4.9, exprT1: 8.1, label: "Gene A" } },
        { id: "b", values: { exprC1: 3, exprT1: 2, label: "Gene B" } },
        { id: "c", values: { exprC1: 1, exprC2: 2, exprT1: 6, label: "Gene C" } },
    ]);
    await session.styles.settled();
    return { session, layer: id };
}

/**
 * Adds a chart from the Fill "+", which opens its entries picker.
 * @param tab - the Style tab.
 */
async function addChart(tab: HTMLElement): Promise<void> {
    await userEvent.click(
        page
            .elementLocator(sectionOf(tab, "node-fill"))
            .getByRole("button", { name: /^Add to node fill/, exact: true }),
    );
    await userEvent.click(page.getByRole("menuitem", { name: "Chart", exact: true }));
}

/**
 * In the chart's data picker "+" opened, types a search, and picks "All starting with" it, then Done.
 * @param query - the words typed.
 */
async function pickMatching(query: string): Promise<void> {
    const list = await screen.findByRole("listbox", { name: "Node chart data" });
    await userEvent.keyboard(query);
    await userEvent.click(page.elementLocator(list).getByRole("option", { name: /^All starting with/, exact: true }));
    await userEvent.click(page.getByRole("button", { name: "Done", exact: true }));
}

/**
 * Opens the chart row's "..." pop-over.
 * @param tab - the Style tab.
 * @returns the pop-over.
 */
async function openChartSettings(tab: HTMLElement): Promise<HTMLElement> {
    const button = within(sectionOf(tab, "node-fill")).getByRole("button", { name: settingsName("Node chart") });
    if (button.getAttribute("aria-expanded") !== "true") {
        await userEvent.click(
            page
                .elementLocator(sectionOf(tab, "node-fill"))
                .getByRole("button", { name: settingsName("Node chart"), exact: true }),
        );
    }
    return waitFor(() => {
        const found = document.getElementById(button.getAttribute("aria-controls") ?? "");
        assert.isNotNull(found);
        return found;
    });
}

describe("Style panel v2's chart from data", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it('picks a pattern with All starting with, the line reads the pattern, and "-" leaves nothing behind', async () => {
        const { session, layer } = await withExpression();
        const tab = await openStyle("Key people");
        await addChart(tab);
        await pickMatching("expr");
        await waitFor(() => {
            assert.deepEqual(written(session, layer, "node.chartData"), { entries: [{ pattern: "expr" }] });
        });
        assert.isUndefined(written(session, layer, "node.chartValues"));
        assert.strictEqual(written(session, layer, "node.chartPlace"), "replace", "the chart takes the node's place");
        // The line holds its source, the pattern it reads (never one node's values).
        await waitFor(() => {
            const field = within(sectionOf(tab, "node-fill")).getByRole("combobox", { name: "Field" });
            assert.match((field as HTMLInputElement).value, /expr/);
        });
        // The row's "-" takes off the chart and the place its data wrote, leaving nothing stale on the layer.
        const row = sectionOf(tab, "node-fill").querySelector<HTMLElement>('[data-thing="chart"] .ws-row');
        assert.isNotNull(row);
        await userEvent.hover(
            page.elementLocator(sectionOf(tab, "node-fill")).getByCss('[data-thing="chart"] .ws-row').first(),
        );
        await userEvent.click(page.getByRole("button", { name: "Remove node chart", exact: true }));
        await waitFor(() => {
            assert.isUndefined(written(session, layer, "node.chartData"), "the chart is gone");
        });
        assert.isUndefined(written(session, layer, "node.chartPlace"), "and its place with it");
    });

    it("changes the kind in data mode with grouped icon buttons, writing the kind alone", async () => {
        const { session, layer } = await withExpression();
        const tab = await openStyle("Key people");
        await addChart(tab);
        await pickMatching("expr");
        await waitFor(() => {
            assert.isDefined(written(session, layer, "node.chartData"));
        });
        const pop = await openChartSettings(tab);
        const kind = await within(pop).findByRole("radiogroup", { name: /kind$/i });
        const before = session.history.position;
        const line = pop.querySelector<HTMLElement>(
            `label[for="${within(kind).getByRole("radio", { name: "Line" }).id}"]`,
        );
        assert.isNotNull(line);
        await userEvent.click(
            page
                .elementLocator(pop)
                .getByCss(`label[for="${within(kind).getByRole("radio", { name: "Line" }).id}"]`)
                .first(),
        );
        await waitFor(() => {
            assert.strictEqual(written(session, layer, "node.chartKind"), "line");
        });
        assert.isUndefined(written(session, layer, "node.chartColors"), "no fixed colors beside the data");
        assert.strictEqual(session.history.position, before + 1, "one undo step");
        assert.isNull(screen.queryByText(/E_BAD_COMMAND|could not be changed/i));
    });

    it("splits series at a name part and shares the scale over the graph from the Scale group", async () => {
        const { session, layer } = await withExpression();
        const tab = await openStyle("Key people");
        await addChart(tab);
        await pickMatching("expr");
        const pop = await openChartSettings(tab);
        await clickOption(pop, "Name part");
        await waitFor(() => {
            const spec = written(session, layer, "node.chartData") as { series?: unknown };
            assert.deepEqual(spec.series, { separator: "_" });
        });
        const scale = await openGroup(pop, "Scale");
        await clickOption(scale, "Graph");
        await waitFor(() => {
            const spec = written(session, layer, "node.chartData") as { scale?: { share?: string } };
            assert.strictEqual(spec.scale?.share, "graph");
        });
        await clickOption(scale, "Rank");
        await waitFor(() => {
            const spec = written(session, layer, "node.chartData") as { scale?: { normalize?: string } };
            assert.strictEqual(spec.scale?.normalize, "rank");
        });
    });

    it("sums an amount over edges by month from Calculate, and its Period picks a year", async () => {
        const { session, id: layer } = await openProject();
        await session.data.addEdges([
            { source: "a", target: "b", amount: 3, when: "2026-01-10T00:00:00Z" },
            { source: "a", target: "c", amount: 5, when: "2026-02-03T00:00:00Z" },
        ]);
        await session.styles.settled();
        const tab = await openStyle("Key people");
        await addChart(tab);
        // "+" opens the link's add list; it offers a Graph value, never a "Calculate..." choice.
        const list = await screen.findByRole("listbox", { name: "Node chart data" });
        assert.isNull(within(list).queryByRole("option", { name: "Calculate..." }), "no Calculate option");
        await userEvent.keyboard("{Escape}");
        await linkTo("Node chart by data", "Graph value");
        const calculate = (): HTMLElement => {
            const found = document.querySelector<HTMLElement>('[data-beside-pop="Calculate"]');
            assert.isNotNull(found, "Calculate is open");
            return found;
        };
        await userEvent.click(
            page.elementLocator(await waitFor(calculate)).getByRole("combobox", { name: "Measure", exact: true }),
        );
        await userEvent.click(page.getByRole("option", { name: "Sum", exact: true }));
        await userEvent.click(
            page.elementLocator(await waitFor(calculate)).getByRole("combobox", { name: "Group by", exact: true }),
        );
        const fields = await screen.findByRole("listbox", { name: "Group by" });
        await userEvent.click(page.elementLocator(fields).getByRole("option", { name: /^when\b/, exact: true }));
        await userEvent.click(
            page.elementLocator(await waitFor(calculate)).getByRole("button", { name: "Done", exact: true }),
        );
        const graphOf = (): { groupBy?: { by?: string; period?: string }; measure?: string } =>
            (written(session, layer, "node.chartData") as { entries: { graph?: object }[] }).entries[0].graph ?? {};
        await waitFor(() => {
            assert.strictEqual(graphOf().measure, "sum");
            assert.deepInclude(graphOf().groupBy, { by: "time", period: "month" }, "a time column groups by month");
        });
        const merged = session.styles.explain({ node: "a" }).merged as Record<string, unknown>;
        assert.strictEqual(merged["node.chartValues"], "3 5", "January 3, February 5");
        // Once written, the entry's one control, its Field picker, names the Graph value; its row opens Calculate again,
        // which writes each change.
        await screen.findByRole("combobox", { name: "Field" });
        await userEvent.click(page.getByRole("combobox", { name: "Field", exact: true }));
        const own = await screen.findByRole("listbox", { name: "Field" });
        await userEvent.click(page.elementLocator(own).getByRole("option").first());
        await userEvent.click(
            page.elementLocator(await waitFor(calculate)).getByRole("combobox", { name: "Period", exact: true }),
        );
        await userEvent.click(page.getByRole("option", { name: "Year", exact: true }));
        await waitFor(() => {
            assert.strictEqual(graphOf().groupBy?.period, "year");
        });
        const yearly = session.styles.explain({ node: "a" }).merged as Record<string, unknown>;
        assert.strictEqual(yearly["node.chartValues"], "8", "both in 2026");
    });
});
