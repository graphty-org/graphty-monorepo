/**
 * The step cards' bodies in the selection workspace that only some data reaches, on the REAL
 * graphty-element, driven by real clicks and keys: a category step's values show the color the
 * graph draws them in once the preview is Styled; a Node id step takes the selected nodes; a Data
 * source step ticks a load; and an edge value under "Edges where ..." switches to By position,
 * keeping its card while no count is typed, and back to By value with its range.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession, Layer, UnionLeaf } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { panelsCaughtUp, render, screen, waitFor } from "../../../test/test-utils";
import { REGISTRATIONS } from "../../registrations";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

// Every experiment stays off here.
withFeatures([]);

/** Six nodes of two kinds in a ring, each edge with a weight. */
const RING = {
    nodes: Array.from({ length: 6 }, (_, i) => ({ id: `n${String(i)}`, kind: i < 3 ? "a" : "b" })),
    edges: Array.from({ length: 6 }, (_, i) => ({
        source: `n${String(i)}`,
        target: `n${String((i + 1) % 6)}`,
        weight: i + 1,
    })),
};

/** The color a layer paints the "a" nodes. */
const PAINT = "#0072b2";

/**
 * The ring in the workspace, a layer painting its "a" nodes, and a reader's layer selected in the
 * style tree that draws no color of its own.
 * @param extra - a second load, when the test needs two.
 * @param selected - nodes selected before the layer is picked in the style tree.
 * @returns the session and the reader's layer.
 */
async function openLayer(
    extra = false,
    selected: readonly string[] = [],
): Promise<{ session: GraphSession; layer: Layer }> {
    await page.viewport(1440, 900);
    const store = createWorkspaceStore({ project: { name: "Untitled", id: 1 } });
    render(<Workspace store={store} registrations={REGISTRATIONS} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.import({ type: "json", name: "ring.json", config: { data: JSON.stringify(RING) } });
    if (extra) {
        const more = { nodes: [{ id: "m0" }, { id: "m1" }], edges: [{ source: "m0", target: "m1" }] };
        await session.data.import(
            { type: "json", name: "more.json", config: { data: JSON.stringify(more) } },
            { mode: "merge" },
        );
    }
    await session.config.set({ startingRows: true, hideUnpainted: true, runPlacement: "top" });
    await session.styles.add({
        name: "Paint",
        target: "node",
        selector: { match: "rule", where: { kind: "categories", attribute: "data.kind", values: ["a"] } },
        set: { "node.color": PAINT },
    });
    const layer = await session.styles.add({
        name: "Calm",
        target: "node",
        selector: { match: "everything" },
        set: { "node.size": 2 },
    });
    await session.styles.settled();
    if (selected.length > 0) {
        await session.selection.apply({ nodes: [...selected] });
    }
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Calm, / }));
    await waitFor(() => {
        assert.isNotNull(document.querySelector(".sel-rest"));
    });
    return { session, layer };
}

/**
 * The first step of the layer's selection, as the element holds it.
 * @param session - the session.
 * @param id - the layer.
 * @returns the step, or undefined.
 */
function firstStep(session: GraphSession, id: string): UnionLeaf["branches"][number]["steps"][number] | undefined {
    const selector = session.styles.get(id)?.selector;
    const where: UnionLeaf | undefined =
        selector?.match === "rule" && selector.where.kind === "union" ? selector.where : undefined;
    return where?.branches[0]?.steps[0];
}

/**
 * Opens the workspace on the layer and picks a value in its empty card by typing its name.
 * @param name - what to type.
 */
async function openOn(name: string): Promise<void> {
    await userEvent.click(page.getByRole("button", { name: /^Style Nodes\.\.\./ }));
    await waitFor(() => {
        assert.isNotNull(document.querySelector(".sel-ws"), "the workspace is open");
    });
    const empty = [...document.querySelectorAll<HTMLElement>(".sel-ws [data-new-step] [data-first-focus]")].at(-1);
    assert.isDefined(empty, "an empty card's Value");
    await userEvent.click(empty);
    await screen.findByRole("combobox", { name: "Find attributes, results" });
    await userEvent.keyboard(`${name}{Enter}`);
}

/**
 * The layer's workspace on a Degree step, with one of the step's settings picked.
 * @param setting - the setting's words.
 * @returns the session and the reader's layer.
 */
async function degreeSetting(setting: string): Promise<{ session: GraphSession; layer: Layer }> {
    const opened = await openLayer();
    await openOn("Degree");
    await userEvent.click(page.getByRole("button", { name: "Settings for Degree", exact: true }));
    await userEvent.click(
        page.getByRole("dialog", { name: "Degree", exact: true }).getByText(setting, { exact: true }),
    );
    return opened;
}

describe("a category step's values in the Styled preview", () => {
    it("show the color the graph draws each value in", async () => {
        await openLayer();
        await openOn("kind");
        const row = await screen.findByRole("checkbox", { name: /^a, 3 nodes/ });
        assert.isNull(document.querySelector(".sel-ws [data-swatch]"), "Card colors draws no swatch");
        await userEvent.click(
            page.getByRole("radiogroup", { name: "Preview", exact: true }).getByText("Styled", { exact: true }),
        );
        await waitFor(() => {
            const swatch = row.closest(".mantine-Checkbox-root")?.querySelector<HTMLElement>("[data-swatch]");
            assert.strictEqual(swatch?.dataset.swatch?.toLowerCase(), PAINT, "a's swatch is the paint");
        });
    });
});

describe("a Node id step", () => {
    it("takes the selected nodes", async () => {
        const { session, layer } = await openLayer(false, ["n1", "n4"]);
        await openOn("Node id");
        await userEvent.click(page.getByRole("button", { name: "Use the selected nodes", exact: true }));
        await waitFor(() => {
            const rule = firstStep(session, layer.id)?.rule as { ids?: readonly string[] } | undefined;
            assert.include(JSON.stringify(rule), "n4", "the step holds the nodes");
        });
        await panelsCaughtUp(session);
        await waitFor(() => {
            assert.include(document.querySelector(".sel-ws-cards")?.textContent ?? "", "2 of 6", "the card holds them");
        });
    });
});

describe("a Data source step", () => {
    it("ticks a load and the step keeps its elements", async () => {
        const { session, layer } = await openLayer(true);
        await openOn("Data source");
        await userEvent.click(page.getByRole("checkbox", { name: /, 2 nodes$/ }));
        await waitFor(() => {
            const rule = firstStep(session, layer.id)?.rule as { kind?: string; sources?: readonly string[] };
            assert.strictEqual(rule.kind, "source");
            assert.lengthOf(rule.sources ?? [], 1, "one load is ticked");
        });
    });
});

describe("an edge value under Edges where ...", () => {
    it("switches to By position, keeping its card for the count, and back to By value with its range kept", async () => {
        const { session, layer } = await degreeSetting("Edges where ...");
        await userEvent.click(page.getByRole("button", { name: "Edge value: none", exact: true }));
        await screen.findByRole("combobox", { name: /^Find edge attributes/ });
        await userEvent.keyboard("weight{Enter}");
        const links = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-card-links]");
            assert.isNotNull(found);
            return found;
        });
        const min = page.elementLocator(links).getByRole("textbox", { name: /from, number$/ });
        await userEvent.click(min);
        await userEvent.keyboard("{Control>}a{/Control}3{Enter}");
        const held = (): { min?: number } | undefined =>
            firstStep(session, layer.id)?.links as { min?: number } | undefined;
        await waitFor(() => {
            assert.strictEqual(held()?.min, 3, "the edge test holds its Min");
        });

        await userEvent.click(page.getByRole("combobox", { name: "weight test", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "By position", exact: true }));
        await waitFor(() => {
            assert.isUndefined(held(), "By position with no count yet tests no edge");
        });
        await screen.findByRole("textbox", { name: "weight: how many" });
        await userEvent.click(page.getByRole("combobox", { name: "weight test", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "By value", exact: true }));
        await waitFor(() => {
            assert.strictEqual(held()?.min, 3, "By value brings the range back");
        });
    });
});

describe("a number step By position", () => {
    it("counts from either end, in nodes or a percent of them, and refuses a percent above 100", async () => {
        const { session, layer } = await degreeSetting("By position");
        const count = page.getByRole("textbox", { name: "Degree: how many", exact: true });
        await userEvent.click(count);
        await userEvent.keyboard("{Control>}a{/Control}2{Enter}");
        await waitFor(() => {
            assert.strictEqual(firstStep(session, layer.id)?.mode, "top");
            assert.include(JSON.stringify(firstStep(session, layer.id)?.rule), '"top":2');
        });
        await panelsCaughtUp(session);

        await userEvent.click(page.getByRole("combobox", { name: "Degree: which end", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "Bottom", exact: true }));
        await waitFor(() => {
            assert.strictEqual(firstStep(session, layer.id)?.mode, "top low", "it counts from the bottom");
        });
        await panelsCaughtUp(session);

        await userEvent.click(page.getByRole("combobox", { name: "Degree: count or percent", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "% of nodes", exact: true }));
        await screen.findByRole("textbox", { name: "Degree: what percent" });
        await waitFor(() => {
            assert.strictEqual(firstStep(session, layer.id)?.mode, "top low percent");
        });
        await panelsCaughtUp(session);

        await userEvent.click(page.getByRole("textbox", { name: "Degree: what percent", exact: true }));
        await userEvent.keyboard("{Control>}a{/Control}150{Enter}");
        const alert = await screen.findByRole("alert");
        assert.include(alert.textContent ?? "", "Type a percent above 0, up to 100.");
        assert.notInclude(JSON.stringify(firstStep(session, layer.id)?.rule), '"percentile":150', "nothing is written");

        await userEvent.click(page.getByRole("textbox", { name: "Degree: what percent", exact: true }));
        await userEvent.keyboard("{Control>}a{/Control}50{Enter}");
        await waitFor(() => {
            assert.include(
                JSON.stringify(firstStep(session, layer.id)?.rule),
                '"percentile":50',
                "a percent is a percentile",
            );
            assert.isNull(screen.queryByRole("alert"), "the refusal goes");
        });
    });
});
