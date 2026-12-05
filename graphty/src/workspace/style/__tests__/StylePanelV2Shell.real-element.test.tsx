/**
 * Style panel v2's shell on the REAL graphty-element, driven by real clicks (design/ui/style-panel-v2/design.md,
 * sections 2.3 and 2.4): with the style-panel-v2 experiment on, each tab draws its six sections in two groups
 * in ia-design's order; a section of one thing adds it from its "+", a section of several opens a "+" menu in groups
 * from its "+"; a thing row's minus takes the whole thing off the layer and one Undo brings it back. Every "+"
 * list's only button is its "+": its title and bar add nothing, and a section collapses from its caret alone,
 * remembered by the reader, never by the project. With the experiment off, the panel by part of the drawing is
 * drawn as before.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { LABEL_CAP } from "@graphty/graphty-element/catalog";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { cleanup, screen, waitFor, within } from "../../../test/test-utils";
import { showKind } from "./kindTab";
import {
    layersNow,
    onlyPlusAdds,
    openGraph,
    openProject,
    openStyle,
    sectionOf,
    switchView,
    written,
} from "./v2Harness";

/**
 * Each tab's sections, "|" where the separator sits: the parts of the mark, then Effects, which holds Border
 * and Visibility (owner, 2026-11-22).
 */
const SECTION_ORDER = {
    node: ["Shape", "Fill", "Text", "|", "Effects"],
    edge: ["Line", "Arrows", "Route", "Text", "|", "Effects"],
} as const;

/**
 * Each tab's Effects "+" items, with no divider (owner, 2026-12-01): Border and Visibility first (owner, 2026-11-22),
 * every shader is the one Shader item (E668), and Finish is here, not in Fill (owner, 2026-12-01).
 */
const EFFECTS_ITEMS = {
    // Raised edge and Plate are drawn only in 2D (EFFECTS_2D_ONLY), Finish only in 3D (EFFECTS_3D_ONLY).
    node: [
        "Border",
        "Visibility",
        "Ring",
        "Shader",
        "Glow",
        "Wireframe",
        "Finish",
        "Drop shadow",
        "Raised edge",
        "Plate",
    ],
    edge: ["Visibility", "Shader", "Animation"],
} as const;

/** The Effects "+" items graphty-element draws only in 2D, hidden in 3D (design "Input rules", 2026-11-27). */
const EFFECTS_2D_ONLY: readonly string[] = ["Raised edge", "Plate"];

/** The Effects "+" items graphty-element draws only in 3D, hidden in 2D. */
const EFFECTS_3D_ONLY: readonly string[] = ["Finish"];

/**
 * The edge Line section's "+" items on a layer that sets the line's color, with no divider: every band
 * along the line is the one Outline item (C7, ia-design 2).
 */
const EDGE_LINE_ITEMS = ["Pattern", "Outline"] as const;

/**
 * A tab's section headings and its separator, top to bottom, as a reader sees them.
 * @param panel - the v2 panel.
 * @returns the headings, "|" for the separator.
 */
function sectionOrder(panel: HTMLElement): string[] {
    return [...panel.querySelectorAll('[data-section-break], [data-section] [role="heading"][aria-level="3"]')].map(
        (element) => (element.hasAttribute("data-section-break") ? "|" : element.textContent),
    );
}

/**
 * The open menu's items and dividers, top to bottom.
 * @param menu - the menu.
 * @returns the item names, "|" for a divider.
 */
function menuOrder(menu: HTMLElement): string[] {
    return [...menu.querySelectorAll('[role="menuitem"], .mantine-Menu-divider')].map((element) =>
        element.classList.contains("mantine-Menu-divider") ? "|" : element.textContent,
    );
}

describe("Style panel v2 on", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("draws each tab's sections and Effects '+' items in ia-design's order, in 2D and in 3D (E668, E675)", async () => {
        await openGraph();
        for (const view of ["2D", "3D"] as const) {
            await switchView(view);
            for (const side of ["node", "edge"] as const) {
                // Key people styles nodes and Links edges: each layer's Style tab shows its own kind.
                const tab = await openStyle(side === "node" ? "Key people" : "Links");
                await showKind(side);
                const panel = await waitFor(() => {
                    const found = tab.querySelector<HTMLElement>(`[data-style-panel-v2][data-group="${side}"]`);
                    assert.isNotNull(found);
                    return found;
                });
                assert.deepEqual(sectionOrder(panel), [...SECTION_ORDER[side]], `${view} ${side} sections`);
                assert.isNull(panel.querySelector('[data-section$="-shaders"]'), "no Shaders section");
                const effects = sectionOf(tab, `${side}-effects`);
                await userEvent.click(
                    page
                        .elementLocator(effects)
                        .getByRole("button", { name: new RegExp(`^Add to ${side} effects`), exact: true }),
                );
                assert.deepEqual(
                    menuOrder(await screen.findByRole("menu")),
                    EFFECTS_ITEMS[side].filter((item) =>
                        view === "2D" ? !EFFECTS_3D_ONLY.includes(item) : !EFFECTS_2D_ONLY.includes(item),
                    ),
                    `${view} ${side}`,
                );
                await userEvent.keyboard("{Escape}");
                if (side === "edge") {
                    const line = sectionOf(tab, "edge-line");
                    await userEvent.click(
                        page.elementLocator(line).getByRole("button", { name: /^Add to edge line/, exact: true }),
                    );
                    assert.deepEqual(
                        menuOrder(await screen.findByRole("menu")),
                        [...EDGE_LINE_ITEMS],
                        `${view} edge line`,
                    );
                    await userEvent.keyboard("{Escape}");
                }
            }
        }
    });

    it("a layer that sets no line color lists Line first in the edge Line '+', in 2D and in 3D (C7)", async () => {
        const { session } = await openGraph();
        await session.styles.add({
            name: "Bare links",
            target: "edge",
            selector: { match: "everything" },
            // a Visibility value only: nothing of the Line section's things
            set: { "edge.visible": true },
        });
        await session.styles.settled();
        for (const view of ["2D", "3D"] as const) {
            await switchView(view);
            const tab = await openStyle("Bare links");
            await showKind("edge");
            const line = sectionOf(tab, "edge-line");
            await userEvent.click(
                page.elementLocator(line).getByRole("button", { name: /^Add to edge line/, exact: true }),
            );
            assert.deepEqual(
                menuOrder(await screen.findByRole("menu")),
                ["Line", ...EDGE_LINE_ITEMS],
                `${view} edge line`,
            );
            await userEvent.keyboard("{Escape}");
        }
    });

    it("draws the node tab's sections, each with its header rule", async () => {
        await openProject();
        const tab = await openStyle("Key people");
        const panel = await waitFor(() => {
            const found = tab.querySelector<HTMLElement>("[data-style-panel-v2]");
            assert.isNotNull(found);
            return found;
        });
        const sections = SECTION_ORDER.node.filter((name) => name !== "|");
        const headings = within(panel)
            .getAllByRole("heading", { level: 3 })
            .map((heading) => heading.textContent);
        assert.deepEqual(headings, sections);
        assert.lengthOf(panel.querySelectorAll('[data-testid="control-section"]'), sections.length);
        // Fill holds the layer's color; Shape sets nothing yet, so it is the empty state.
        assert.isNull(sectionOf(tab, "node-fill").querySelector('[data-testid="control-section"][data-empty]'));
        assert.isNotNull(sectionOf(tab, "node-shape").querySelector('[data-testid="control-section"][data-empty]'));
    });

    it("Shape's '+' adds the shape, its row's minus removes it, and one Undo brings it back", async () => {
        const { session, id } = await openProject();
        const tab = await openStyle("Key people");
        const shape = sectionOf(tab, "node-shape");
        await userEvent.click(
            page.elementLocator(shape).getByRole("button", { name: "Add to node shape", exact: true }),
        );
        // Shape's "+" lists Size and Shape (ia-design 2).
        await userEvent.click(page.getByRole("menuitem", { name: "Shape", exact: true }));
        await waitFor(() => {
            assert.isString(written(session, id, "node.shape"), "Shape's start is written");
        });
        const added = written(session, id, "node.shape");
        const row = await waitFor(() => {
            const found = shape.querySelector<HTMLElement>('[data-thing="shape"]');
            assert.isNotNull(found);
            return found;
        });
        // A basic shape's row is its settings: its drop-down picks the shape (owner, 2026-11-23).
        assert.isNull(within(row).queryByRole("button", { name: "Node shape settings" }));

        await userEvent.click(page.elementLocator(row).getByRole("button", { name: "Remove node shape", exact: true }));
        await waitFor(() => {
            assert.isUndefined(written(session, id, "node.shape"));
            assert.isNull(shape.querySelector('[data-thing="shape"]'), "the row is gone");
        });
        assert.equal(written(session, id, "node.color"), "#E8590C", "the rest of the layer stays");

        await userEvent.click(page.getByRole("button", { name: /^Undo( |$)/, exact: true }));
        await waitFor(() => {
            assert.equal(written(session, id, "node.shape"), added, "one Undo restores it");
            assert.isNotNull(shape.querySelector('[data-thing="shape"]'));
        });
    });

    it("an empty section's '+' opens its menu in group order, and Ring is added from it", async () => {
        const { session, id } = await openProject();
        const tab = await openStyle("Key people");
        const effects = sectionOf(tab, "node-effects");
        const plus = effects.querySelector<HTMLElement>("[data-plus]");
        assert.isNotNull(plus, 'the section\'s "+"');
        await userEvent.click(page.elementLocator(effects).getByCss("[data-plus]").first());
        const menu = await screen.findByRole("menu");
        // Border and Visibility, then every look around the node (owner, 2026-11-22; ia-design 2, E675); in the 3D
        // view a project opens in, with Finish (owner, 2026-12-01) and without Raised edge and Plate, drawn only in 2D.
        assert.deepEqual(
            within(menu)
                .getAllByRole("menuitem")
                .map((item) => item.textContent),
            ["Border", "Visibility", "Ring", "Shader", "Glow", "Wireframe", "Finish", "Drop shadow"],
        );
        assert.lengthOf(menu.querySelectorAll(".mantine-Menu-divider"), 0, "no divider (owner, 2026-12-01)");
        await userEvent.click(page.elementLocator(menu).getByRole("menuitem", { name: "Ring", exact: true }));
        await waitFor(() => {
            assert.isDefined(written(session, id, "node.outerBorderColor"), "Ring starts with its color");
            assert.isAbove(Number(written(session, id, "node.outerBorderOffset")), 0, "and stands off the rim");
            assert.isAbove(Number(written(session, id, "node.outerBorderWidth")), 0, "with a width");
        });
        assert.isUndefined(written(session, id, "node.borderWidth"), "a ring writes no border width");
        const ring = await waitFor(() => {
            const found = effects.querySelector<HTMLElement>('[data-thing="rings"]');
            assert.isNotNull(found);
            return found;
        });
        assert.include(ring.textContent, "Ring", "the row is named, as its section does not name it");

        // Set now, the section's "+" no longer lists Ring.
        await userEvent.click(
            page.elementLocator(effects).getByRole("button", { name: "Add to node effects", exact: true }),
        );
        const again = await screen.findByRole("menu");
        assert.notInclude(
            within(again)
                .getAllByRole("menuitem")
                .map((item) => item.textContent),
            "Ring",
        );
    });

    it("Escape closes a '+' menu holding a disabled item, with focus still on its '+'", async () => {
        const { session, nodes } = await openGraph();
        // A row at graphty-element's label cap lists Label in its Text menu, but not pickable. The labels already
        // drawn come first (the main label leading), each to edit, which the cap never disables.
        const labels = Array.from({ length: LABEL_CAP }, (_, at) => ({ id: `l${String(at)}`, text: "x" }));
        await session.styles.update(nodes, {
            set: { ...session.styles.get(nodes)?.set, "node.label": "x", "node.labels": labels },
        });
        await session.styles.settled();
        const tab = await openStyle("Key people");
        const add = within(sectionOf(tab, "node-text")).getByRole("button", { name: "Add to node text" });
        await userEvent.click(
            page
                .elementLocator(sectionOf(tab, "node-text"))
                .getByRole("button", { name: "Add to node text", exact: true }),
        );
        const menu = await screen.findByRole("menu");
        const items = within(menu).getAllByRole("menuitem");
        assert.equal(items[0]?.getAttribute("aria-label"), "Edit Label", "the main label, to edit, is the first item");
        assert.notEqual(items[0]?.getAttribute("data-disabled"), "true", "editing a drawn label is never capped");
        const label = items.find(
            (item) => item.textContent === "Label" && item.getAttribute("aria-label")?.startsWith("Edit ") !== true,
        );
        assert.equal(label?.getAttribute("data-disabled"), "true", "Label, which would add one, is disabled");
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("menu"), "Escape closed the menu");
        });
        assert.strictEqual(document.activeElement, add, "focus is still on its '+'");
    });

    it("Effects' '+' Border adds the one Border, a stroke with its color and width", async () => {
        const { session, id } = await openProject();
        const tab = await openStyle("Key people");
        const effects = sectionOf(tab, "node-effects");
        await userEvent.click(
            page.elementLocator(effects).getByRole("button", { name: "Add to node effects", exact: true }),
        );
        await userEvent.click(page.getByRole("menuitem", { name: "Border", exact: true }));
        await waitFor(() => {
            assert.isDefined(written(session, id, "node.borderColor"), "a color");
            assert.isAbove(Number(written(session, id, "node.borderWidth")), 0, "and a width (E305)");
            assert.isNotNull(effects.querySelector('[data-thing="border"]'), "a Border row in Effects");
        });
    });
});

describe("Style panel v2's '+' lists", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("every '+' sits in a '+' list whose title and bar add nothing; only its '+' adds", async () => {
        const { session } = await openProject();
        const tab = await openStyle("Key people");
        const panel = await waitFor(() => {
            const found = tab.querySelector<HTMLElement>("[data-style-panel-v2]");
            assert.isNotNull(found);
            return found;
        });
        for (const plus of panel.querySelectorAll("[data-plus]")) {
            assert.isNotNull(plus.closest("[data-plus-list]"), `${plus.getAttribute("aria-label") ?? ""} is in a list`);
        }
        // Each section, set (Fill) and empty: Shape, Fill, Text and Effects.
        const sections = [...panel.querySelectorAll<HTMLElement>('[data-plus-list="section"]')];
        assert.isAtLeast(sections.length, 4);
        for (const section of sections) {
            await onlyPlusAdds(session, section, section.textContent ?? "a section");
        }

        // A pop-over's groups: a Chart, added from Fill's menu. Its sub-groups are all rare now, in its Advanced view
        // (owner's input rules), so a group holding a "+" is checked as a "+" list, and every other one too: its
        // title and bar add nothing.
        const chartFill = sectionOf(tab, "node-fill");
        await userEvent.click(
            page.elementLocator(chartFill).getByRole("button", { name: "Add to node fill", exact: true }),
        );
        await userEvent.click(page.getByRole("menuitem", { name: "Chart", exact: true }));
        await waitFor(() => {
            assert.isNotNull(chartFill.querySelector('[data-thing="chart"]'));
        });
        await userEvent.keyboard("{Escape}");
        await userEvent.click(
            page.elementLocator(chartFill).getByRole("button", { name: /^Node chart settings/, exact: true }),
        );
        const pop = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-thing-popover]");
            assert.isNotNull(found);
            return found;
        });
        for (const plus of pop.querySelectorAll("[data-plus]")) {
            assert.isNotNull(plus.closest('[data-plus-list="group"]'), "a pop-over's '+' is in a group list");
        }
        // Every group the pop-over opens with, each found again by its title as a "+" may redraw the pop-over.
        const groupTitle = (group: Element): string =>
            group.querySelector('[data-testid="control-group-label"]')?.textContent ?? "";
        // Its values are one line, opening their list beside (design "Lists in pop-overs").
        await userEvent.click(page.elementLocator(pop).getByRole("button", { name: /^Edit values/, exact: true }));
        const titles = await waitFor(() => {
            const found = [...document.querySelectorAll('[data-thing-popover] [data-plus-list="group"]')].map(
                groupTitle,
            );
            assert.isNotEmpty(found);
            return found;
        });
        assert.isNotEmpty(titles, "Chart's pop-over has groups");
        for (const title of titles) {
            const group = [
                ...document.querySelectorAll<HTMLElement>('[data-thing-popover] [data-plus-list="group"]'),
            ].find((each) => groupTitle(each) === title);
            assert.isDefined(group, `Chart's ${title} group`);
            if (group === undefined) {
                continue;
            }
            if (group.querySelector("[data-plus]") === null) {
                const before = layersNow(session);
                const label = group.querySelector<HTMLElement>('[data-testid="control-group-label"]');
                assert.isNotNull(label, `Chart's ${title} has a title`);
                await userEvent.click(
                    page.elementLocator(group).getByCss('[data-testid="control-group-label"]').first(),
                );
                assert.isNull(screen.queryByRole("menu"), `Chart's ${title}: no menu from its title`);
                assert.equal(layersNow(session), before, `Chart's ${title}: its title adds nothing`);
            } else {
                await onlyPlusAdds(session, group, `Chart's ${title}`);
            }
        }
        // Escape closes the top pop-over only: the values list beside, then the Chart's pop-over.
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.lengthOf(document.querySelectorAll("[data-thing-popover]"), 1);
        });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(document.querySelector("[data-thing-popover]"));
        });

        // A list's group: Pie opens its pop-over on its slices.
        const fill = sectionOf(tab, "node-fill");
        await userEvent.click(page.elementLocator(fill).getByRole("button", { name: "Add to node fill", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Pie", exact: true }));
        // "+" opens the data picker (design 5.1); Escape keeps the fixed slices, whose list opens beside the pop-over.
        await userEvent.keyboard("{Escape}");
        await userEvent.click(
            page.elementLocator(fill).getByRole("button", { name: /^Node pie settings/, exact: true }),
        );
        await userEvent.click(page.getByRole("button", { name: /^Edit slices/, exact: true }));
        const slices = await waitFor(() => {
            const found = [
                ...document.querySelectorAll<HTMLElement>('[data-thing-popover] [data-plus-list="group"]'),
            ].find((each) => each.querySelector('[data-testid="control-group-label"]')?.textContent === "Slices");
            assert.isDefined(found);
            return found;
        });
        if (slices !== undefined) {
            await onlyPlusAdds(session, slices, "Pie's slices");
        }
        // The slices list beside, then the Pie's pop-over.
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.lengthOf(document.querySelectorAll("[data-thing-popover]"), 1);
        });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(document.querySelector("[data-thing-popover]"));
        });
    });

    it("the edge tab's sections are '+' lists too: only each '+' adds", async () => {
        const { session } = await openProject();
        await session.styles.add({
            name: "Links",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.color": "#1971C2" },
        });
        await session.styles.settled();
        const tab = await openStyle("Links");
        await showKind("edge");
        const sections = await waitFor(() => {
            const found = [...tab.querySelectorAll<HTMLElement>('[data-section^="edge-"] [data-plus-list="section"]')];
            assert.isNotEmpty(found, "the edge tab draws its sections");
            return found;
        });
        for (const section of sections) {
            await onlyPlusAdds(session, section, section.textContent ?? "an edge section");
        }
    });

    it("a section collapses from its caret only, and the reader's choice outlives a remount and a layer switch", async () => {
        const key = "graphty.styleSectionCollapsed.v1:node:fill";
        try {
            const { session } = await openProject();
            const tab = await openStyle("Key people");
            const fill = sectionOf(tab, "node-fill");
            const toggle = await waitFor(() => {
                const found = fill.querySelector<HTMLElement>('[data-testid="control-section-toggle"]');
                assert.isNotNull(found);
                return found;
            });
            const rows = (): HTMLElement | null =>
                fill.querySelector<HTMLElement>('[data-testid="control-section-content"]');
            const before = layersNow(session);
            await userEvent.click(page.elementLocator(toggle).getByText("Fill", { exact: true }));
            assert.isFalse(rows()?.hidden, "clicking the title does not collapse");
            const caret = toggle.querySelector<HTMLElement>('[data-testid="control-section-chevron-slot"]');
            assert.isNotNull(caret);
            await userEvent.click(
                page.elementLocator(toggle).getByCss('[data-testid="control-section-chevron-slot"]').first(),
            );
            await waitFor(() => {
                assert.isTrue(rows()?.hidden, "the caret collapses");
            });
            assert.equal(layersNow(session), before, "collapsing writes nothing to the project");
            assert.equal(localStorage.getItem(key), "collapsed", "kept as the reader's own");
            const { text } = await session.project.save({ markSaved: false });
            assert.notInclude(text, "styleSectionCollapsed", "the saved project holds no collapse");
            assert.notInclude(text, "collapsed", "the saved project holds no collapse");

            // The workspace mounted again: still collapsed.
            cleanup();
            const again = await openProject();
            const reopened = sectionOf(await openStyle("Key people"), "node-fill");
            await waitFor(() => {
                const content = reopened.querySelector<HTMLElement>('[data-testid="control-section-content"]');
                assert.isTrue(content?.hidden, "still collapsed after the workspace mounts again");
            });

            // Another layer: still collapsed.
            await again.session.styles.add({
                name: "Others",
                target: "node",
                selector: { match: "everything" },
                set: { "node.color": "#228BE6" },
            });
            const others = await openStyle("Others");
            await waitFor(() => {
                const content = sectionOf(others, "node-fill").querySelector<HTMLElement>(
                    '[data-testid="control-section-content"]',
                );
                assert.isTrue(content?.hidden, "still collapsed on another layer");
            });
        } finally {
            localStorage.removeItem(key);
        }
    });

    it("a collapsed section's '+' opens it", async () => {
        const key = "graphty.styleSectionCollapsed.v1:node:fill";
        localStorage.setItem(key, "collapsed");
        try {
            await openProject();
            const tab = await openStyle("Key people");
            const fill = sectionOf(tab, "node-fill");
            const content = await waitFor(() => {
                const found = fill.querySelector<HTMLElement>('[data-testid="control-section-content"]');
                assert.isNotNull(found);
                return found;
            });
            assert.isTrue(content.hidden, "collapsed as the reader left it");
            await userEvent.click(
                page.elementLocator(fill).getByRole("button", { name: "Add to node fill", exact: true }),
            );
            await waitFor(() => {
                assert.isFalse(content.hidden, "its '+' opens it");
            });
            await userEvent.keyboard("{Escape}");
        } finally {
            localStorage.removeItem(key);
        }
    });
});

describe("Style panel v2 off", () => {
    withFeatures(["file-styles"]);

    it("draws the panel by part of the drawing, and none of v2", async () => {
        await openProject();
        const tab = await openStyle("Key people");
        await waitFor(() => {
            assert.isNotNull(tab.querySelector("[data-style-parts]"));
        });
        assert.isNull(tab.querySelector("[data-style-panel-v2]"));
        assert.isNull(tab.querySelector("[data-thing]"));
    });
});
