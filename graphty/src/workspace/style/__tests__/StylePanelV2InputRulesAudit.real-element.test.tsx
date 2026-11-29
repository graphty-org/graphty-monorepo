/**
 * The owner's input rules (design/ui/input-rules.md) on the surfaces an audit of Style panel v2 found breaking them,
 * on the REAL graphty-element and real input, measured with `measureSurface` (src/test/input-rules.ts):
 *
 * - a link dialog of a color or a width read from a number is at most 6 lines tall;
 * - its Change source opens the attribute list in a pop-over beside it, never inside it;
 * - Graph settings in 2D hides Keep pictures upright, which graphty-element applies only in 3D (its
 *   `config.inEffect("node.upright")`);
 * - no "..." group opens empty (the Size pop-over's Fit image, until Fit to label is on);
 * - a shader's number over a fixed range (Ink's Tint, 0 to 1) is a slider with its number;
 * - fewer than six options are grouped buttons, not a drop-down (an edge's Route, an Under line's Style).
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { measureSurface } from "../../../test/input-rules";
import { findValuePicker, render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { showKind } from "./kindTab";
import {
    groupNames,
    openGraph,
    openGroup,
    openShaderList,
    openStyle,
    popoverLine,
    sectionOf,
    switchView,
    written,
} from "./v2Harness";

/** The input rules' tallest pop-over. */
const MOST_ROWS = 6;

/**
 * Waits for an element the selector finds.
 * @param root - where to look.
 * @param selector - the element.
 * @returns it.
 */
async function found(root: ParentNode, selector: string): Promise<HTMLElement> {
    return waitFor(() => {
        const each = root.querySelector<HTMLElement>(selector);
        assert.isNotNull(each, selector);
        if (each === null) {
            throw new Error(selector);
        }
        return each;
    });
}

/**
 * Clicks a grouped button by its name, as a reader clicks its label.
 * @param root - where it is.
 * @param name - its name.
 */
async function clickSegment(root: HTMLElement, name: string): Promise<void> {
    const radio = within(root).getByRole("radio", { name });
    await userEvent.click(page.elementLocator(root).getByCss(`label[for="${CSS.escape(radio.id)}"]`));
}

/**
 * Adds four edges carrying a number, `weight`, of four values, and opens the edge layer's Style tab on its edges.
 * @returns the session, the edge layer and the Style tab.
 */
async function weightedEdges(): Promise<{ session: GraphSession; edges: string; tab: HTMLElement }> {
    const { session, edges } = await openGraph();
    await session.data.addNodes([{ id: "d" }, { id: "e" }]);
    await session.data.addEdges([
        { source: "c", target: "d", weight: 1 },
        { source: "d", target: "e", weight: 2 },
        { source: "e", target: "a", weight: 3 },
        { source: "a", target: "d", weight: 4 },
    ]);
    await session.styles.settled();
    const tab = await openStyle("Links");
    await showKind("edge");
    return { session, edges, tab };
}

/**
 * Links an edge line's value to `weight` from its link button, then opens its link dialog from the pill, as a
 * reader does.
 * @param tab - the Style tab.
 * @param link - the link button's name ("Edge color by attribute").
 * @param channel - the line's channel.
 * @returns the link dialog.
 */
async function linkDialog(tab: HTMLElement, link: string, channel: string): Promise<HTMLElement> {
    const section = sectionOf(tab, "edge-line");
    await found(section, '[data-thing]:has([aria-label="Edge line settings"])');
    const thing = page.elementLocator(section).getByCss('[data-thing]:has([aria-label="Edge line settings"])');
    await userEvent.hover(thing);
    await userEvent.click(thing.getByRole("button", { name: "Edge line settings", exact: true }));
    const pop = await found(document, "[data-thing-popover]");
    const where = `.ws-row:has([aria-label="${link}"])`;
    await found(pop, where);
    const line = page.elementLocator(pop).getByCss(where);
    await userEvent.hover(line);
    await userEvent.click(line.getByRole("button", { name: link, exact: true }));
    await findValuePicker();
    await userEvent.click(page.getByRole("option", { name: /^weight(,|$)/i }));
    const pill = `[data-line="${channel}"] .ws-varied button`;
    await found(document, pill);
    await userEvent.click(page.getByCss(pill).first());
    const binding = await found(document, '[role="group"][aria-label$=" binding"]');
    const dialog = binding.closest<HTMLElement>('[role="dialog"]');
    assert.isNotNull(dialog, "the link dialog");
    if (dialog === null) {
        throw new Error("no link dialog");
    }
    return dialog;
}

describe("Style panel v2 follows the input rules where the audit found it did not", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("the link dialog of a color read from a number is at most 6 lines tall", async () => {
        const { tab } = await weightedEdges();
        const dialog = await linkDialog(tab, "Edge color by attribute", "edge.color");
        // The ramp has drawn: its handles are there.
        await within(dialog).findAllByRole("slider");
        const { rows } = measureSurface(dialog);
        assert.isAtMost(rows, MOST_ROWS, `the dialog is ${String(rows)} lines tall`);
    });

    it("the link dialog of a width read from a number is at most 6 lines tall, and Change source opens beside it", async () => {
        const { tab } = await weightedEdges();
        const dialog = await linkDialog(tab, "Edge width by attribute", "edge.width");
        await within(dialog).findAllByRole("slider");
        assert.isAtMost(measureSurface(dialog).rows, MOST_ROWS, "the dialog at rest");
        const before = dialog.getBoundingClientRect();
        const lines = within(dialog).getByRole("radiogroup", { name: "Operation" }).getBoundingClientRect().top;

        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Change source", exact: true }));
        const beside = await screen.findByRole("dialog", { name: "Change source" });
        assert.isFalse(dialog.contains(beside), "the list opens in a pop-over of its own");
        assert.isNotNull(within(beside).queryByRole("group", { name: "Change source" }), "the list is in it");
        assert.isNull(within(dialog).queryByRole("group", { name: "Change source" }), "nothing opens in the dialog");
        const box = beside.getBoundingClientRect();
        assert.isTrue(box.right <= before.left + 1 || box.left >= before.right - 1, "it sits beside the dialog");
        assert.strictEqual(
            within(dialog).getByRole("radiogroup", { name: "Operation" }).getBoundingClientRect().top,
            lines,
            "the dialog's lines are not pushed down",
        );
        assert.isAtMost(measureSurface(dialog).rows, MOST_ROWS, "the dialog with Change source open");
    });

    it("Graph settings hides Keep pictures upright in 2D, where graphty-element does not apply it", async () => {
        await page.viewport(1440, 900);
        const store = createWorkspaceStore({ project: { name: "Pair", id: 1 }, inspected: { kind: "graph" } });
        render(<Workspace store={store} />);
        const element = await waitFor(() => {
            const each = document.querySelector("graphty-element");
            assert.isDefined(each?.session);
            return each;
        });
        await element?.session.data.addNodes([{ id: "a" }, { id: "b" }]);
        await screen.findByRole("tab", { name: "Style" });
        await userEvent.click(page.getByRole("tab", { name: "Style", exact: true }));
        const panel = await found(document, "[data-graph-settings-v2]");
        await switchView("3D");
        await within(panel).findByRole("checkbox", { name: "Keep pictures upright" });
        await found(panel, '[data-line="lighting"]');
        await switchView("2D");
        // The panel has read the 2D view's settings once Lighting, which the 2D view ignores, has left it.
        await waitFor(() => {
            assert.isNull(panel.querySelector('[data-line="lighting"]'), "Lighting leaves in 2D");
        });
        assert.isNull(within(panel).queryByRole("checkbox", { name: "Keep pictures upright" }), "hidden in 2D");
        await switchView("3D");
        await within(panel).findByRole("checkbox", { name: "Keep pictures upright" });
    });

    it("the Size pop-over lists no Fit image group until Fit to label is on, and then it is not empty", async () => {
        const { session, nodes } = await openGraph();
        const tab = await openStyle("Key people");
        const shape = sectionOf(tab, "node-shape");
        await userEvent.click(
            page.elementLocator(shape).getByRole("button", { name: "Add to node shape", exact: true }),
        );
        await userEvent.click(page.getByRole("menuitem", { name: "Size", exact: true }));
        await found(shape, '[data-thing="size"]');
        const row = page.elementLocator(shape).getByCss('[data-thing="size"]');
        await userEvent.hover(row);
        await userEvent.click(row.getByRole("button", { name: /^Node size settings/ }));
        const pop = await found(document, "[data-thing-popover]");
        assert.notInclude(await groupNames(pop), "Fit image", "no group with nothing to show");

        await session.styles.update(nodes, { set: { ...session.styles.get(nodes)?.set, "node.labelFit": "inside" } });
        await session.styles.settled();
        await waitFor(async () => {
            assert.include(await groupNames(pop), "Fit image", "listed once Fit to label is on");
        });
        const group = await openGroup(pop, "Fit image");
        await within(group).findAllByRole("spinbutton");
        const panel = group.closest<HTMLElement>('[role="dialog"]') ?? group;
        assert.isAtLeast(measureSurface(panel).rows, 1, "the group pop-over holds a line");
    });

    it("Ink's Tint, a number from 0 to 1, is a slider with its number", async () => {
        await openGraph();
        const tab = await openStyle("Key people");
        await openShaderList(tab, "node");
        await screen.findByRole("button", { name: /^Ink\b/ });
        await userEvent.click(page.getByRole("button", { name: /^Ink\b/ }));
        const thing = '[data-thing]:has([aria-label="Node ink settings"])';
        await found(tab, thing);
        const row = page.elementLocator(tab).getByCss(thing).first();
        await userEvent.hover(row);
        await userEvent.click(row.getByRole("button", { name: "Node ink settings", exact: true }));
        const pop = await screen.findByRole("dialog", { name: "Node ink" });
        const thumb = await within(pop).findByRole("slider", { name: "Tint" });
        assert.strictEqual(thumb.getAttribute("aria-valuemin"), "0");
        assert.strictEqual(thumb.getAttribute("aria-valuemax"), "1");
        const field = within(pop).getByRole("spinbutton", { name: "Tint" });
        await userEvent.click(page.elementLocator(pop).getByRole("slider", { name: "Tint", exact: true }));
        await userEvent.keyboard("{End}");
        await waitFor(() => {
            assert.strictEqual(Number((field as HTMLInputElement).value), 1, "End takes the tint to 1");
        });
    });

    it("an edge's Route is four grouped buttons, not a drop-down, and its buttons write the route", async () => {
        const { session, edges } = await openGraph();
        const tab = await openStyle("Links");
        await showKind("edge");
        const section = sectionOf(tab, "edge-route");
        await found(section, "[data-plus]");
        await userEvent.click(page.elementLocator(section).getByCss("[data-plus]"));
        await userEvent.click(page.getByRole("menuitem", { name: "Route", exact: true }));
        const row = await found(section, '[data-thing="route"]');
        assert.isNull(row.querySelector('[data-value-listbox="edge.route"]'), "no drop-down");
        const group = within(await found(row, '[data-line="edge.route"]')).getByRole("radiogroup");
        assert.lengthOf(within(group).getAllByRole("radio"), 4, "Straight, Arc, Great circle, Bundled");
        await clickSegment(row, "Arc");
        await waitFor(() => {
            assert.strictEqual(written(session, edges, "edge.route"), "arc");
        });
    });

    it("an Under line's Style is four grouped buttons, not a drop-down, and its buttons write the pattern", async () => {
        const { session, edges } = await openGraph();
        const tab = await openStyle("Links");
        await showKind("edge");
        const line = sectionOf(tab, "edge-line");
        await userEvent.click(page.elementLocator(line).getByRole("button", { name: /^Add to edge line/ }));
        await userEvent.click(page.getByRole("menuitem", { name: /^Outline/ }));
        await userEvent.keyboard("{Escape}");
        await found(line, '[data-thing="outline"]');
        const row = page.elementLocator(line).getByCss('[data-thing="outline"]');
        await userEvent.hover(row);
        await userEvent.click(row.getByRole("button", { name: /^Edge under line settings/i }));
        const pop = await found(document, "[data-thing-popover]");
        const style = await popoverLine(pop, '.ws-row[data-line="edge.outlineStyle"]');
        assert.isNull(style.querySelector('[data-value-listbox], [role="combobox"]'), "no drop-down");
        const group = within(style).getByRole("radiogroup");
        assert.lengthOf(within(group).getAllByRole("radio"), 4);
        await clickSegment(style, "Dash");
        await waitFor(() => {
            assert.strictEqual(written(session, edges, "edge.outlineStyle"), "dash");
        });
    });
});
