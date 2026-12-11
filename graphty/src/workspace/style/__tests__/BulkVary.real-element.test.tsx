/**
 * Vary by data on several layers, on the REAL graphty-element with real clicks and keys: on the
 * Louvain folder, Fill > Vary > the run's group opens the binding popover one layer gets, and
 * closing it writes the binding into each layer as its own rule, one undo step; Shape's Vary then
 * binds to the same field with no list to pick from; on
 * a folder of layers that share no field's value, Vary stays on because it offers Layer.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import lesMiserables from "../../../../public/samples/les-miserables.gml?raw";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/**
 * Les Miserables with Louvain's groups as layers in a "Louvain" folder.
 * @returns The session and the group layers, largest first.
 */
async function openScene(): Promise<{ session: GraphSession; groups: string[] }> {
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
    await session.data.import({ type: "gml", name: "les-miserables.gml", config: { data: lesMiserables } });
    await session.config.set({ startingRows: true, hideUnpainted: true, runPlacement: "top" });
    await session.runs.start("louvain", {}, { seed: 1, style: { groups: "layers", name: "Louvain" } });
    await session.styles.settled();
    const folder = session.styles.tree().find((row) => row.name === "Louvain");
    return { session, groups: [...(folder?.children ?? [])].reverse().map((row) => row.id) };
}

/**
 * Select a row of the style tree by clicking it.
 * @param name - The row's name.
 */
async function clickRow(name: string): Promise<void> {
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: new RegExp(`^${name}, `) }));
}

/**
 * A property row of the Style tab.
 * @param channel - The channel.
 * @returns The row.
 */
async function line(channel: string): Promise<HTMLElement> {
    const tab = await screen.findByTestId("style-tab");
    return waitFor(() => {
        const found = tab.querySelector<HTMLElement>(`.ws-row[data-line="${channel}"]`);
        assert.isNotNull(found);
        return found;
    });
}

/**
 * Opens Fill's popover on the selected folder and picks the run's group as its source.
 * @returns The binding popover held for the folder's layers.
 */
async function colorByGroup(): Promise<HTMLElement> {
    const fill = await line("node.color");
    await userEvent.click(page.elementLocator(fill).getByRole("button", { name: /^Node color: from each layer, / }));
    const byLayer = await screen.findByRole("dialog", { name: "Color from each layer" });
    await userEvent.click(page.elementLocator(byLayer).getByRole("button", { name: "Change source", exact: true }));
    await userEvent.click(page.getByRole("option", { name: /group|community|louvain/i }).nth(0));
    return screen.findByRole("dialog", { name: /^Color by / });
}

describe("vary by data on several layers", () => {
    it("copies Fill by the run's group into each group layer as it is picked, one Undo; Shape the same", async () => {
        const { session, groups } = await openScene();
        const before = groups.map((id) => session.styles.get(id)?.set?.["node.color"]);
        await clickRow("Louvain");

        // Each group layer holds its own color: the pill opens by Layer, and Change source picks the group.
        // The binding popover a single layer gets, holding the binding until it closes.
        const popover = await colorByGroup();
        await within(popover).findByRole("group", { name: "Color binding" });
        // The source picked is written at once, so the drawing shows it while the popover is open.
        await waitFor(() => {
            assert.isTrue(
                groups.every((id) => session.styles.get(id)?.encode?.["node.color"] !== undefined),
                "written while it is open",
            );
        });
        await userEvent.keyboard("{Escape}");

        await waitFor(() => {
            for (const id of groups) {
                const binding = session.styles.get(id)?.encode?.["node.color"];
                assert.isTrue(binding !== undefined && "by" in binding, "each layer holds its own rule");
            }
        });
        await session.styles.settled();
        // Each community paints its own color: as many colors among the nodes as group layers.
        const colors = new Set(
            session.data.nodes().map((node) => session.styles.explain({ node: node.id }).merged["node.color"]?.hex),
        );
        assert.strictEqual(colors.size, groups.length);
        assert.lengthOf(
            // The group layers' blocks: a Ghost row (the timeline experiment on) paints a color of its own.
            session.styles.legend().filter((block) => block.channel === "node.color" && groups.includes(block.layerId)),
            1,
            "the key shows one block",
        );

        await userEvent.keyboard("{Control>}z{/Control}");
        await waitFor(() => {
            assert.deepEqual(
                groups.map((id) => session.styles.get(id)?.set?.["node.color"]),
                before,
                "one undo restores every layer's color",
            );
        });

        // Shape: "+" adds it to every layer, then Vary copies a shape rule into each.
        const tab = await screen.findByTestId("style-tab");
        await userEvent.click(page.elementLocator(tab).getByRole("button", { name: "Add to node shape", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Shape", exact: true }));
        const shape = await line("node.shape");
        await userEvent.hover(shape);
        await userEvent.click(
            page.elementLocator(shape).getByRole("button", { name: "Node shape by attribute", exact: true }),
        );
        // The group picked for Fill is remembered for these layers: Vary binds Shape to it at once.
        await screen.findByRole("dialog", { name: /^Shape by / });
        assert.isNull(screen.queryByRole("option", { name: /group|community|louvain/i }), "no list to pick from");
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            for (const id of groups) {
                const binding = session.styles.get(id)?.encode?.["node.shape"];
                assert.isTrue(binding !== undefined && "by" in binding, "each layer holds its own shape rule");
            }
        });
    });

    it("hides, renames and selects a group of the binding it holds for several layers", async () => {
        const { session, groups } = await openScene();
        await clickRow("Louvain");
        const popover = await colorByGroup();
        const grid = await within(popover).findByRole("grid", { name: /groups$/ });
        const firstRow = (): HTMLElement =>
            within(grid)
                .getAllByRole("row")
                .filter((row) => row.querySelector("[role=gridcell]") !== null)[0];
        const key = firstRow().querySelector("[data-group-row]")?.getAttribute("data-group-row") ?? "";
        const name = firstRow().querySelector("[data-group-name]")?.firstChild?.textContent ?? "";
        const path = (): string | undefined => {
            const binding = session.styles.get(groups[0])?.encode?.["node.color"];
            return binding !== undefined && "by" in binding ? binding.by : undefined;
        };

        // F2 renames the group: its value's label, read by every layer.
        firstRow().querySelector<HTMLElement>("[role=gridcell]")?.focus();
        await userEvent.keyboard("{F2}");
        const box = (): Locator =>
            page.elementLocator(popover).getByRole("textbox", { name: new RegExp(`^Name of .*${name}$`) });
        await userEvent.clear(box());
        await userEvent.type(box(), "Barricade{Enter}");
        await waitFor(() => {
            assert.strictEqual(session.data.valueLabels(path() ?? "").get(key), "Barricade");
        });

        // The eye hides the group in the binding held; closing writes it into each layer.
        await userEvent.click(page.elementLocator(firstRow()).getByRole("button", { name: /^Hide / }));

        // Select these: the group's nodes, from the row's menu.
        await userEvent.click(page.elementLocator(firstRow()).getByRole("button", { name: / actions$/ }));
        await userEvent.click(page.getByRole("menuitem", { name: /^Select these / }));
        await waitFor(() => {
            assert.isAbove(session.selection.nodes.length, 0, "the group's nodes are selected");
        });
        if (popover.isConnected) {
            await userEvent.keyboard("{Escape}");
        }
        await waitFor(() => {
            for (const id of groups) {
                const binding = session.styles.get(id)?.encode?.["node.color"];
                const hidden = binding !== undefined && "by" in binding ? (binding.hidden ?? []) : [];
                assert.include(hidden.map(String), key, "each layer hides the group");
            }
        });
    });

    it("stays on for layers that share no field's value, offering Layer", async () => {
        const { session } = await openScene();
        const idOf = (name: string): string => String(session.data.nodes().find((n) => n.name === name)?.id);
        const folder = await session.styles.addFolder("Story highlights");
        for (const [name, nodes] of [
            ["Heroes", ["Valjean", "Cosette"]],
            ["Law", ["Javert", "Champmathieu"]],
        ] as const) {
            const layer = await session.styles.add({
                name,
                target: "node",
                selector: { match: "ids", nodes: nodes.map(idOf) },
                set: { "node.color": name === "Law" ? "#0072B2" : "#D55E00" },
            });
            await session.styles.moveRow(layer.id, { parent: folder.id });
        }
        await session.styles.settled();
        await clickRow("Story highlights");

        const fill = await line("node.color");
        // Each layer on its own color: the field reads from each layer.
        within(fill).getByRole("button", { name: /^Node color: from each layer, 2 layers/ });
        // "One value for all" (the field's detach, on its line in the Fill row's "..." settings), then a typed Fill
        // writes to both.
        await userEvent.click(page.elementLocator(fill).getByRole("button", { name: /^Node fill settings/ }));
        const settings = await waitFor(() => {
            const found = document.querySelector<HTMLElement>('[data-thing-popover] .ws-row[data-line="node.color"]');
            assert.isNotNull(found, "the Fill settings' color line");
            return found;
        });
        await userEvent.hover(settings);
        await userEvent.click(
            page
                .elementLocator(settings)
                .getByRole("button", { name: "Give all 2 layers one node color", exact: true }),
        );
        const typed = await waitFor(() => {
            const found = document.querySelector<HTMLElement>('[data-thing-popover] .ws-row[data-line="node.color"]');
            assert.isNotNull(found, "the Fill settings' color line");
            assert.isNotNull(found.querySelector('input[aria-label^="Node color"]'), "a color to type");
            return found;
        });
        await userEvent.click(page.elementLocator(typed).getByRole("textbox", { name: /^Node color/ }));
        await userEvent.keyboard("009E73{Enter}");
        await waitFor(() => {
            const colors = session.styles
                .list()
                .filter((layer) => layer.name === "Heroes" || layer.name === "Law")
                .map((layer) => layer.set?.["node.color"]);
            assert.deepEqual(colors, ["#009E73", "#009E73"]);
        });
    });
});
