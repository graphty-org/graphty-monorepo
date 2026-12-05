/**
 * The six things a first-time reader tried to do with a node's Pie, Stripes and Chart from data
 * (tmp/style-data-walk/notes.md), each done from an empty layer by clicking the visible controls on the REAL
 * graphty-element: a pie of three number columns, a pie of a list of words, stripes of three columns, a bar chart of
 * every column starting with a name, a gauge of a Graph value out of its largest, and one word slice's color. Each
 * reads the result through the element's public API (the layer's spec and `styles.dataFacts`), checks the canvas
 * draws it, and counts its clicks against the path the walkthrough proposed.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { DataChannel } from "@graphty/graphty-element/catalog";
import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, beforeEach, describe, it } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { screen, waitFor, within } from "../../../test/test-utils";
import { openGraph, openStyle, picture, sectionOf, written } from "./v2Harness";

/** How near (by RGB distance) a pixel must be to count as drawn in a color. */
const NEAR = 60;

/** The clicks a goal took. */
let clicks = 0;

beforeEach(() => {
    clicks = 0;
});

/**
 * A reader's click, counted.
 * @param target - what is clicked.
 */
async function click(target: HTMLElement | Locator): Promise<void> {
    clicks++;
    await userEvent.click(target);
}

/**
 * The graph with sales columns and a list of pets on each node, and the empty layer over every node.
 * @returns the session, the element and the layer.
 */
async function withSales(): Promise<{
    session: GraphSession;
    element: HTMLElementTagNameMap["graphty-element"];
    layer: string;
}> {
    const { session, element, nodes } = await openGraph();
    await session.data.updateNodes([
        { id: "a", values: { sales2021: 20, sales2022: 42, sales2023: 39, pets: ["horse", "fish", "dog"] } },
        { id: "b", values: { sales2021: 43, sales2022: 5, sales2023: 35, pets: ["cat", "cat", "fish"] } },
        { id: "c", values: { sales2021: 30, sales2022: 45, sales2023: 14, pets: ["cat", "dog"] } },
    ]);
    // Large nodes, from a layer of their own, so a thin band covers enough pixels to be measured.
    await session.styles.add({
        name: "Large",
        target: "node",
        selector: { match: "everything" },
        set: { "node.size": 6 },
    });
    await session.styles.settled();
    return { session, element, layer: nodes };
}

/**
 * The share of a node's disk drawn near a color.
 * @param image - the picture.
 * @param element - the element, for where the node is.
 * @param node - the node.
 * @param color - the color, as #RRGGBB.
 * @returns the share, 0 to 1.
 */
function shareNear(
    image: ImageData,
    element: HTMLElementTagNameMap["graphty-element"],
    node: string,
    color: string,
): number {
    const at = element.nodeScreenPosition(node);
    assert.isTrue(at?.visible, `${node} is on screen`);
    const scale = image.width / element.clientWidth;
    const cx = (at?.x ?? 0) * scale;
    const cy = (at?.y ?? 0) * scale;
    const r = (at?.radius ?? 0) * scale * 0.9;
    const [tr, tg, tb] = [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16));
    let near = 0;
    let all = 0;
    for (let y = Math.floor(cy - r); y <= cy + r; y++) {
        for (let x = Math.floor(cx - r); x <= cx + r; x++) {
            if (Math.hypot(x - cx, y - cy) > r || x < 0 || y < 0 || x >= image.width || y >= image.height) {
                continue;
            }
            const i = (y * image.width + x) * 4;
            all++;
            if (Math.hypot(image.data[i] - tr, image.data[i + 1] - tg, image.data[i + 2] - tb) < NEAR) {
                near++;
            }
        }
    }
    return all === 0 ? 0 : near / all;
}

/**
 * Checks the canvas draws each color of a node's parts, as graphty-element's facts name them.
 * @param session - the session.
 * @param element - the element.
 * @param layer - the layer.
 * @param channel - the data channel.
 * @param node - the node.
 * @returns the colors.
 */
async function drawsParts(
    session: GraphSession,
    element: HTMLElementTagNameMap["graphty-element"],
    layer: string,
    channel: DataChannel,
    node: string,
): Promise<string[]> {
    await session.styles.settled();
    const facts = session.styles.dataFacts(layer, channel, node);
    assert.isNull(facts.undrawn, `${node} draws`);
    const spec = written(session, layer, channel) as { entries: Record<string, unknown>[] };
    // A spreading entry's parts carry their colors; a plain one is the category keyed by its field (or "graph.<at>").
    const colors = facts.entries.flatMap((entry, at) => {
        if (entry.parts !== undefined && entry.parts.length > 0) {
            return entry.parts.map((part) => part.color);
        }
        const own = spec.entries[at];
        const key = typeof own.field === "string" ? own.field : `graph.${String(at)}`;
        return facts.categories.filter((each) => each.key === key).map((each) => each.color);
    });
    const unique = [...new Set(colors)];
    const image = await picture(element);
    for (const color of unique) {
        assert.isAbove(shareNear(image, element, node, color), 0.02, `${color} draws on ${node}`);
    }
    return unique;
}

/**
 * Adds a thing from Fill's "+" and waits for its data picker, which "+" opens at once.
 * @param tab - the Style tab.
 * @param thing - "Pie", "Stripes" or "Chart".
 * @returns the picker's list.
 */
async function add(tab: HTMLElement, thing: string): Promise<HTMLElement> {
    await click(within(sectionOf(tab, "node-fill")).getByRole("button", { name: /^Add to node fill/ }));
    await click(page.getByRole("menuitem", { name: thing, exact: true }));
    return screen.findByRole("listbox", { name: `Node ${thing.toLowerCase()} data` });
}

/**
 * Checks a picked option shows its check, drawn in a color that stands apart from the list behind it.
 * @param option - the option.
 */
function checkShows(option: HTMLElement): void {
    assert.strictEqual(option.getAttribute("aria-selected"), "true");
    const check = option.querySelector<HTMLElement>(".cm-menu-row-check");
    assert.isNotNull(check, "the check column");
    assert.strictEqual(getComputedStyle(check).opacity, "1", "the check is drawn");
    const ink = getComputedStyle(check).color;
    let box: HTMLElement | null = option;
    let behind = "rgba(0, 0, 0, 0)";
    while (box !== null && /rgba\(0, 0, 0, 0\)|transparent/.test(behind)) {
        behind = getComputedStyle(box).backgroundColor;
        box = box.parentElement;
    }
    assert.notStrictEqual(ink, behind, "the check stands apart from its list");
}

/**
 * Picks fields in an open multi-pick list, each checked as it is picked, and the layer drawing the draft at once.
 * @param session - the session.
 * @param layer - the layer.
 * @param channel - the data channel.
 * @param list - the list.
 * @param fields - the fields' names.
 */
async function pickFields(
    session: GraphSession,
    layer: string,
    channel: DataChannel,
    list: HTMLElement,
    fields: readonly string[],
): Promise<void> {
    for (const [at, field] of fields.entries()) {
        await click(within(list).getByRole("option", { name: new RegExp(String.raw`^${field}\b`) }));
        await waitFor(() => {
            checkShows(within(list).getByRole("option", { name: new RegExp(String.raw`^${field}\b`) }));
            // The canvas follows each pick before Done: the draft draws.
            const spec = written(session, layer, channel) as { entries?: unknown[] } | undefined;
            assert.lengthOf(spec?.entries ?? [], at + 1, `${field} draws before Done`);
        });
    }
}

/**
 * The data row of a thing.
 * @param tab - the Style tab.
 * @param thing - its id.
 * @returns the row.
 */
function rowOf(tab: HTMLElement, thing: string): HTMLElement {
    const row = sectionOf(tab, "node-fill").querySelector<HTMLElement>(`[data-thing="${thing}"] .ws-row`);
    assert.isNotNull(row, `${thing}'s row`);
    return row;
}

/**
 * Checks a data row's control shows its parts as swatches, never "N entries" or "None".
 * @param tab - the Style tab.
 * @param thing - the thing's id.
 */
async function rowShowsSwatches(tab: HTMLElement, thing: string): Promise<void> {
    await waitFor(() => {
        const row = rowOf(tab, thing);
        assert.notMatch(row.textContent ?? "", /\bentries\b|\bNone\b/, "the row shows no count of entries");
        const swatches = [...row.querySelectorAll<HTMLElement>("*")].some((each) =>
            /gradient|rgb/.test(getComputedStyle(each).backgroundImage),
        );
        assert.isTrue(swatches, "the row shows its parts' swatches");
    });
}

describe("Style panel v2: the six data goals of a first-time reader", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("1. a pie of three number columns, in at most 6 clicks", async () => {
        const { session, element, layer } = await withSales();
        const tab = await openStyle("Key people");
        const list = await add(tab, "Pie");
        await pickFields(session, layer, "node.pieData", list, ["sales2021", "sales2022", "sales2023"]);
        await click(page.getByRole("button", { name: "Done", exact: true }));
        await waitFor(() => {
            assert.deepEqual(written(session, layer, "node.pieData"), {
                entries: [{ field: "data.sales2021" }, { field: "data.sales2022" }, { field: "data.sales2023" }],
            });
        });
        assert.isAtMost(clicks, 6, "clicks");
        const colors = await drawsParts(session, element, layer, "node.pieData", "a");
        assert.lengthOf(colors, 3, "three slices, three colors");
        await rowShowsSwatches(tab, "pie");
    });

    it("2. a pie of a list of words, one slice per word, in at most 4 clicks", async () => {
        const { session, element, layer } = await withSales();
        const tab = await openStyle("Key people");
        const list = await add(tab, "Pie");
        await pickFields(session, layer, "node.pieData", list, ["pets"]);
        await click(page.getByRole("button", { name: "Done", exact: true }));
        await waitFor(() => {
            assert.deepEqual(written(session, layer, "node.pieData"), { entries: [{ field: "data.pets" }] });
        });
        assert.isAtMost(clicks, 4, "clicks");
        const facts = session.styles.dataFacts(layer, "node.pieData", "a");
        assert.deepEqual(
            facts.entries[0].parts?.map((part) => part.name),
            ["dog", "fish", "horse"],
            "one slice per word",
        );
        assert.notInclude(
            facts.categories.map((each) => each.color.toUpperCase()),
            "#000000",
            "no black slice in the default palette",
        );
        await drawsParts(session, element, layer, "node.pieData", "a");
        await rowShowsSwatches(tab, "pie");
    });

    it("3. stripes of three columns, started the way a pie is, in at most 6 clicks", async () => {
        const { session, element, layer } = await withSales();
        const tab = await openStyle("Key people");
        const list = await add(tab, "Stripes");
        await pickFields(session, layer, "node.stripeData", list, ["sales2021", "sales2022", "sales2023"]);
        await click(page.getByRole("button", { name: "Done", exact: true }));
        await waitFor(() => {
            assert.deepEqual(written(session, layer, "node.stripeData"), {
                entries: [{ field: "data.sales2021" }, { field: "data.sales2022" }, { field: "data.sales2023" }],
            });
        });
        assert.isUndefined(written(session, layer, "node.stripeColors"), "the placeholder bands are gone");
        assert.isAtMost(clicks, 6, "clicks");
        await drawsParts(session, element, layer, "node.stripeData", "a");
        await rowShowsSwatches(tab, "stripes");
    });

    it("4. a bar chart of every column starting with a name, in at most 6 clicks", async () => {
        const { session, element, layer } = await withSales();
        const tab = await openStyle("Key people");
        const list = await add(tab, "Chart");
        // Always offered at the list's foot; it takes the reader to the search box.
        await click(within(list).getByRole("option", { name: /^Columns starting with/ }));
        await waitFor(() => {
            assert.strictEqual(document.activeElement, screen.getByRole("combobox", { name: "Find field" }));
        });
        await userEvent.keyboard("sales");
        await click(await within(list).findByRole("option", { name: /^All starting with "sales"/ }));
        await waitFor(() => {
            assert.deepEqual(written(session, layer, "node.chartData"), { entries: [{ pattern: "sales" }] });
        });
        await click(page.getByRole("button", { name: "Done", exact: true }));
        assert.isAtMost(clicks, 6, "clicks");
        await waitFor(() => {
            assert.lengthOf(session.styles.dataFacts(layer, "node.chartData", "a").entries[0].parts ?? [], 3);
        });
        // The entry is named by what it reads in words, never a glob: "sales... (3 columns)".
        await waitFor(() => {
            const field = within(sectionOf(tab, "node-fill")).getByRole<HTMLInputElement>("combobox", {
                name: "Field",
            });
            assert.strictEqual(field.value, "sales... (3 columns)");
        });
        await drawsParts(session, element, layer, "node.chartData", "a");
    });

    it("5. a gauge of each node's edge count out of the largest, in at most 6 clicks", async () => {
        const { session, element, layer } = await withSales();
        const tab = await openStyle("Key people");
        const list = await add(tab, "Pie");
        // A Graph value is in the one add list.
        await click(within(list).getByRole("option", { name: /^Graph value/ }));
        const calculate = await waitFor(() => {
            const found = document.querySelector<HTMLElement>('[data-beside-pop="Calculate"]');
            assert.isNotNull(found, "Calculate is open");
            return found;
        });
        await click(within(calculate).getByRole("button", { name: "Done" }));
        await waitFor(() => {
            assert.deepEqual(written(session, layer, "node.pieData"), {
                entries: [{ graph: { over: "edges", measure: "count" } }],
            });
        });
        // The row's control opens its pop-over, whose Whole line makes it a gauge.
        await click(within(rowOf(tab, "pie")).getByRole("button", { name: /^Edit node pie/ }));
        const setMax = await screen.findByRole("radio", { name: "Set max" });
        await click(page.elementLocator(document.body).getByCss(`label[for="${CSS.escape(setMax.id)}"]`));
        // Max starts at the largest count the layer's nodes hold (b has 2 edges), never a stand-in 100.
        await waitFor(() => {
            const spec = written(session, layer, "node.pieData") as { whole?: { max?: number } };
            assert.strictEqual(spec.whole?.max, 2);
        });
        assert.isAtMost(clicks, 6, "clicks");
        const colors = await drawsParts(session, element, layer, "node.pieData", "b");
        const image = await picture(element);
        // b holds the largest: its slice fills its disc; a holds half of it.
        assert.isAbove(shareNear(image, element, "b", colors[0]), 0.6, "b is full");
        const half = shareNear(image, element, "a", colors[0]);
        assert.isAbove(half, 0.25, "a is about half");
        assert.isBelow(half, 0.75, "a is about half");
    });

    it("6. one word slice's color, in at most 4 clicks once the pie draws", async () => {
        const { session, element, layer } = await withSales();
        const tab = await openStyle("Key people");
        const list = await add(tab, "Pie");
        await pickFields(session, layer, "node.pieData", list, ["pets"]);
        await click(page.getByRole("button", { name: "Done", exact: true }));
        await waitFor(() => {
            assert.deepEqual(written(session, layer, "node.pieData"), { entries: [{ field: "data.pets" }] });
        });
        clicks = 0;
        // The row's control, then its Slices line: every slice with its color and name in one list.
        await click(within(rowOf(tab, "pie")).getByRole("button", { name: /^Edit node pie/ }));
        await click(await screen.findByRole("button", { name: /^Edit slices/ }));
        await click(await screen.findByRole("button", { name: /^dog color/ }));
        const hex = await screen.findByRole("textbox", { name: "Color value" });
        await click(hex);
        await userEvent.keyboard("{Control>}a{/Control}FF0000{Enter}");
        await waitFor(() => {
            const spec = written(session, layer, "node.pieData") as { categories?: Record<string, { color?: string }> };
            assert.strictEqual(spec.categories?.dog?.color?.toUpperCase(), "#FF0000");
        });
        assert.isAtMost(clicks, 4, "clicks");
        await userEvent.keyboard("{Escape}");
        const image = await picture(element);
        assert.isAbove(shareNear(image, element, "a", "#FF0000"), 0.1, "dog draws red on a");
    });

    it("a saved slice color for a word no node holds now stays listed and can be removed", async () => {
        const { session, layer } = await withSales();
        await session.styles.update(layer, {
            set: { "node.pieData": { entries: [{ field: "data.pets" }], categories: { dog: { color: "#FF0000" } } } },
        });
        // No node holds "dog" any more: graphty-element reports its saved look as unseen.
        await session.data.updateNodes([
            { id: "a", values: { pets: ["horse", "fish"] } },
            { id: "c", values: { pets: ["cat"] } },
        ]);
        await session.styles.settled();
        await waitFor(() => {
            const dog = session.styles
                .dataFacts(layer, "node.pieData", "a")
                .categories.find((each) => each.key === "dog");
            assert.isTrue(dog?.unseen, "dog is unseen");
        });
        const tab = await openStyle("Key people");
        await click(within(rowOf(tab, "pie")).getByRole("button", { name: /^Edit node pie/ }));
        await click(await screen.findByRole("button", { name: /^Edit slices/ }));
        // Rule 8: the color half's minus shows while the pointer is over that half.
        await screen.findByRole("button", { name: /^dog color/ });
        await userEvent.hover(page.getByRole("button", { name: /^dog color/ }));
        await click(await screen.findByRole("button", { name: "Remove dog" }));
        await waitFor(() => {
            const spec = written(session, layer, "node.pieData") as { categories?: unknown };
            assert.isUndefined(spec.categories, "the stale dog color is gone");
        });
    });
});
