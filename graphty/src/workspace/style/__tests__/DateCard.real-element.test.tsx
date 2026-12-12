/**
 * The date condition card on the REAL graphty-element, driven by real clicks and keys: a column
 * graphty-element says measures time is listed with the calendar glyph, its card offers Before,
 * After and Between, and "2005" typed in Before writes the element's range leaf read as time,
 * counting while the reader types. The same card in the Data place's Filters and in a Style layer's
 * Which nodes.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession, RuleTree } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { siteFeatures } from "../../../test/siteFeatures";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { GRAPH_FILE_GML } from "../../data-place/fixtures";
import { REGISTRATIONS } from "../../registrations";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

// Every experiment stays off here.
withFeatures([]);

/**
 * Starts a new step, its value picker open: an empty None selection's Condition row; else, with
 * the workspace closed, Edit (a selection with no step opens on its new step's pane); then the
 * new step's Value field, or the selected row's pane button And... (spec 3.0, 3.2).
 * @param scope - where to look.
 */
async function startCondition(scope?: HTMLElement): Promise<void> {
    const where = scope ?? document.querySelector<HTMLElement>(".sel-ws") ?? document.body;
    const row = within(where).queryByRole("treeitem", { name: /^(And|Add)\.\.\.$/ });
    if (row !== null) {
        await userEvent.click(page.elementLocator(where).getByRole("treeitem", { name: /^(And|Add)\.\.\.$/ }));
        return;
    }
    if (document.querySelector(".sel-ws") === null) {
        await userEvent.click(
            within(where).getAllByRole("button", { name: /^(Edit |Select (nodes|edges)\.\.\.)/ })[0] ?? document.body,
        );
    }
    const control = await waitFor(() => {
        const ws = document.querySelector<HTMLElement>(".sel-ws");
        assert.isNotNull(ws, "the workspace is open");
        const found =
            within(ws ?? document.body).queryByRole("button", { name: "Value" }) ??
            within(ws ?? document.body).queryByRole("button", { name: /^(And|Add)\.\.\.$/ });
        assert.isNotNull(found, "a new step's Value field or And...");
        return found;
    });
    await userEvent.click(control);
}

/** Install dates for the small graph's nodes, in node order: three before 2005. */
const INSTALLED = ["1998-05-12", "2003-07-01", "2004-12-31", "2005-01-01", "2010-09-09", "2018-06-27"];

/** Before 2005, as the card writes it. */
const BEFORE_2005: RuleTree = { kind: "range", attribute: "data.installed", max: Date.UTC(2005, 0, 1) - 1, as: "time" };

/**
 * The workspace on a place, with the small graph whose nodes carry `installed`, typed as dates and
 * set as the time.
 * @param place - where it opens.
 * @param timed - whether `installed` is set as the time.
 * @param parseZone - the zone the time field reads dates in.
 * @returns the session.
 */
async function openWithDates(place: "data" | "graph", timed = true, parseZone?: string): Promise<GraphSession> {
    const store = createWorkspaceStore({ project: { name: "Gauges", id: 1 }, place });
    render(<Workspace store={store} registrations={REGISTRATIONS} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.import({ type: "gml", name: "graph.gml", config: { data: GRAPH_FILE_GML } });
    const ids = session.data.nodes().map((node) => node.id);
    await session.data.updateNodes(
        ids.flatMap((id, at) => (at < INSTALLED.length ? [{ id, values: { installed: INSTALLED[at] } }] : [])),
    );
    await session.data.setType({ kind: "node", name: "installed" }, "date");
    if (timed) {
        await session.time.setField({
            nodes: { start: "installed", ...(parseZone === undefined ? {} : { parseZone }) },
        });
    }
    // The panels hear these edits after the frame that draws them: let them catch up before a click.
    await session.afterFrame();
    return session;
}

/**
 * Types "2005" into a date card's Before box, checking the count follows the typing.
 * @param card - the card.
 */
async function typeBefore2005(card: HTMLElement): Promise<void> {
    assert.strictEqual(
        within(card).getByRole("combobox", { name: "installed: how to match" }).getAttribute("value"),
        "Before",
    );
    const box = page
        .elementLocator(card)
        .getByRole("combobox", { name: "installed before, a date or a year", exact: true });
    await userEvent.click(box);
    assert.isNull(screen.queryByRole("listbox"), "focus alone lists no dates over the card");
    await userEvent.keyboard("2005");
}

/**
 * The first step's rule of a selection.
 * @param rule - the selection.
 * @returns the step's rule, or undefined.
 */
function stepOf(rule: RuleTree): RuleTree | undefined {
    return rule.kind === "union" ? rule.branches[0]?.steps[0]?.rule : undefined;
}

/**
 * The range a style layer's first step holds.
 * @param session - the session.
 * @param id - the layer.
 * @returns its from and to, or undefined.
 */
function rangeOf(session: GraphSession, id: string): { min?: number; max?: number } | undefined {
    const selector = session.styles.get(id)?.selector;
    return selector?.match === "rule" && selector.where.kind === "union"
        ? (selector.where.branches[0]?.steps[0]?.rule as { min?: number; max?: number })
        : undefined;
}

/**
 * Switches a date card to Between by its how-to-match picker.
 * @param card - the card.
 */
async function pickBetween(card: HTMLElement): Promise<void> {
    await userEvent.click(
        page.elementLocator(card).getByRole("combobox", { name: "installed: how to match", exact: true }),
    );
    await userEvent.click(page.getByRole("option", { name: "Between", exact: true }));
}

describe("the date condition card", () => {
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("with no time field: a typed date writes the filter", async () => {
        const session = await openWithDates("data", false);
        await userEvent.click(page.getByRole("button", { name: "Add filter", exact: true }));
        await userEvent.click(page.getByRole("button", { name: "Value", exact: true }));
        await userEvent.click(page.getByRole("option", { name: /^installed(,|$)/ }));
        // The new card's step is edited in the selection workspace (selection spec 3.0), written on Done.
        const card = await waitFor(() => {
            const found = document.querySelector<HTMLElement>(".sel-ws");
            assert.isNotNull(found);
            return found;
        });
        const box = page
            .elementLocator(card ?? document.body)
            .getByRole("combobox", { name: "installed before, a date or a year", exact: true });
        await userEvent.click(box);
        await userEvent.keyboard("Jan 1, 2005{Enter}");
        await userEvent.click(
            page.elementLocator(card ?? document.body).getByRole("button", { name: "Done", exact: true }),
        );
        await waitFor(() => {
            assert.deepEqual(
                session.visibility.conditions.map((each) => stepOf(each.rule)),
                [BEFORE_2005],
            );
        });
    });

    it("in Filters: installed is listed as a date, and Before 2005 keeps the three put in before", async () => {
        const session = await openWithDates("data");
        await userEvent.click(page.getByRole("button", { name: "Add filter", exact: true }));
        await userEvent.click(page.getByRole("button", { name: "Value", exact: true }));
        const option = await screen.findByRole("option", { name: /^installed(,|$)/ });
        assert.isNotNull(option.querySelector("svg.lucide-calendar"), "listed with the calendar glyph");
        await userEvent.click(page.getByRole("option", { name: /^installed(,|$)/ }));
        // The new card's step is edited in the selection workspace (selection spec 3.0).
        const card = await waitFor(() => {
            const found = document.querySelector<HTMLElement>(".sel-ws");
            assert.isNotNull(found);
            return found;
        });
        await typeBefore2005(card);
        await userEvent.keyboard("{Enter}");
        await userEvent.click(
            page.elementLocator(card ?? document.body).getByRole("button", { name: "Done", exact: true }),
        );
        // A card says what stays: All nodes, then Keep the range.
        await waitFor(() => {
            assert.deepEqual(
                session.visibility.conditions.map((each) => stepOf(each.rule)),
                [BEFORE_2005],
            );
        });
        await waitFor(() => {
            assert.strictEqual([...session.visibility.nodes].length, 3);
        });
    });

    it("in a Style layer's Which nodes: Before 2005 writes the range read as time, and paints three", async () => {
        const session = await openWithDates("graph");
        const layer = await session.styles.add({
            name: "Old",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#d55e00" },
        });
        await session.styles.settled();
        const tree = await screen.findByRole("tree", { name: "Style layers" });
        await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Old, / }));
        await startCondition();
        const option = await screen.findByRole("option", { name: /^installed(,|$)/ });
        assert.isNotNull(option.querySelector("svg.lucide-calendar"), "listed with the calendar glyph");
        await userEvent.click(page.getByRole("option", { name: /^installed(,|$)/ }));
        const card = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-step-pane]");
            assert.isNotNull(found);
            return found;
        });
        await typeBefore2005(card);
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            const selector = session.styles.get(layer.id)?.selector;
            assert.deepEqual(selector?.match === "rule" ? stepOf(selector.where) : undefined, BEFORE_2005);
        });
        await session.styles.settled();
        assert.strictEqual(session.styles.counts(layer.id).matched, 3);
    });

    it.each([["the selection workspace", []]])(
        "in %s: says how many have no date as a chip, and a typed non-date as a short field message",
        async (_where, features) => {
            await siteFeatures(features);
            await openWithDates("data");
            await userEvent.click(page.getByRole("button", { name: "Add filter", exact: true }));
            // The selection workspace opens on an empty card: its Value field lists the attributes.
            const list = await waitFor(() => {
                const found =
                    screen.queryByRole("option", { name: /^installed(,|$)/ }) ??
                    screen.queryByRole("button", { name: "Value" });
                assert.isNotNull(found, "the attribute list, or the card's Value field");
                return found;
            });
            if (list?.getAttribute("role") !== "option") {
                await userEvent.click(list ?? document.body);
            }
            await userEvent.click(page.getByRole("option", { name: /^installed(,|$)/ }));
            const card = await waitFor(() => {
                const found = document.querySelector<HTMLElement>("[data-card-body]");
                assert.isNotNull(found);
                return found;
            });
            // Eight nodes, six with an install date: the card says how many it leaves out, as a chip.
            const said = await waitFor(() => {
                const text = card?.textContent ?? "";
                assert.match(text, /Not measured|left out/, "the card says the two without a date");
                return text;
            });
            assert.notInclude(said, "left out", "no sentence");
            assert.include(said, "Not measured: 2");
            await userEvent.click(
                page
                    .elementLocator(card ?? document.body)
                    .getByRole("combobox", { name: "installed before, a date or a year", exact: true }),
            );
            await userEvent.keyboard("abc{Enter}");
            const alert = await within(card ?? document.body).findByRole("alert");
            assert.strictEqual(alert.textContent, "Not a date");
        },
    );

    it("writes the boxes back in the time field's zone, across a daylight-saving change", async () => {
        const session = await openWithDates("graph", true, "America/New_York");
        const layer = await session.styles.add({
            name: "Zoned",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#d55e00" },
        });
        await session.styles.settled();
        const tree = await screen.findByRole("tree", { name: "Style layers" });
        await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Zoned, / }));
        await startCondition();
        await userEvent.click(page.getByRole("option", { name: /^installed(,|$)/ }));
        const card = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-step-pane]");
            assert.isNotNull(found);
            return found;
        });
        const boxValue = (name: string): string =>
            within(card).getByRole<HTMLInputElement>("combobox", { name: `installed ${name}, a date or a year` }).value;
        const rule = (): { min?: number; max?: number } | undefined => rangeOf(session, layer.id);
        // Before 2005 in New York ends at its midnight there, 05:00 UTC, and reads back as "2005".
        await typeBefore2005(card);
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.strictEqual(rule()?.max, Date.UTC(2005, 0, 1, 5) - 1);
        });
        assert.strictEqual(boxValue("before"), "2005");
        await pickBetween(card);
        await waitFor(() => {
            assert.strictEqual(boxValue("to"), "2005");
        });
        // The day the clocks went forward in 2005 is 23 hours long; "to" it still reads as that day.
        await userEvent.click(
            page.elementLocator(card).getByRole("combobox", { name: "installed to, a date or a year", exact: true }),
        );
        await userEvent.keyboard("{Control>}a{/Control}2005-04-03{Enter}");
        await waitFor(() => {
            assert.strictEqual(rule()?.max, Date.UTC(2005, 3, 4, 4) - 1);
        });
        assert.strictEqual(boxValue("to"), "Apr 3, 2005");
        // A typed minute reads back as that minute in the zone.
        await userEvent.click(
            page.elementLocator(card).getByRole("combobox", { name: "installed to, a date or a year", exact: true }),
        );
        await userEvent.keyboard("{Control>}a{/Control}2005-04-03 08:59{Enter}");
        await waitFor(() => {
            assert.strictEqual(rule()?.max, Date.UTC(2005, 3, 3, 13) - 1);
        });
        assert.strictEqual(boxValue("to"), "2005-04-03 08:59");
    });

    it("a Between whose from is after its to keeps what it held until the boxes agree", async () => {
        const session = await openWithDates("graph");
        const layer = await session.styles.add({
            name: "Order",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#d55e00" },
        });
        await session.styles.settled();
        const tree = await screen.findByRole("tree", { name: "Style layers" });
        await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Order, / }));
        await startCondition();
        await userEvent.click(page.getByRole("option", { name: /^installed(,|$)/ }));
        const card = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-step-pane]");
            assert.isNotNull(found);
            return found;
        });
        const range = (): { min?: number; max?: number } | undefined => rangeOf(session, layer.id);
        await pickBetween(card);
        await userEvent.click(
            page.elementLocator(card).getByRole("combobox", { name: "installed to, a date or a year", exact: true }),
        );
        await userEvent.keyboard("2005{Enter}");
        await waitFor(() => {
            assert.deepEqual([range()?.min, range()?.max], [undefined, Date.UTC(2006, 0, 1) - 1]);
        });
        // From 2010 lies after to 2005: the step keeps the range it held.
        await userEvent.click(
            page.elementLocator(card).getByRole("combobox", { name: "installed from, a date or a year", exact: true }),
        );
        await userEvent.keyboard("2010{Enter}");
        await session.styles.settled();
        assert.deepEqual([range()?.min, range()?.max], [undefined, Date.UTC(2006, 0, 1) - 1], "nothing written");
        // From 2000 agrees with to: the range is written.
        await userEvent.click(
            page.elementLocator(card).getByRole("combobox", { name: "installed from, a date or a year", exact: true }),
        );
        await userEvent.keyboard("{Control>}a{/Control}2000{Enter}");
        await waitFor(() => {
            assert.deepEqual([range()?.min, range()?.max], [Date.UTC(2000, 0, 1), Date.UTC(2006, 0, 1) - 1]);
        });
    });

    it("keeps the mode picked, and the date typed, across Before, After and Between", async () => {
        const session = await openWithDates("graph");
        const layer = await session.styles.add({
            name: "Span",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#d55e00" },
        });
        await session.styles.settled();
        const tree = await screen.findByRole("tree", { name: "Style layers" });
        await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Span, / }));
        await startCondition();
        await userEvent.click(page.getByRole("option", { name: /^installed(,|$)/ }));
        const card = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-step-pane]");
            assert.isNotNull(found);
            return found;
        });
        const mode = (): HTMLInputElement => within(card).getByRole("combobox", { name: "installed: how to match" });
        const pick = async (label: string): Promise<void> => {
            await userEvent.click(mode());
            await userEvent.click(page.getByRole("option", { name: label, exact: true }));
        };
        const step = (): { rule?: RuleTree; mode?: string } | undefined => {
            const selector = session.styles.get(layer.id)?.selector;
            return selector?.match === "rule" && selector.where.kind === "union"
                ? selector.where.branches[0]?.steps[0]
                : undefined;
        };
        // After, with no date yet, stays After: the step holds it.
        await pick("After");
        await waitFor(() => {
            assert.strictEqual(step()?.mode, "after");
        });
        assert.strictEqual(mode().value, "After");
        const after = within(card).getByRole("combobox", { name: "installed after, a date or a year" });
        await waitFor(() => {
            assert.strictEqual(document.activeElement, after, "focus goes on to the date");
        });
        // Before 2005, then Between: 2005 stays, as Between's "to".
        await pick("Before");
        await typeBefore2005(card);
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.deepEqual(step()?.rule, BEFORE_2005);
        });
        await pick("Between");
        await waitFor(() => {
            assert.strictEqual(mode().value, "Between");
            assert.strictEqual(
                within(card).getByRole<HTMLInputElement>("combobox", { name: "installed to, a date or a year" }).value,
                "2005",
            );
        });
        assert.strictEqual(step()?.mode, "between");
        await session.styles.settled();
        assert.strictEqual(session.styles.counts(layer.id).matched, 4, "through the end of 2005");
        await userEvent.click(
            page.elementLocator(card).getByRole("combobox", { name: "installed from, a date or a year", exact: true }),
        );
        await userEvent.keyboard("2000{Enter}");
        await waitFor(() => {
            const rule = step()?.rule as { min?: number; max?: number };
            assert.deepEqual([rule.min, rule.max], [Date.UTC(2000, 0, 1), Date.UTC(2006, 0, 1) - 1]);
        });
        await session.styles.settled();
        assert.strictEqual(session.styles.counts(layer.id).matched, 3, "2003, 2004 and 2005");
        // A typed time is the minute it names: "to 08:59" takes in 08:59 itself.
        await userEvent.click(
            page.elementLocator(card).getByRole("combobox", { name: "installed to, a date or a year", exact: true }),
        );
        await userEvent.keyboard("{Control>}a{/Control}2005-01-01 08:59{Enter}");
        await waitFor(() => {
            const rule = step()?.rule as { min?: number; max?: number };
            assert.deepEqual([rule.min, rule.max], [Date.UTC(2000, 0, 1), Date.UTC(2005, 0, 1, 9) - 1]);
        });
        // Back to After: Between's "from" is After's date.
        await pick("After");
        await waitFor(() => {
            assert.strictEqual(
                within(card).getByRole<HTMLInputElement>("combobox", { name: "installed after, a date or a year" })
                    .value,
                "2000",
            );
        });
    });
});
