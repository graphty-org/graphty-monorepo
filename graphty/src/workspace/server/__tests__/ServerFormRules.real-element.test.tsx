/**
 * The network data form and the node's Expand pop-over against the input rules
 * (design/ui/input-rules.md), on the REAL graphty-element: every Kind and Start opened by clicks,
 * then measured from the DOM (rows, labels, empty fields, pop-over depth); every group behind the
 * form's "..." opened from its menu and measured the same way; and the settings that moved into a
 * group still reach the load. A test source is read in memory; Load from URL reads a fixture the
 * app serves.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { defineSource, type GraphSession, registerSource } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import { measureSurface, openPopoverDepth, untippedButtons } from "../../../test/input-rules";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { PROTOTYPE_SAMPLES, sampleName, sampleUrl } from "../../start/samples";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { serverKinds, START_WORDS } from "../commands";
import { openGroup } from "./openGroup";

/** The element, as the tag map names it. */
type ElementTag = HTMLElementTagNameMap["graphty-element"];

/** Fields that may start empty: a typed address with no default, and the caps whose blank means none or any. */
const MAY_BE_EMPTY = 'input[placeholder="https://"], input[placeholder="none"], input[placeholder="any"]';

/** What the grouped server was last asked. */
const asked: { params?: Record<string, unknown>; endpoint?: string } = {};

/** A server with settings in every group: a sign-in, a database, a filter, advanced params and a depth. */
const GROUPED = "test-grouped-server";

registerSource(
    defineSource({
        id: GROUPED,
        descriptor: {
            plainName: "Grouped server",
            defaultEndpoint: "https://grouped.example",
            auth: ["basic"],
            authRequired: "optional",
            features: ["expand"],
            params: [
                {
                    name: "mode",
                    plainName: "Mode",
                    type: "enum",
                    values: [
                        { value: "all", label: "Everything" },
                        { value: "neighborhood", label: "Seed nodes" },
                    ],
                },
                { name: "ids", plainName: "Seed ids", type: "node-id" },
                { name: "depth", plainName: "Depth", type: "integer", default: 1, min: 1, max: 10 },
                { name: "database", plainName: "Database", type: "string" },
                { name: "labels", plainName: "Labels", type: "string", advanced: true, role: "filter" },
                {
                    name: "long",
                    plainName: "Large integers",
                    type: "enum",
                    advanced: true,
                    values: [
                        { value: "f64", label: "Number" },
                        { value: "string", label: "Text" },
                    ],
                },
                { name: "pageSize", plainName: "Page size", type: "integer", default: 1000, advanced: true },
            ],
        },
        records: (params: Record<string, unknown>, ctx) => {
            asked.params = params;
            asked.endpoint = String(ctx.endpoint);
            return Promise.resolve({ nodes: [{ id: "g0" }, { id: "g1" }], edges: [{ source: "g0", target: "g1" }] });
        },
        expand: (_request, _sink, ctx) => Promise.resolve(ctx.finish({ next: null })),
    }),
);

/**
 * Renders the workspace on the Data place with a project open and waits for the element.
 * @returns the element's session.
 */
async function openDataPlace(): Promise<GraphSession> {
    const store = createWorkspaceStore({ project: { name: "Rules", id: 1 }, place: "data" });
    render(<Workspace store={store} />);
    let element: ElementTag | null = null;
    await waitFor(() => {
        element = document.querySelector("graphty-element");
        assert.isDefined(element?.session);
    });
    if (element === null) {
        throw new Error("the element never came up");
    }
    return (element as ElementTag).session;
}

/**
 * Opens the form from the Sources "+".
 * @returns the form.
 */
async function openForm(): Promise<HTMLElement> {
    await userEvent.click(page.getByRole("button", { name: "Add source", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: "Network data...", exact: true }));
    return screen.findByRole("form", { name: "Network data" });
}

/**
 * Picks a Kind from the form's drop-down.
 * @param form - the form.
 * @param kind - the Kind's name.
 */
async function pickKind(form: HTMLElement, kind: string): Promise<void> {
    await userEvent.click(page.elementLocator(form).getByRole("combobox", { name: "Kind", exact: true }));
    await userEvent.click(page.getByRole("option", { name: kind, exact: true }));
    await waitFor(() => {
        assert.strictEqual(within(form).getByRole("combobox", { name: "Kind" }).getAttribute("value"), kind);
    });
}

/**
 * The open pop-over a surface sits in.
 * @param inside - an element in it.
 * @returns the pop-over.
 */
function panelOf(inside: HTMLElement): HTMLElement {
    const panel = inside.closest<HTMLElement>('[role="dialog"]');
    if (panel === null) {
        throw new Error("not in a pop-over");
    }
    return panel;
}

/**
 * Asserts one open pop-over meets the rules: at most six lines, every label above its input, every
 * icon button named, no field empty that has a default, no grouped buttons wider than their line.
 * @param surface - the pop-over.
 * @param what - what it is, for the message.
 */
async function assertMeetsRules(surface: HTMLElement, what: string): Promise<void> {
    const measure = measureSurface(surface, { mayBeEmpty: MAY_BE_EMPTY });
    assert.isAtMost(measure.rows, 6, `${what}: lines`);
    assert.deepEqual(
        measure.labelsLeftOfInput.map((each) => each.getAttribute("aria-label") ?? each.id),
        [],
        `${what}: labels left of an input`,
    );
    assert.lengthOf(measure.unnamedIconButtons, 0, `${what}: unnamed icon buttons`);
    assert.deepEqual(
        measure.emptyInputs.map((each) => each.getAttribute("aria-label") ?? each.id),
        [],
        `${what}: empty fields`,
    );
    assert.deepEqual(measure.rawMantine, [], `${what}: unthemed Mantine inputs`);
    for (const group of surface.querySelectorAll<HTMLElement>(".mantine-SegmentedControl-root")) {
        assert.isAtMost(group.scrollWidth, group.clientWidth + 1, `${what}: grouped buttons fit their line`);
    }
    assert.deepEqual(
        await untippedButtons(surface),
        [],
        `${what}: every icon button and button-group option shows a tooltip`,
    );
}

/**
 * The form's "..." as a locator.
 * @param form - the form.
 * @returns the button.
 */
function moreOf(form: HTMLElement): Locator {
    return page.elementLocator(form).getByRole("button", { name: /More settings/ });
}

/**
 * Presses the form's "..." and waits for what it opens: the menu of groups, or the one group.
 * @param form - the form.
 * @returns the menu, or null when it opened its one group.
 */
async function pressMore(form: HTMLElement): Promise<HTMLElement | null> {
    // A menu closed a moment ago may still be drawn while it fades: wait for it to go first.
    await waitFor(() => {
        assert.isNull(screen.queryByRole("menu"));
    });
    const before = screen.queryAllByRole("dialog").length;
    await userEvent.click(moreOf(form));
    return waitFor(() => {
        const menu = screen.queryByRole("menu");
        if (menu === null && screen.queryAllByRole("dialog").length === before) {
            throw new Error('"..." opened nothing');
        }
        return menu;
    });
}

/**
 * Opens every group behind the form's "..." in turn, measuring each, and closes it again.
 * @param form - the form.
 * @param what - which Kind and Start, for the message.
 */
async function measureGroups(form: HTMLElement, what: string): Promise<void> {
    if (within(form).queryByRole("button", { name: /More settings/ }) === null) {
        return;
    }
    const menu = await pressMore(form);
    const names =
        menu === null
            ? [
                  screen
                      .getAllByRole("dialog")
                      .find((dialog) => !dialog.contains(form))
                      ?.querySelector("h2")?.textContent ?? "",
              ]
            : within(menu)
                  .getAllByRole("menuitemcheckbox")
                  .map((item) => item.textContent.trim());
    assert.isAtMost(names.length, 16, `${what}: menu entries`);
    for (const [at, name] of names.entries()) {
        if (menu !== null) {
            if (at > 0) {
                await pressMore(form);
            }
            await userEvent.click(page.getByRole("menuitemcheckbox", { name, exact: true }));
        }
        const group = await screen.findByRole("dialog", { name });
        assert.strictEqual(openPopoverDepth(), 2, `${what} > ${name}: pop-over levels`);
        assert.isNotNull(form.closest('[role="dialog"]'), `${what} > ${name}: the form stays open`);
        await assertMeetsRules(group, `${what} > ${name}`);
        await userEvent.click(page.elementLocator(group).getByRole("button", { name: `Close ${name}`, exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name }));
        });
    }
}

/** The app's name for each kind, as the Kind drop-down lists it. */
const KIND_NAMES: Readonly<Record<string, string>> = { rest: "Web API", url: "Load from URL" };

/**
 * Picks a Start by clicking its grouped button.
 * @param form - the form.
 * @param start - the Start's words.
 */
async function pickStart(form: HTMLElement, start: string): Promise<void> {
    // Each Start draws its own settings, so the Starts are a tab strip, not grouped buttons.
    assert.isNull(within(form).queryByRole("radiogroup", { name: "Start" }), "Start is no grouped buttons");
    await userEvent.click(
        page
            .elementLocator(form)
            .getByRole("tablist", { name: "Start" })
            .getByRole("tab", { name: start, exact: true }),
    );
    await waitFor(() => {
        assert.strictEqual(within(form).getByRole("tab", { name: start }).getAttribute("aria-selected"), "true");
    });
}

describe("Network data form, input rules (real element)", () => {
    it("every Kind and Start has at most six lines, labels above, no empty defaults, and groups of at most six", async () => {
        await openDataPlace();
        const form = await openForm();
        for (const entry of serverKinds()) {
            const name = KIND_NAMES[entry.id] ?? entry.descriptor.plainName;
            if (within(form).getByRole("combobox", { name: "Kind" }).getAttribute("value") !== name) {
                await pickKind(form, name);
            }
            const modes = entry.descriptor.params.find((p) => p.name === "mode")?.values ?? [];
            const starts = modes.length === 0 ? [null] : modes.map((mode) => START_WORDS[mode.value] ?? mode.label);
            for (const start of starts) {
                const what = start === null ? name : `${name} / ${start}`;
                if (start !== null) {
                    await pickStart(form, start);
                }
                assert.strictEqual(openPopoverDepth(), 1, `${what}: pop-over levels`);
                await assertMeetsRules(panelOf(form), what);
                await measureGroups(form, what);
            }
        }
    });

    it("a Seed nodes start's Depth is a slider beside Limit, and Expand's Depth is a slider", async () => {
        await openDataPlace();
        const form = await openForm();
        await pickKind(form, "Neo4j");
        await pickStart(form, "Seed nodes");
        const depth = within(form).getByRole("slider", { name: "Depth" });
        const limit = within(form).getByRole("textbox", { name: "Limit" });
        const [a, b] = [depth.getBoundingClientRect(), limit.getBoundingClientRect()];
        assert.isTrue(a.bottom > b.top && a.top < b.bottom, "Depth and Limit share a line");
        const group = await openGroup(form, "Expand on double-click");
        assert.strictEqual(within(group).getByRole("slider", { name: "Depth" }).getAttribute("aria-valuenow"), "1");
    });

    it("settings in the groups reach the load, and the groups they set are marked", async () => {
        const session = await openDataPlace();
        const form = await openForm();
        await pickKind(form, "Grouped server");
        await pickStart(form, "Seed nodes");
        await userEvent.type(page.elementLocator(form).getByRole("textbox", { name: "Seed ids", exact: true }), "g0");
        // Depth by the keyboard on its slider: 1 to 3.
        await userEvent.click(page.elementLocator(form).getByRole("slider", { name: "Depth" }));
        await userEvent.keyboard("{Home}{ArrowRight}{ArrowRight}");

        const connection = await openGroup(form, "Connection");
        // The default endpoint shows in its field.
        assert.strictEqual(
            within(connection).getByRole<HTMLInputElement>("textbox", { name: "Endpoint" }).value,
            "https://grouped.example",
        );
        await userEvent.type(
            page.elementLocator(connection).getByRole("textbox", { name: "Database", exact: true }),
            "people",
        );

        const reading = await openGroup(form, "Reading");
        assert.isNull(screen.queryByRole("dialog", { name: "Connection" }), "one group open at a time");
        // An enum with no default shows its automatic choice; a number shows its default.
        assert.isTrue(within(reading).getByRole<HTMLInputElement>("radio", { name: "Auto" }).checked);
        assert.match(
            within(reading).getByRole<HTMLInputElement>("spinbutton", { name: "Page size" }).value,
            /^1,?000$/,
        );
        await userEvent.click(page.elementLocator(reading).getByText("Text", { exact: true }));

        const menu = await pressMore(form);
        assert.isNotNull(menu);
        const marked = within(menu ?? form)
            .getAllByRole("menuitemcheckbox")
            .filter((item) => item.getAttribute("aria-checked") === "true")
            .map((item) => item.textContent.trim());
        assert.deepEqual(marked, ["Connection", "Reading"]);
        await userEvent.click(moreOf(form));

        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Load", exact: true }));
        // Load closes the form once the read is in.
        await waitFor(() => {
            assert.isNull(screen.queryByRole("form", { name: "Network data" }));
        });
        assert.strictEqual(session.data.statistics().nodeCount, 2);
        assert.deepInclude(asked.params, { mode: "neighborhood", depth: 3, database: "people", long: "string" });
    });

    it("Load from URL loads a graph file, and its CSV groups apply only to CSV", async () => {
        const session = await openDataPlace();
        const form = await openForm();
        await pickKind(form, "Load from URL");
        // Format unset detects it, so the CSV groups are offered.
        const menu = await pressMore(form);
        assert.includeMembers(
            within(menu ?? form)
                .getAllByRole("menuitemcheckbox")
                .map((item) => item.textContent.trim()),
            ["CSV", "Columns"],
        );
        await userEvent.click(moreOf(form));
        await userEvent.click(page.elementLocator(form).getByRole("combobox", { name: "Format", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "JSON", exact: true }));
        // With one group left, "..." opens it directly.
        assert.isNull(await pressMore(form));
        const connection = await screen.findByRole("dialog", { name: "Connection" });
        await userEvent.click(
            page.elementLocator(connection).getByRole("button", { name: "Close Connection", exact: true }),
        );

        // Back to Detect, so the CSV fixture reads as CSV.
        await userEvent.click(page.elementLocator(form).getByRole("combobox", { name: "Format", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "Detect", exact: true }));
        const sample = PROTOTYPE_SAMPLES.find((each) => sampleName(each) === "suppliers.csv");
        assert.isDefined(sample);
        const url = new URL(sampleUrl(sample), location.href).href;
        await userEvent.type(page.elementLocator(form).getByRole("textbox", { name: "URL", exact: true }), url);
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Load", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("form", { name: "Network data" }));
        });
        assert.isAbove(session.data.statistics().nodeCount, 0);
    });
});
