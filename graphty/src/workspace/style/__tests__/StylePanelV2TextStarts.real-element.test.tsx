/**
 * The Text section's "+" on the REAL graphty-element, driven by real clicks and typing: it offers Label, a label of
 * typed words, and no Tooltip; its words' link makes it calculated (layout rule 9, owner 2026-12-03: making a value
 * calculated is never a menu item). Tooltip is one of a label's presets, which moves the label's words to
 * graphty-element's hover-only tooltip and back.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { LabelEntry } from "@graphty/graphty-element/catalog";
import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { screen, waitFor, within } from "../../../test/test-utils";
import { showKind } from "./kindTab";
import {
    addLinkedLabel,
    closeSettings,
    openGraph,
    openStyle,
    pickKind,
    sectionOf,
    settingsName,
    written,
} from "./v2Harness";

/**
 * Opens a Text section's "+" menu.
 * @param tab - the Style tab.
 * @param kind - nodes or edges.
 * @returns the menu.
 */
async function openPlus(tab: HTMLElement, kind: "node" | "edge"): Promise<HTMLElement> {
    await userEvent.click(
        page
            .elementLocator(sectionOf(tab, `${kind}-text`))
            .getByRole("button", { name: `Add to ${kind} text`, exact: true }),
    );
    return screen.findByRole("menu");
}

/**
 * Picks one of a Text section's "+" items.
 * @param tab - the Style tab.
 * @param kind - nodes or edges.
 * @param item - the item.
 */
async function plus(tab: HTMLElement, kind: "node" | "edge", item: string): Promise<void> {
    await userEvent.click(
        page.elementLocator(await openPlus(tab, kind)).getByRole("menuitem", { name: item, exact: true }),
    );
}

/**
 * Adds a node label from "+" Label and its link, reading Node id.
 * @param tab - the Style tab.
 * @param session - the session.
 * @param nodes - the layer.
 */
async function calculatedLabel(tab: HTMLElement, session: GraphSession, nodes: string): Promise<void> {
    const list = await addLinkedLabel(tab, "node", "Node label");
    await userEvent.click(page.elementLocator(list).getByRole("option", { name: /^Node id/, exact: true }));
    await waitFor(() => {
        assert.isDefined(session.styles.get(nodes)?.encode?.["node.label"], "the label reads Node id");
    });
}

/**
 * Picks a preset on a label row's pop-over and closes it once the Preset line reads it.
 * @param tab - the Style tab.
 * @param kind - nodes or edges.
 * @param title - the row's title ("node label").
 * @param preset - the preset.
 */
async function pickPreset(tab: HTMLElement, kind: "node" | "edge", title: string, preset: string): Promise<void> {
    await pickKind(sectionOf(tab, `${kind}-text`), title, preset);
    await waitFor(() => {
        const box = document.querySelector<HTMLInputElement>('[data-look-menu] input[role="combobox"]');
        assert.strictEqual(box?.value, preset, `the Preset line reads ${preset}`);
    });
    await closeSettings();
}

/**
 * Whether a layer writes a channel, as a value or a binding.
 * @param session - the session.
 * @param id - the layer.
 * @param channel - the channel.
 * @returns true when it does.
 */
function writes(session: GraphSession, id: string, channel: string): boolean {
    const layer = session.styles.get(id);
    return (
        (layer?.set as Readonly<Record<string, unknown>> | undefined)?.[channel] !== undefined ||
        (layer?.encode as Readonly<Record<string, unknown>> | undefined)?.[channel] !== undefined
    );
}

describe("the Text section's '+' Label, its link, and the Tooltip preset", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("'+' offers Label, and no Fixed text, Calculated, Formatted string or Tooltip", async () => {
        await openGraph();
        const tab = await openStyle("Key people");
        const menu = await openPlus(tab, "node");
        const names = within(menu)
            .getAllByRole("menuitem")
            .map((item) => item.textContent.trim());
        assert.include(names, "Label", `Label is listed: ${names.join(", ")}`);
        for (const kind of ["Fixed text", "Calculated", "Formatted string"]) {
            assert.notInclude(names, kind, "making a value calculated is its link, never a menu item");
        }
        assert.notInclude(names, "Tooltip", "Tooltip is a preset, never a '+' item");
        await userEvent.keyboard("{Escape}");
    });

    it("Label opens on its words: typing writes them; a second Label adds a further label", async () => {
        const { session, nodes } = await openGraph();
        const tab = await openStyle("Key people");
        await plus(tab, "node", "Label");
        // The row opens on its words' field, focused, no source list first: typing replaces the words it shows.
        const field = await screen.findByRole("textbox", { name: "Node label text" });
        await waitFor(() => {
            assert.strictEqual(document.activeElement, field, "the words' field takes focus");
        });
        assert.isEmpty(screen.queryAllByRole("group", { name: "Node label" }), "no source list opens");
        await userEvent.keyboard("Hi{Enter}");
        await waitFor(() => {
            assert.equal(written(session, nodes, "node.label"), "Hi");
        });

        const id = session.styles.newLabelId(nodes);
        await plus(tab, "node", "Label");
        await userEvent.click(page.getByRole("textbox", { name: "Node label 2 text", exact: true }));
        await userEvent.keyboard("{Control>}a{/Control}There{Enter}");
        await waitFor(() => {
            const entries = written(session, nodes, "node.labels") as readonly LabelEntry[] | undefined;
            assert.equal(entries?.find((entry) => entry.id === id)?.text, "There", "a further label's words");
            assert.equal(written(session, nodes, "node.label"), "Hi", "the main label keeps its words");
        });
    });

    it("a Label's link lists values with no Fixed text; a pick binds the words, its source showing the link", async () => {
        const { session, nodes } = await openGraph();
        const tab = await openStyle("Key people");
        const list = await addLinkedLabel(tab, "node", "Node label");
        await within(list).findByRole("option", { name: /^Node id/ });
        assert.isNull(within(list).queryByRole("option", { name: "Fixed text" }), "no Fixed text");
        await userEvent.click(page.elementLocator(list).getByRole("option", { name: /^Node id/, exact: true }));
        await waitFor(() => {
            assert.isDefined(session.styles.get(nodes)?.encode?.["node.label"], "the pick binds the words");
        });
        const source = await screen.findByRole("button", { name: /^Node label source/ });
        // Its link right after its words, drawn linked (layout rule 9: calculated is the link icon).
        const line = source.closest<HTMLElement>(".ws-linked-control");
        assert.isNotNull(line?.querySelector('[data-linked][aria-label="Node label by data"]'), "the source's link");
        // The source keeps its whole list; the link's unlink makes the label fixed text again (no Fixed text row).
        await userEvent.click(page.getByRole("button", { name: /^Node label source/ }));
        const [again] = await screen.findAllByRole("group", { name: "Node label" });
        await within(again).findByRole("option", { name: "Formatted string" });
        assert.isNull(within(again).queryByRole("option", { name: "Fixed text" }), "no Fixed text row");
        await within(again.closest<HTMLElement>("[data-popout-id]") ?? again).findByRole("button", {
            name: "Unlink node label",
        });
        await userEvent.keyboard("{Escape}");
    });

    it("a Label's link's Formatted string writes a formatted string and opens its editor", async () => {
        const { session, nodes } = await openGraph();
        const tab = await openStyle("Key people");
        const list = await addLinkedLabel(tab, "node", "Node label");
        await within(list).findByRole("option", { name: "Formatted string" });
        await userEvent.click(page.elementLocator(list).getByRole("option", { name: "Formatted string", exact: true }));
        await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-formatted-text]");
            assert.isNotNull(found, "the Formatted string pop-out is open");
        });
        const binding = session.styles.get(nodes)?.encode?.["node.label"] as Record<string, unknown> | undefined;
        assert.isDefined(binding?.template, "the label holds a formatted string");
    });

    it("Preset Tooltip moves a label's words to the hover-only tooltip; Preset Card moves them back", async () => {
        const { session, nodes } = await openGraph();
        const tab = await openStyle("Key people");
        await calculatedLabel(tab, session, nodes);
        const binding = JSON.stringify(session.styles.get(nodes)?.encode?.["node.label"]);
        await pickPreset(tab, "node", "node label", "Tooltip");
        await waitFor(() => {
            assert.equal(JSON.stringify(session.styles.get(nodes)?.encode?.["node.tooltip"]), binding, "its words");
            assert.isFalse(writes(session, nodes, "node.label"), "no label is drawn");
        });
        await waitFor(() => {
            const text = sectionOf(tab, "node-text");
            assert.isNotNull(within(text).queryByRole("button", { name: settingsName("node tooltip") }));
        });
        await pickPreset(tab, "node", "node tooltip", "Card");
        await waitFor(() => {
            assert.equal(
                JSON.stringify(session.styles.get(nodes)?.encode?.["node.label"]),
                binding,
                "the label's words",
            );
            assert.isFalse(writes(session, nodes, "node.tooltip"), "no tooltip");
            const style = written(session, nodes, "node.labelStyle") as Record<string, unknown> | undefined;
            assert.equal(style?.look, "card");
        });
    });

    it("a tooltip a project already has is a label row whose Preset reads Tooltip", async () => {
        const { session, nodes } = await openGraph();
        await session.styles.update(nodes, { set: { ...session.styles.get(nodes)?.set, "node.tooltip": "Hello" } });
        await session.styles.settled();
        const tab = await openStyle("Key people");
        const text = sectionOf(tab, "node-text");
        await waitFor(() => {
            assert.isNotNull(within(text).queryByRole("button", { name: settingsName("node tooltip") }));
        });
        await userEvent.click(
            page.elementLocator(text).getByRole("button", { name: settingsName("node tooltip"), exact: true }),
        );
        await waitFor(() => {
            const box = document.querySelector<HTMLInputElement>('[data-look-menu] input[role="combobox"]');
            assert.strictEqual(box?.value, "Tooltip");
        });
        await closeSettings();
        // Beside the tooltip, "+" adds the main label, not a further one.
        await plus(tab, "node", "Label");
        await userEvent.click(page.getByRole("textbox", { name: "Node label text", exact: true }));
        await userEvent.keyboard("{Control>}a{/Control}Hi{Enter}");
        await waitFor(() => {
            assert.equal(written(session, nodes, "node.label"), "Hi");
            assert.equal(written(session, nodes, "node.tooltip"), "Hello", "the tooltip stays");
            assert.isUndefined(written(session, nodes, "node.labels"), "no further label");
        });
    });

    it("on the edge tab, Preset Tooltip moves an edge label's words to the edge's tooltip", async () => {
        const { session, edges } = await openGraph();
        const tab = await openStyle("Links");
        await showKind("edge");
        const edgeNames = within(await openPlus(tab, "edge"))
            .getAllByRole("menuitem")
            .map((item) => item.textContent.trim());
        assert.notInclude(edgeNames, "Tooltip", "Tooltip is a preset on the edge tab too");
        await screen.findByRole("menu");
        await userEvent.click(page.getByRole("menuitem", { name: "Label", exact: true }));
        await userEvent.click(page.getByRole("textbox", { name: "Edge label text", exact: true }));
        await userEvent.keyboard("{Control>}a{/Control}link{Enter}");
        await waitFor(() => {
            assert.equal(written(session, edges, "edge.label"), "link");
        });
        await pickPreset(tab, "edge", "edge label", "Tooltip");
        await waitFor(() => {
            assert.equal(written(session, edges, "edge.tooltip"), "link");
            assert.isFalse(writes(session, edges, "edge.label"), "no edge label is drawn");
        });
    });
});
