/**
 * Style panel v2's mark budget on the REAL graphty-element (design/ui/style-panel-v2/design.md,
 * section 3 and acceptance checks 4 and 10): the default Everything node tab draws at most 26 hit
 * targets and at most one caret a section (Shape two: its list and its Kind), an empty layer at most 8, the
 * minus is the far-right slot on every set line, and hovering a row draws nothing new on the graph (design 2.4:
 * hover keeps today's highlight).
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { screen, waitFor } from "../../../test/test-utils";
import { openProject, openStyle } from "./v2Harness";

/**
 * The panel's sections, below the Find a setting box.
 * @param tab - the Style tab.
 * @returns the sections.
 */
function sectionsIn(tab: HTMLElement): HTMLElement[] {
    return [...tab.querySelectorAll<HTMLElement>("[data-style-panel-v2] [data-section]")];
}

/**
 * A select's caret: a field that opens a list of choices (a select, or today's value list).
 * @param root - where to look.
 * @returns the carets.
 */
function caretsIn(root: HTMLElement): Element[] {
    return [...root.querySelectorAll('[role="combobox"], [data-value-listbox], select')];
}

/**
 * Every hit target of the sections (design 3): buttons ("+", settings, minus, swatches, toggles and
 * segments) and carets. A plain number or text field is no mark.
 * @param tab - the Style tab.
 * @returns how many.
 */
function marksIn(tab: HTMLElement): number {
    return sectionsIn(tab).reduce(
        (sum, section) =>
            sum +
            new Set([
                ...section.querySelectorAll('button, [role="button"], [role="radio"], input[type="checkbox"]'),
                ...caretsIn(section),
            ]).size,
        0,
    );
}

describe("Style panel v2's budget", () => {
    withFeatures([]);

    it("the default Everything node tab stays within 26 marks and one caret a section", async () => {
        const { session } = await openProject();
        await session.config.set({ startingRows: true, hideUnpainted: true });
        // A new project's look names no built-in shape (graphty-element 6a14f69ed0): Everything is given the basic
        // shape a reader picks first, so its Shape line is drawn.
        const everything = session.styles
            .list()
            .find((layer) => layer.name === "Everything" && layer.target === "node");
        assert.isDefined(everything);
        await session.styles.update(everything?.id ?? "", { set: { ...everything?.set, "node.shape": "sphere" } });
        await session.styles.settled();
        const tab = await openStyle("Everything");
        await waitFor(() => {
            assert.isAbove(sectionsIn(tab).length, 0);
            assert.isNotNull(tab.querySelector('[data-section="node-shape"] .ws-row[data-line="node.shape"]'));
        });
        const marks = marksIn(tab);
        assert.isAtMost(marks, 26, `the Everything node tab draws ${String(marks)} marks`);
        // A basic shape has no settings pop-over (owner, 2026-11-23): its drop-down is its one control, for a basic
        // shape, a model or a shader (StylePanelV2InputRules), so Shape draws one caret, as every other section.
        const shape = tab.querySelector<HTMLElement>('[data-section="node-shape"]');
        assert.lengthOf(shape === null ? [] : caretsIn(shape), 1, "the shape list is Shape's one caret");
        for (const section of sectionsIn(tab).filter((each) => each !== shape)) {
            assert.isAtMost(caretsIn(section).length, 1, `${String(section.dataset.section)} has one caret at most`);
        }
    });

    it("an empty layer draws its 4 sections (Shape, Fill, Text, Effects) and at most 8 marks (ia-design 2)", async () => {
        const { session } = await openProject();
        await session.styles.add({ name: "Blank", target: "node", selector: { match: "everything" }, set: {} });
        await session.styles.settled();
        const tab = await openStyle("Blank");
        await waitFor(() => {
            assert.lengthOf(sectionsIn(tab), 4);
        });
        assert.isAtMost(marksIn(tab), 8);
    });

    it("the minus is the far-right slot of every set line, after its '...' or by-data link (design \"Input rules\")", async () => {
        const { session, id } = await openProject();
        await session.styles.update(id, {
            set: { "node.color": "#E8590C", "node.shape": "star", "node.size": 2, "node.borderColor": "#111111" },
        });
        await session.styles.settled();
        const tab = await openStyle("Key people");
        const lines = await waitFor(() => {
            const found = [...tab.querySelectorAll<HTMLElement>("[data-style-panel-v2] .ws-row[data-set]")];
            assert.isAtLeast(found.length, 4);
            return found;
        });
        for (const line of lines) {
            const buttons = [...line.querySelectorAll<HTMLElement>("button")];
            // A line ends [link or ...] [-] (design "Input rules"): its minus is right-most.
            const last = buttons.at(-1);
            assert.match(
                last?.getAttribute("aria-label") ?? "",
                /^Remove /,
                `${String(line.dataset.line)} ends in its minus`,
            );
            const edge = (last?.getBoundingClientRect().right ?? 0) + 1;
            const beyond = [...line.querySelectorAll("*")]
                // a box holding the minus (the field around the whole line) is not right of it
                .filter(
                    (each) =>
                        last?.contains(each) !== true &&
                        !each.contains(last ?? null) &&
                        each.getBoundingClientRect().right > edge,
                )
                .map((each) => `${each.tagName.toLowerCase()}.${each.getAttribute("class") ?? ""}`);
            assert.deepEqual(beyond, [], `${String(line.dataset.line)}: nothing sits right of the minus`);
        }
    });

    it("hovering a row writes nothing and adds no layer", async () => {
        const { session, id } = await openProject();
        const tab = await openStyle("Key people");
        const before = JSON.stringify(session.styles.list());
        const steps = session.history.position;
        const row = await waitFor(() => {
            const found = tab.querySelector<HTMLElement>('[data-style-panel-v2] [data-thing="fill"]');
            assert.isNotNull(found);
            return found;
        });
        await userEvent.hover(row);
        await userEvent.hover(page.elementLocator(row).getByRole("button").nth(0));
        await userEvent.unhover(row);
        await session.styles.settled();
        assert.equal(JSON.stringify(session.styles.list()), before);
        assert.equal(session.history.position, steps);
        assert.equal(session.styles.get(id)?.set?.["node.color"], "#E8590C");
        assert.isNull(screen.queryByRole("dialog"));
    });
});
