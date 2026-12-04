/**
 * The Style tab's property rows on the REAL graphty-element, driven by real input: a row keeps its
 * width when it is focused and typed into (reserved vary and minus columns); a color shows its
 * whole hex; the vary glyph is drawn at rest on every row that can vary and "=" opens it; every
 * layer shows its Which picker; one minus per row (no reset "x"); a locked layer's controls stay in
 * the Tab order, each aria-disabled with the reason; no two controls of a both-kinds layer share a
 * name; Undo after a removal names it.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import axe from "axe-core";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import lesMiserables from "../../../../public/samples/les-miserables.gml?raw";
import { withoutFeatures } from "../../../test/features";
import { panelsCaughtUp, render, screen, waitFor, within } from "../../../test/test-utils";
import { historyTip } from "../../frame/historyWords";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { showKind } from "./kindTab";

// These tests drive the Style panel the app shows with file styles off; the panel by part of the
// drawing, which replaces the node tab with them on, is tested in PartsPanel.real-element.test.tsx.
withoutFeatures(["file-styles"]);

/** The scene's run rows, by the name the tree draws for each. */
interface Scene {
    readonly session: GraphSession;
    readonly runs: Readonly<Record<"degree" | "louvain" | "edge-betweenness" | "shortest-path", string>>;
}

/**
 * Les Miserables with the starting rows, a "Key people" layer that sets only a color, and four
 * runs (Degree, Edge betweenness, Louvain, a route), as the review stories build it.
 * @returns the scene.
 */
async function openScene(): Promise<Scene> {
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
    await session.config.set({ startingRows: true, editableBase: true });
    const idOf = (name: string): string => String(session.data.nodes().find((n) => n.name === name)?.id);
    await session.styles.add({
        name: "Key people",
        target: "node",
        selector: { match: "ids", nodes: ["Valjean", "Javert"].map(idOf) },
        set: { "node.color": "#E8590C" },
    });
    const run = async (algorithm: keyof Scene["runs"], params: Record<string, unknown> = {}): Promise<string> => {
        const { runId } = await session.runs.start(algorithm, params);
        await session.styles.settled();
        const layer = session.runs
            .bindings(runId)
            .map((id) => session.styles.get(id))
            .find((l) => l !== undefined);
        if (layer === undefined) {
            throw new Error(`${algorithm} painted no layer`);
        }
        return layer.name;
    };
    const degree = await run("degree");
    const betweenness = await run("edge-betweenness");
    const louvain = await run("louvain");
    const route = await run("shortest-path", { source: idOf("Myriel"), target: idOf("Marius") });
    await session.styles.settled();
    return { session, runs: { degree, louvain, "edge-betweenness": betweenness, "shortest-path": route } };
}

/**
 * Opens a tree row's Style tab by a click on the row, and on the Style tab when it opened on Values.
 * @param name - the row's visible name.
 * @returns the Style tab.
 */
async function openStyle(name: string): Promise<HTMLElement> {
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: new RegExp(`^${escaped}, `) }));
    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    const style = await within(inspector).findByRole("tab", { name: "Style" });
    if (style.getAttribute("aria-selected") !== "true") {
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Style", exact: true }));
    }
    return screen.findByTestId("style-tab");
}

/**
 * A field's box by its channel.
 * @param tab - the Style tab.
 * @param channel - the channel.
 * @returns the field.
 */
function field(tab: HTMLElement, channel: string): HTMLElement {
    const found = tab.querySelector<HTMLElement>(`.ws-row[data-line="${channel}"]`);
    if (found === null) {
        throw new Error(`no ${channel} field`);
    }
    return found;
}

/**
 * A control's box as a comparable string.
 * @param element - the control.
 * @returns "x y width height".
 */
function box(element: Element): string {
    const r = element.getBoundingClientRect();
    return [r.x, r.y, r.width, r.height].map((n) => n.toFixed(1)).join(" ");
}

describe("the Style tab's property rows", () => {
    /**
     * Adds a property to the open Style tab from its section's "+".
     * @param tab - the Style tab.
     * @param section - the "+"'s name.
     * @param item - the property's name in the menu.
     */
    async function add(tab: HTMLElement, section: string, item: string): Promise<void> {
        await userEvent.click(page.elementLocator(tab).getByRole("button", { name: section, exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: item, exact: true }));
    }

    it("keeps Size's width when it is focused and typed into, and Undo names the removal", async () => {
        const { session } = await openScene();
        const tab = await openStyle("Key people");
        await add(tab, "Add to node shape", "Size");
        await waitFor(() => {
            field(tab, "node.size");
        });
        const sizeBox = (): string => box(field(tab, "node.size").querySelector(".ws-field-control") ?? tab);
        const rest = sizeBox();
        const size = page
            .elementLocator(field(tab, "node.size"))
            .getByRole("spinbutton", { name: "Node size", exact: true });
        await userEvent.click(size);
        assert.equal(sizeBox(), rest, "focus does not move the field");
        await userEvent.keyboard("3{Enter}");
        assert.equal(sizeBox(), rest, "typed: the same width");
        // The line just added reads as set once the panel redraws after the frame that shows the 3
        // (`afterFrame`): a minus clicked before then takes away a line not written yet.
        await waitFor(() => {
            assert.isTrue(
                session.styles.list().some((layer) => layer.name === "Key people" && layer.set?.["node.size"] === 3),
            );
        });
        await panelsCaughtUp(session);

        await userEvent.click(page.elementLocator(tab).getByRole("button", { name: "Remove node size", exact: true }));
        await waitFor(() => {
            assert.isNull(tab.querySelector('.ws-row[data-line="node.size"]'));
        });
        assert.equal(historyTip(session, true), "Undo removing node size from Key people");
    });

    it("names the Everything row in Undo after a removal, and keeps the row", async () => {
        const { session } = await openScene();
        const tab = await openStyle("Everything");
        field(tab, "node.color");
        await userEvent.click(page.elementLocator(tab).getByRole("button", { name: "Remove node color", exact: true }));
        await waitFor(() => {
            assert.isNull(tab.querySelector('.ws-row[data-line="node.color"]'));
        });
        // Every layer is named by its row, the Everything row like any other (issue #6973).
        assert.equal(historyTip(session, true), "Undo removing node color from Everything");
        const tree = screen.getByRole("tree", { name: "Style layers" });
        assert.isNotNull(within(tree).queryByRole("treeitem", { name: /^Everything, / }), "the row stays");
    });

    it("draws the vary glyph at rest on Shape, Color, Size, Width and Glow, and '=' in Size opens it", async () => {
        const { runs } = await openScene();
        let tab = await openStyle("Key people");
        await add(tab, "Add to node shape", "Glow");
        await add(tab, "Add to node shape", "Shape");
        await add(tab, "Add to node shape", "Size");
        await waitFor(() => {
            field(tab, "node.glow");
            field(tab, "node.shape");
            field(tab, "node.size");
        });
        const atRest = (scope: HTMLElement, name: string): void => {
            const button = within(scope).getByRole("button", { name });
            assert.isTrue(button.checkVisibility({ visibilityProperty: true }), `${name} is drawn at rest`);
        };
        for (const name of [
            "Node glow by attribute",
            "Node shape by attribute",
            "Node color by attribute",
            "Node size by attribute",
        ]) {
            atRest(tab, name);
        }

        await userEvent.click(
            page.elementLocator(field(tab, "node.size")).getByRole("spinbutton", { name: "Node size", exact: true }),
        );
        await userEvent.keyboard("=");
        await screen.findByRole("dialog", { name: "Node size by attribute" });
        await userEvent.keyboard("{Escape}");

        tab = await openStyle(runs["shortest-path"]);
        await showKind("edge");
        atRest(tab, "Edge width by attribute");
        atRest(tab, "Edge color by attribute");
    });

    it("holds the element's base look in Everything, and no head on an undirected graph's edges", async () => {
        await openScene();
        const tab = await openStyle("Everything");
        field(tab, "node.color");
        await showKind("edge");
        field(tab, "edge.color");
        field(tab, "edge.width");
        assert.isNull(tab.querySelector('.ws-row[data-line="edge.arrowHead"]'), "no head is set");
    });

    it("draws every property's whole name", async () => {
        const { runs } = await openScene();
        for (const name of ["Everything", "Key people", runs["shortest-path"]]) {
            const tab = await openStyle(name);
            for (const word of tab.querySelectorAll<HTMLElement>(".ws-field-name")) {
                assert.isAtMost(word.scrollWidth, word.clientWidth, `${name}: "${word.textContent ?? ""}" is whole`);
            }
        }
    });

    it("gives a varied field no second line, and says the scale it is read on in its pill's description", async () => {
        const { session, runs } = await openScene();
        const louvain = await openStyle(runs.louvain);
        // Only the pill: its groups and notes are in its tooltip and description (#8739).
        await within(louvain).findByRole("button", { name: /^Node color: / });
        assert.isNull(louvain.querySelector("[data-varied-line]"), "no line under the pill");

        const degree = session.styles.list().find((l) => l.name === runs.degree);
        const bound = Object.entries(degree?.encode ?? {}).find(([, b]) => "by" in b);
        assert.isDefined(degree);
        assert.isDefined(bound);
        await session.styles.update(degree.id, {
            encode: { ...degree.encode, [bound[0]]: { ...bound[1], scale: "log" } },
        });
        await session.styles.settled();
        const tab = await openStyle(runs.degree);
        await waitFor(() => {
            const pill = within(tab).getAllByRole("button", { name: /^Node (color|size): / })[0];
            const described = document.getElementById(pill.getAttribute("aria-describedby") ?? "");
            assert.include(described?.textContent, "Logarithmic scale");
        });
    });

    it("shows the Which picker on every layer, run or not, and draws no reset 'x' in the fields", async () => {
        const { runs } = await openScene();
        for (const name of ["Everything", runs.degree, runs.louvain, runs["edge-betweenness"], runs["shortest-path"]]) {
            const tab = await openStyle(name);
            await within(tab).findByTestId("which-picker");
            if (name === runs.degree) {
                // A varied value says which property it is before what it reads.
                await within(tab).findByRole("button", { name: /^Node (color|size): \w/ });
            }
            assert.lengthOf(
                tab.querySelectorAll('.ws-row [data-testid$="-reset"]'),
                0,
                `${name}: Clear is the row-end minus only`,
            );
        }
    });

    it("shows the route's whole edge hex beside its width, and no two of its controls share a name", async () => {
        const { runs } = await openScene();
        const tab = await openStyle(runs["shortest-path"]);
        await showKind("edge");
        const hex = field(tab, "edge.color").querySelector<HTMLInputElement>('input[aria-label^="Edge color"]');
        assert.isNotNull(hex);
        if (hex !== null) {
            const shown = hex.value === "" ? hex.placeholder : hex.value;
            assert.match(shown, /^#?[0-9A-F]{6}$/i, "a six-digit hex");
            // The box scrolls nothing out of sight: the whole value shows.
            assert.isAtMost(hex.scrollWidth, hex.clientWidth, `"${shown}" is not clipped`);
        }

        axe.setup(document);
        try {
            const names = [...tab.querySelectorAll<HTMLElement>("input:not([type=hidden]), button, [role=combobox]")]
                .filter((control) => control.checkVisibility() && control.tabIndex >= 0)
                .map((control) => axe.commons.text.accessibleText(control));
            assert.isAbove(names.length, 10, "the names were read");
            assert.notInclude(names, "", "every control has a name");
            const repeated = names.filter((name, i) => names.indexOf(name) !== i);
            assert.deepEqual(repeated, [], "every control's name is its own");
        } finally {
            axe.teardown();
        }
    });

    it("keeps a locked layer's controls in the Tab order, each aria-disabled and described by the reason", async () => {
        const { session } = await openScene();
        await openStyle("Key people");
        const tree = screen.getByRole("tree", { name: "Style layers" });
        const keyRow = within(tree).getByRole("treeitem", { name: /^Key people, / });
        await userEvent.hover(page.elementLocator(tree).getByRole("treeitem", { name: /^Key people, / }));
        await userEvent.click(
            page.elementLocator(keyRow).getByRole("button", { name: "Lock Key people", exact: true }),
        );
        await screen.findByText("This layer is locked");
        const before = JSON.stringify(session.styles.list());

        // A click on a locked control is stopped before it can focus anything, so the walk starts
        // from the inspector's Style tab, just before the panel.
        const inspector = screen.getByRole("complementary", { name: "Inspector" });
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Style", exact: true }));
        let reached: HTMLElement | null = null;
        for (let i = 0; i < 4 && reached === null; i++) {
            await userEvent.keyboard("{Tab}");
            const active = document.activeElement as HTMLElement | null;
            reached = active !== null && screen.getByTestId("style-tab").contains(active) ? active : null;
        }
        assert.isNotNull(reached, "Tab reaches a control of the locked layer");
        const controls = [
            ...screen.getByTestId("style-tab").querySelectorAll<HTMLElement>("input:not([type=hidden]), button"),
        ];
        for (const control of controls) {
            assert.equal(control.getAttribute("aria-disabled"), "true", control.outerHTML.slice(0, 80));
            const described = (control.getAttribute("aria-describedby") ?? "")
                .split(" ")
                .map((id) => document.getElementById(id)?.textContent ?? "")
                .join(" ");
            assert.include(described, "This layer is locked");
        }
        await userEvent.keyboard("7{Enter}");
        assert.equal(JSON.stringify(session.styles.list()), before, "a locked layer takes no edit");
    });
});
