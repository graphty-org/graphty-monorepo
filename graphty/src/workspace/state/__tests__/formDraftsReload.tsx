/**
 * A reload of this tab puts back what the reader typed or chose in a form that reopens (issue
 * #9702): the Path popover's From and To, the join screen's match, Save as's name, the shader
 * editor's code, the Export dialog's Report words, Report a problem's message, the Custom score's
 * name, the Notes place's Sort and a selection workspace's folded card, Preview and new step
 * (issue #10356), Load custom model's address and Name, and the shader editor opened from a layer's
 * Shaders or the Background (issue #10430), a source's or a chat's name being renamed (issue
 * #10479), the find box's text (issue #10519), and a layer's open condition cards and a selection
 * step with what the reader typed in them before committing it (issue #10549). Safari ends
 * a background tab and loads it again, often with its session storage emptied, so each case runs
 * with that storage kept and with it emptied. Real element, real autosave, real input.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { EditorView } from "@codemirror/view";
import { MockLlmProvider } from "@graphty/graphty-element/ai";
import type { GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { forgetAutosave, openAutosaved, reload } from "../../../test/reload";
import { findValuePicker, render, screen, waitFor, within } from "../../../test/test-utils";
import { selectWithTwin } from "../../../test/twin-layer";
import { scriptEnable } from "../../assistant/__tests__/script-enable";
import { writeAssistantChoice } from "../../assistant-door/provider";
import { setUsageSenderForTests } from "../../privacy/usageData";
import { drop } from "../../source-steps/__tests__/sourceSteps";
import { quadGlb } from "../../style/__tests__/quadGlb";
import { Workspace } from "../../Workspace";
import { createWorkspaceStore } from "../store";

/** Starts with nothing kept: no autosaved work, nothing in this tab's session storage, no usage answer. */
async function forget(): Promise<void> {
    await forgetAutosave();
    sessionStorage.clear();
    localStorage.removeItem(USAGE_ANSWER_KEY);
}

/** Where the usage data answer is stored (usageData.ts). */
const USAGE_ANSWER_KEY = "graphty.usageData.v1";

/**
 * The opened element.
 * @returns it, once its session is up.
 */
async function elementNow(): Promise<HTMLElementTagNameMap["graphty-element"]> {
    return waitFor(() => {
        const found = document.querySelector<HTMLElementTagNameMap["graphty-element"]>(
            "graphty-element:not([data-start-page])",
        );
        assert.isDefined(found?.session);
        return found;
    });
}

/**
 * Types a name into a Path field and picks the node it names with Enter.
 * @param form - the Path form.
 * @param field - the field's name.
 * @param name - the node's name.
 */
async function pickEnd(form: HTMLElement, field: string, name: string): Promise<void> {
    const box = within(form).getByRole("combobox", { name: field });
    await userEvent.click(page.elementLocator(form).getByRole("combobox", { name: field, exact: true }));
    await userEvent.type(page.elementLocator(form).getByRole("combobox", { name: field, exact: true }), name);
    await within(form).findByRole("option", { name });
    await userEvent.keyboard("{Enter}");
    await waitFor(() => {
        assert.strictEqual((box as HTMLInputElement).value, name);
    });
}

/**
 * What a shader editor's code box holds.
 * @param box - the code box.
 * @returns its text.
 */
function codeOf(box: HTMLElement): string {
    const view = EditorView.findFromDOM(box);
    assert.isNotNull(view, "the box is a code editor");
    return view.state.doc.toString();
}

/**
 * The shader editor's code box, once its code editor has loaded.
 * @returns the code box.
 */
async function shaderCode(): Promise<HTMLElement> {
    const dialog = await screen.findByRole("dialog", { name: "New shader" });
    await waitFor(() => {
        assert.isNotNull(dialog.querySelector('[data-editor="ready"]'), "the code editor has loaded");
    });
    return within(dialog).getByRole("textbox", { name: "Shader code" });
}

/**
 * Opens a tab's shader gallery from its Effects section's "+" > Shader and picks New shader....
 * @param side - the tab.
 */
async function newShaderFromList(side: "node"): Promise<void> {
    const effects = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(`[data-section="${side}-effects"]`);
        assert.isNotNull(found, "the Effects section is drawn");
        return found;
    });
    await userEvent.click(
        page.elementLocator(effects).getByRole("button", { name: new RegExp(`^Add to ${side} effects`) }),
    );
    await userEvent.click(page.getByRole("menuitem", { name: "Shader", exact: true }));
    await screen.findByTestId("shader-gallery", {});
    await userEvent.click(
        page.getByTestId("shader-gallery").getByRole("button", { name: "New shader...", exact: true }),
    );
}

/** The shader editor's code box, as a locator. */
const SHADER_BOX = page
    .getByRole("dialog", { name: "New shader", exact: true })
    .getByRole("textbox", { name: "Shader code", exact: true });

/**
 * Serves quad.glb at an address, as a web server would.
 * @param url - the address.
 */
function serveQuad(url: string): void {
    const original = globalThis.fetch.bind(globalThis);
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        const to = input instanceof Request ? input.url : String(input);
        return to === url
            ? Promise.resolve(
                  new Response(quadGlb(), { status: 200, headers: { "content-type": "model/gltf-binary" } }),
              )
            : original(input, init);
    });
}

/** A shader body the reader typed. */
const TYPED_SHADER = "vec4 shade(NodeInput n) {\n    return n.color * 0.5;\n}\n";

/**
 * Opens a Data > Calculated result row's "..." and picks one item.
 * @param id - the result.
 * @param item - the item's words.
 */
async function pickResultItem(id: string, item: string): Promise<void> {
    const list = await screen.findByRole("list", { name: "Results" });
    const row = await waitFor(() => {
        const found = list.querySelector<HTMLElement>(`[data-run="${id}"]`);
        assert.isNotNull(found);
        return found;
    });
    await userEvent.hover(page.elementLocator(list).getByCss(`[data-run="${id}"]`));
    await userEvent.click(page.elementLocator(row).getByRole("button", { name: /^More for/ }));
    await userEvent.click(page.getByRole("menuitem", { name: new RegExp(`^${item}`) }));
}

/**
 * The texts of the notes the Notes place lists, in order.
 * @returns the texts.
 */
function notesListed(): (string | null)[] {
    const list = screen.queryByRole("list", { name: "Notes" });
    return list === null
        ? []
        : within(list)
              .getAllByRole("listitem")
              .map((item) => item.getAttribute("aria-label"));
}

/** Opens Add filter in the Data place and picks Degree from 5, leaving its workspace open on card A. */
async function newDegreeFilter(): Promise<HTMLElement> {
    await userEvent.click(page.getByRole("button", { name: "Data", exact: true }));
    await userEvent.click(page.getByRole("button", { name: "Add filter", exact: true }));
    // The value picker opens on a new card's arrival, or from its empty Value.
    await waitFor(() => {
        const found = document.querySelector<HTMLElement>(".sel-ws [data-new-step] [data-first-focus]");
        assert.isNotNull(found, "the new card's Value");
        return found;
    });
    if (screen.queryByRole("combobox", { name: "Find attributes, results" }) === null) {
        await userEvent.click(page.getByCss(".sel-ws [data-new-step] [data-first-focus]"));
    }
    await screen.findByRole("combobox", { name: "Find attributes, results" });
    await userEvent.keyboard("Degree{Enter}");
    const from = page.getByRole("textbox", { name: "Degree from, number", exact: true });
    await userEvent.clear(from);
    await userEvent.type(from, "5{Enter}");
    await screen.findAllByRole("region", { name: "A, 41 of 77 nodes" });
    return waitFor(() => {
        const ws = document.querySelector<HTMLElement>(".sel-ws");
        assert.isNotNull(ws, "the workspace is open");
        return ws;
    });
}

/**
 * The open selection workspace's card A.
 * @returns the card.
 */
function cardA(): HTMLElement {
    const ws = document.querySelector<HTMLElement>(".sel-ws");
    assert.isNotNull(ws, "the workspace is open");
    return within(ws).getAllByRole("region", { name: /^A, / })[0];
}

/**
 * Adds a condition on a field to the open Which nodes cards and waits for its card.
 * @param region - the Which nodes group.
 * @param name - the field's name.
 * @returns the card.
 */
async function addCondition(region: HTMLElement, name: string): Promise<HTMLElement> {
    if (screen.queryByRole("listbox") === null) {
        await userEvent.click(
            page.elementLocator(region).getByRole("button", { name: "Add a condition", exact: true }),
        );
    }
    await screen.findByRole("listbox");
    await userEvent.keyboard(`${name}{Enter}`);
    return waitFor(() => within(region).getByRole("group", { name: new RegExp(`^${name}(,|$)`) }));
}

/**
 * Gives the open project's nodes a number score, a date joined and a category team, adds the layer
 * Busy on every node, selects it and opens its Which nodes cards.
 * @returns the Which nodes group.
 */
async function openWhichNodes(): Promise<HTMLElement> {
    const { session } = await elementNow();
    const ids = session.data.nodes().map((node) => node.id);
    await session.data.updateNodes(
        ids.map((id, at) => ({
            id,
            values: { score: at, joined: `${String(2000 + (at % 20))}-01-01`, team: `t${String(at % 12)}` },
        })),
    );
    await session.data.setType({ kind: "node", name: "joined" }, "date");
    await session.data.setType({ kind: "node", name: "team" }, "category");
    await session.styles.add({
        name: "Busy",
        target: "node",
        selector: { match: "everything" },
        set: { "node.color": "#d55e00" },
    });
    await session.styles.settled();
    await selectWithTwin(session, "Busy");
    await userEvent.click(page.getByRole("button", { name: /^Which nodes, / }));
    return screen.findByRole("group", { name: "Which nodes" });
}

/**
 * Les Miserables with a layer of its own, "Busy", selected in the style tree, as a reader picks it.
 * @param more - what else the layer sets.
 * @param encode - what the layer reads from the data.
 * @returns the element's session and the layer's Text list.
 */
async function openBusyText(
    more: Record<string, string> = {},
    encode: Record<string, { by: string }> = {},
): Promise<{ session: GraphSession; text: () => HTMLElement }> {
    const { session } = await elementNow();
    await session.styles.add({
        name: "Busy",
        target: "node",
        selector: { match: "everything" },
        set: { "node.color": "#d55e00", ...more },
        encode,
    });
    await session.styles.settled();
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Busy, / }));
    const text = (): HTMLElement => screen.getByRole("group", { name: "Text" });
    await waitFor(text);
    return { session, text };
}

/**
 * A property row of the Style tab.
 * @param channel - the property.
 * @returns the row, once it is drawn.
 */
async function styleLine(channel: string): Promise<HTMLElement> {
    const tab = await screen.findByTestId("style-tab");
    return waitFor(() => {
        const found = tab.querySelector<HTMLElement>(`.ws-row[data-line="${channel}"]`);
        assert.isNotNull(found);
        return found;
    });
}

/**
 * The words the Busy layer writes as its label.
 * @param session - the element's session.
 * @returns them, if any.
 */
function busyLabel(session: GraphSession): unknown {
    return session.styles.list().find((each) => each.name === "Busy")?.set?.["node.label"];
}

const LINKS = "source,target\nB1,B2\nB2,B3";
/** Floors by badge, to join onto the people the links name. */
const DEPTS = "badge,floor\nB1,1\nB2,2\nb3,3";

/**
 * Every case, with this tab's session storage kept across the reload or emptied. Each runs in a test file of its
 * own (FormDrafts.reload and FormDrafts.reload-lost-session): together they take about 800 s on a CI runner, most
 * of a graphty-N part, so one file split the parts unevenly and its part reached the job's deadline (#11192).
 * @param options - the reload.
 * @param options.lostSession - whether the reload empties session storage, as Safari's often does.
 */
export function describeFormDraftsReload({ lostSession }: { lostSession: boolean }): void {
    describe(`what the reader typed in a form, across a reload (session storage emptied: ${String(lostSession)})`, () => {
        beforeAll(async () => {
            await page.viewport(1440, 900);
        });
        beforeEach(async () => {
            await forget();
            // Share starts error reporting: a stand-in sender, so the test sends nothing.
            setUsageSenderForTests({ start: () => undefined, stop: () => undefined });
        });
        afterEach(async () => {
            vi.restoreAllMocks();
            writeAssistantChoice(null);
            setUsageSenderForTests();
            await forget();
        });
        withFeatures([]);

        it("reopens the Path popover on the From and To the reader picked, which Find path still runs", async () => {
            const before = await openAutosaved("Les Miserables");
            (await elementNow()).focus();
            await userEvent.keyboard("p");
            const form = await screen.findByRole("form", { name: "Shortest path" });
            await pickEnd(form, "From node", "Valjean");
            await pickEnd(form, "To node", "Javert");

            const after = await reload(before, { lostSession });
            const back = await screen.findByRole("form", { name: "Shortest path" });
            assert.strictEqual(
                within(back).getByRole<HTMLInputElement>("combobox", { name: "From node" }).value,
                "Valjean",
            );
            assert.strictEqual(
                within(back).getByRole<HTMLInputElement>("combobox", { name: "To node" }).value,
                "Javert",
            );
            const { session } = await elementNow();
            const runs = session.runs.list().length;
            await userEvent.click(page.elementLocator(back).getByRole("button", { name: "Find path", exact: true }));
            await waitFor(() => {
                assert.strictEqual(session.runs.list().length, runs + 1);
            });
            after.view.unmount();
        });

        it("reopens the join screen on the match the reader changed", async () => {
            await page.viewport(1440, 900);
            const store = createWorkspaceStore({ autosave: true, project: { name: "Doors", id: 1 }, place: "data" });
            const view = render(<Workspace store={store} />);
            store.set({ dockOpen: false, dockMaximized: false });
            const { session } = await elementNow();
            drop("links.csv", LINKS);
            await waitFor(() => {
                assert.lengthOf(session.data.nodes(), 3);
            });
            drop("depts.csv", DEPTS);
            const join = await screen.findByRole("region", { name: "Join depts.csv" });
            // Ignore case is under the Match row's "...".
            await userEvent.click(
                page.elementLocator(join).getByRole("button", { name: "Match options", exact: true }),
            );
            const options = await screen.findByRole("dialog", { name: "Match options" });
            const ignore = within(options).getByRole<HTMLInputElement>("checkbox", { name: /^Ignore case/ });
            assert.isFalse(ignore.checked);
            await userEvent.click(page.elementLocator(options).getByRole("checkbox", { name: /^Ignore case/ }));
            await waitFor(() => {
                assert.isTrue(ignore.checked);
            });

            const after = await reload({ store, view }, { lostSession });
            const back = await screen.findByRole("region", { name: "Join depts.csv" });
            await userEvent.click(
                page.elementLocator(back).getByRole("button", { name: "Match options", exact: true }),
            );
            const reopened = await screen.findByRole("dialog", { name: "Match options" });
            assert.isTrue(within(reopened).getByRole<HTMLInputElement>("checkbox", { name: /^Ignore case/ }).checked);
            after.view.unmount();
        });

        it("reopens the shader editor on the code the reader typed", async () => {
            const before = await openAutosaved("Les Miserables");
            await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
            await userEvent.click(page.getByRole("menuitem", { name: "Add Shader...", exact: true }));
            await userEvent.fill(await shaderCode(), TYPED_SHADER);

            const after = await reload(before, { lostSession });
            assert.strictEqual(codeOf(await shaderCode()), TYPED_SHADER);
            after.view.unmount();
        });

        it("reopens Export on the Report the reader was writing", async () => {
            const before = await openAutosaved("Les Miserables");
            (await elementNow()).focus();
            await userEvent.keyboard("{Control>}e{/Control}");
            const dialog = await screen.findByRole("dialog", { name: "Export" });
            await userEvent.click(
                page
                    .elementLocator(dialog)
                    .getByRole("grid", { name: "What to export", exact: true })
                    .getByText("Report", { exact: true }),
            );
            await userEvent.type(
                page.elementLocator(dialog).getByRole("textbox", { name: "Title", exact: true }),
                "Ring study",
            );
            await userEvent.type(
                page.elementLocator(dialog).getByRole("textbox", { name: "Summary", exact: true }),
                "Half written.",
            );

            const after = await reload(before, { lostSession });
            const back = await screen.findByRole("dialog", { name: "Export" });
            assert.strictEqual(
                (await within(back).findByRole<HTMLInputElement>("textbox", { name: "Title" })).value,
                "Ring study",
            );
            assert.strictEqual(
                within(back).getByRole<HTMLTextAreaElement>("textbox", { name: "Summary" }).value,
                "Half written.",
            );
            after.view.unmount();
        });

        it("reopens Save as on the name the reader typed", async () => {
            const before = await openAutosaved("Les Miserables");
            await userEvent.keyboard("{Shift>}{Control>}s{/Control}{/Shift}");
            const dialog = await screen.findByRole("dialog", { name: "Save Les Miserables as" });
            const name = (): Locator => page.elementLocator(dialog).getByRole("textbox", { name: "Name", exact: true });
            await userEvent.clear(name());
            await userEvent.type(name(), "Half typed");

            const after = await reload(before, { lostSession });
            const back = await screen.findByRole("dialog", { name: "Save Les Miserables as" });
            assert.strictEqual(
                within(back).getByRole<HTMLInputElement>("textbox", { name: "Name" }).value,
                "Half typed",
            );
            after.view.unmount();
        });

        it("reopens Report a problem on the message the reader typed", async () => {
            const before = await openAutosaved("Les Miserables");
            // Help > Report a problem asks for usage data: the reader turns it on in Settings > Privacy.
            await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
            await userEvent.click(page.getByRole("menuitem", { name: "Settings...", exact: true }));
            const settings = await screen.findByRole("dialog", { name: "Settings" });
            await userEvent.click(page.elementLocator(settings).getByText("Privacy", { exact: true }));
            const share = await within(settings).findByRole<HTMLInputElement>("switch", { name: "Share usage data" });
            await userEvent.click(
                page.elementLocator(settings).getByRole("switch", { name: "Share usage data", exact: true }),
            );
            await waitFor(() => {
                assert.isTrue(share.checked);
            });
            await userEvent.keyboard("{Escape}");
            await waitFor(() => {
                assert.isNull(screen.queryByRole("dialog", { name: "Settings" }));
            });
            await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
            await userEvent.hover(page.getByRole("menuitem", { name: "Help", exact: true }));
            await userEvent.click(page.getByRole("menuitem", { name: "Report a problem", exact: true }));
            const dialog = await screen.findByRole("dialog", { name: "Send Feedback" });
            await userEvent.type(
                page.elementLocator(dialog).getByRole("textbox", { name: "Name (optional)", exact: true }),
                "Ada",
            );
            await userEvent.type(
                page.elementLocator(dialog).getByRole("textbox", { name: /^What happened/ }),
                "The tab went blank.",
            );

            const after = await reload(before, { lostSession });
            const back = await screen.findByRole("dialog", { name: "Send Feedback" });
            assert.strictEqual(
                within(back).getByRole<HTMLInputElement>("textbox", { name: "Name (optional)" }).value,
                "Ada",
            );
            assert.strictEqual(
                within(back).getByRole<HTMLTextAreaElement>("textbox", { name: /^What happened/ }).value,
                "The tab went blank.",
            );
            after.view.unmount();
        });

        it("reopens Custom score on the name the reader typed", async () => {
            const before = await openAutosaved("Les Miserables");
            const { session } = await elementNow();
            const run = session.runs.start("degree", {});
            await run;
            await userEvent.click(page.getByRole("button", { name: "Data", exact: true }));
            await userEvent.click(page.getByRole("tab", { name: "Calculated", exact: true }));
            await pickResultItem(run.id, "Combine into a score");
            const dialog = await screen.findByRole("dialog", { name: "Custom score" });
            const name = (): Locator => page.elementLocator(dialog).getByRole("textbox", { name: "Name", exact: true });
            await userEvent.clear(name());
            await userEvent.type(name(), "Reach");

            const after = await reload(before, { lostSession });
            const back = await screen.findByRole("dialog", { name: "Custom score" });
            assert.strictEqual(within(back).getByRole<HTMLInputElement>("textbox", { name: "Name" }).value, "Reach");
            after.view.unmount();
        });

        it("keeps the Notes place's Sort the reader picked", async () => {
            const before = await openAutosaved("Les Miserables");
            const { session } = await elementNow();
            session.notes.add({ text: "first", targets: [{ graph: true }] });
            session.notes.add({ text: "second", targets: [{ graph: true }] });
            await userEvent.click(page.getByRole("button", { name: "Notes", exact: true }));
            await waitFor(() => {
                assert.deepEqual(notesListed(), ["second", "first"]);
            });
            // Sort is grouped buttons (the input rules).
            await userEvent.click(page.getByRole("radiogroup", { name: "Sort" }).getByText("Oldest", { exact: true }));
            await waitFor(() => {
                assert.deepEqual(notesListed(), ["first", "second"]);
            });

            const after = await reload(before, { lostSession });
            await waitFor(() => {
                assert.deepEqual(notesListed(), ["first", "second"]);
            });
            const sort = screen.getByRole("radiogroup", { name: "Sort" });
            assert.isTrue(within(sort).getByRole("radio", { name: "Oldest" }).matches(":checked"));
            after.view.unmount();
        });

        it("reopens a selection workspace with the card the reader folded and the Preview they picked", async () => {
            const before = await openAutosaved("Les Miserables");
            const ws = await newDegreeFilter();
            await userEvent.click(page.elementLocator(ws).getByText("Styled", { exact: true }));
            await userEvent.click(
                page.elementLocator(cardA()).getByRole("button", { name: "Collapse A", exact: true }),
            );
            await waitFor(() => {
                assert.isTrue("folded" in cardA().dataset);
            });

            const after = await reload(before, { lostSession });
            await waitFor(() => {
                assert.isTrue("folded" in cardA().dataset, "card A is still folded");
            });
            const preview = screen.getByRole("radiogroup", { name: "Preview" });
            assert.isTrue(within(preview).getByRole("radio", { name: "Styled" }).matches(":checked"));
            after.view.unmount();
        });

        it("reopens a selection workspace on the step the reader was adding", async () => {
            const before = await openAutosaved("Les Miserables");
            await newDegreeFilter();
            await userEvent.click(page.elementLocator(cardA()).getByRole("button", { name: "Condition", exact: true }));
            await screen.findByRole("combobox", { name: "Find attributes, results" });

            const after = await reload(before, { lostSession });
            await screen.findByRole("combobox", { name: "Find attributes, results" });
            assert.isNotNull(cardA().querySelector('[data-new-step] [data-op="keep"]'), "the Keep step is back");
            after.view.unmount();
        });

        it("reopens the shader editor a layer's Shaders opened, on the code the reader typed", async () => {
            const before = await openAutosaved("Les Miserables");
            const { session } = await elementNow();
            await session.styles.add({
                name: "Busy",
                target: "node",
                selector: { match: "everything" },
                set: { "node.color": "#d55e00" },
            });
            await session.styles.settled();
            const tree = await screen.findByRole("tree", { name: "Style layers" });
            await within(tree).findByRole("treeitem", { name: /^Busy, / });
            await userEvent.click(
                page
                    .getByRole("tree", { name: "Style layers", exact: true })
                    .getByRole("treeitem", { name: /^Busy, / }),
            );
            const inspector = screen.getByRole("complementary", { name: "Inspector" });
            const style = await within(inspector).findByRole("tab", { name: "Style" });
            if (style.getAttribute("aria-selected") !== "true") {
                await userEvent.click(
                    page
                        .getByRole("complementary", { name: "Inspector", exact: true })
                        .getByRole("tab", { name: "Style", exact: true }),
                );
            }
            await newShaderFromList("node");
            await shaderCode();
            await userEvent.fill(SHADER_BOX, TYPED_SHADER);

            const after = await reload(before, { lostSession });
            assert.strictEqual(codeOf(await shaderCode()), TYPED_SHADER);
            // Opened from the layer's list again: its Add puts the shader on the layer.
            const dialog = screen.getByRole("dialog", { name: "New shader" });
            assert.isNotNull(within(dialog).queryByRole("button", { name: "Add" }));
            assert.isNull(within(dialog).queryByRole("button", { name: "Add to project" }));
            after.view.unmount();
        });

        it("reopens the shader editor the Background opened, on the code the reader typed", async () => {
            const before = await openAutosaved("Les Miserables");
            await userEvent.click(page.getByRole("button", { name: "Graph settings", exact: true }));
            const inspector = await screen.findByRole("complementary", { name: "Inspector" });
            await within(inspector).findByRole("tab", { name: "Style", selected: true });
            await screen.findByRole("button", { name: "Add to background" });
            await userEvent.click(page.getByRole("button", { name: "Add to background", exact: true }));
            await screen.findByRole("menuitem", { name: /^Shader/ });
            await userEvent.click(page.getByRole("menuitem", { name: /^Shader/ }));
            await screen.findByTestId("shader-gallery", {});
            await userEvent.click(
                page.getByTestId("shader-gallery").getByRole("button", { name: "New shader...", exact: true }),
            );
            await shaderCode();
            await userEvent.fill(SHADER_BOX, TYPED_SHADER);

            const after = await reload(before, { lostSession });
            assert.strictEqual(codeOf(await shaderCode()), TYPED_SHADER);
            const dialog = screen.getByRole("dialog", { name: "New shader" });
            assert.isNotNull(within(dialog).queryByRole("button", { name: "Add" }));
            assert.isNull(within(dialog).queryByRole("button", { name: "Add to project" }));
            after.view.unmount();
        });

        it("reopens Load custom model on the address the reader loaded, whose Enter brings the model back with its Name", async () => {
            const url = "https://models.example.com/reload/quad.glb";
            serveQuad(url);
            const before = await openAutosaved("Les Miserables");
            const custom = page.getByRole("dialog", { name: "Load custom model", exact: true });
            await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
            await screen.findByRole("menuitem", { name: "Add custom model..." });
            await userEvent.click(page.getByRole("menuitem", { name: "Add custom model...", exact: true }));
            const dialog = await screen.findByRole("dialog", { name: "Load custom model" });
            await userEvent.type(custom.getByRole("textbox", { name: "Model address", exact: true }), `${url}{Enter}`);
            await within(dialog).findByRole("textbox", { name: "Name" });
            const name = custom.getByRole("textbox", { name: "Name", exact: true });
            await userEvent.clear(name);
            await userEvent.type(name, "Panel");

            // The loaded file cannot come back: the dialog reopens on its address, and Name with it once
            // the reader loads that again.
            const after = await reload(before, {
                lostSession,
                lost: ["region: Details", "region: Files", "value: Name = Panel", `value: Model address = ${url}`],
            });
            const back = await screen.findByRole("dialog", { name: "Load custom model" });
            const address = within(back).getByRole<HTMLInputElement>("textbox", { name: "Model address" });
            assert.strictEqual(address.value, url);
            await userEvent.click(custom.getByRole("textbox", { name: "Model address", exact: true }));
            await userEvent.keyboard("{Enter}");
            assert.strictEqual(
                (await within(back).findByRole<HTMLInputElement>("textbox", { name: "Name" })).value,
                "Panel",
            );
            after.view.unmount();
        });

        it("reopens a source's rename on the name the reader was typing, which Enter still applies", async () => {
            const before = await openAutosaved("Les Miserables");
            await userEvent.click(page.getByRole("button", { name: "Data", exact: true }));
            const entry = await waitFor(() => {
                const found = document.querySelector<HTMLElement>(".dp-source-entry");
                assert.isNotNull(found, "the source's entry is drawn");
                return found;
            });
            const name = entry.getAttribute("aria-label") ?? "";
            const row = page.getByRole("listitem", { name, exact: true });
            await userEvent.hover(row);
            await userEvent.click(row.getByRole("button", { name: `${name} menu`, exact: true }));
            await userEvent.click(page.getByRole("menuitem", { name: "Rename", exact: true }));
            await screen.findByRole("textbox", { name: "Source name" });
            const field = page.getByRole("textbox", { name: "Source name", exact: true });
            await userEvent.fill(field, "Characters");

            const after = await reload(before, { lostSession });
            const back = await screen.findByRole<HTMLInputElement>("textbox", { name: "Source name" });
            assert.strictEqual(back.value, "Characters");
            await userEvent.click(field);
            await userEvent.keyboard("{Enter}");
            await screen.findByRole("listitem", { name: "Characters" });
            after.view.unmount();
        });

        it("reopens a chat's rename in the chat list on the name the reader was typing, which Enter still applies", async () => {
            await new Promise((resolve) => {
                indexedDB.deleteDatabase("graphty-ai").onsuccess = resolve;
            });
            // Kept on this device, so the assistant is set up after the tab's session storage goes too.
            writeAssistantChoice({ provider: "mock", model: "mock", remember: true });
            scriptEnable((config) => ({ ...config, providerInstance: new MockLlmProvider() }));
            const before = await openAutosaved("Florentine families");
            await userEvent.click(page.getByRole("button", { name: "Assistant", exact: true }));
            await screen.findByRole("textbox", { name: "Message the assistant" });
            await userEvent.click(page.getByRole("textbox", { name: "Message the assistant", exact: true }));
            await userEvent.keyboard("First talk{Enter}");
            await screen.findByText("This is a mock response.");
            await screen.findByRole("button", { name: "Send" });
            await userEvent.click(page.getByRole("button", { name: /^Chats/ }));
            await screen.findByRole("button", { name: "First talk menu" });
            await userEvent.click(page.getByRole("button", { name: "First talk menu", exact: true }));
            await userEvent.click(page.getByRole("menuitem", { name: /^Rename/ }));
            await screen.findByRole("textbox", { name: "Chat name" });
            const field = page.getByRole("textbox", { name: "Chat name", exact: true });
            await userEvent.fill(field, "Departments");

            const after = await reload(before, { lostSession });
            const back = await screen.findByRole<HTMLInputElement>("textbox", { name: "Chat name" });
            assert.strictEqual(back.value, "Departments");
            await userEvent.click(field);
            await userEvent.keyboard("{Enter}");
            await screen.findByRole("button", { name: "Departments" });
            after.view.unmount();
        });

        it("puts back the text the reader typed in the find box, which still finds and picks", async () => {
            const before = await openAutosaved("Les Miserables");
            await screen.findByRole("combobox", { name: "Find" });
            await userEvent.click(page.getByRole("combobox", { name: "Find", exact: true }));
            await userEvent.keyboard("Valjean");
            await screen.findByRole("listbox", { name: "Find results" });

            const after = await reload(before, { lostSession });
            const back = await screen.findByRole<HTMLInputElement>("combobox", { name: "Find" });
            await waitFor(() => {
                assert.strictEqual(back.value, "Valjean");
            });
            const { session } = await elementNow();
            await userEvent.click(page.getByRole("combobox", { name: "Find", exact: true }));
            await screen.findByRole("listbox", { name: "Find results" });
            // Enter picks the first row, the node Valjean.
            await userEvent.keyboard("{Enter}");
            await waitFor(() => {
                assert.lengthOf(session.selection.nodes, 1);
            });
            after.view.unmount();
        });
        it("reopens a layer's condition cards on the number, date and value search the reader typed", async () => {
            const before = await openAutosaved("Les Miserables");
            const region = await openWhichNodes();
            await addCondition(region, "score");
            await addCondition(region, "joined");
            await addCondition(region, "team");
            // Looked up on the page each time: an edit draws the cards again.
            // Each card holds a value first: a card with none yet is not written to the layer.
            const before2005 = page.getByRole("combobox", { name: "joined before, a date or a year", exact: true });
            await userEvent.click(before2005);
            // Leaving the box commits it; Enter would close the cards.
            await userEvent.keyboard("2005");
            await userEvent.click(page.getByRole("checkbox", { name: /^t0, / }));
            // Text that names no date stays in its box, refused when focus leaves it.
            await userEvent.click(before2005);
            await userEvent.keyboard("{Control>}a{/Control}Spring");
            await userEvent.click(page.getByRole("textbox", { name: "Search team", exact: true }));
            await userEvent.keyboard("t1");
            // Typed and not committed: neither Enter nor leaving the box.
            await userEvent.click(page.getByRole("textbox", { name: "score from, number", exact: true }));
            await userEvent.keyboard("{Control>}a{/Control}5");

            const after = await reload(before, { lostSession });
            const back = await screen.findByRole("group", { name: "Which nodes" });
            const card = (name: string): HTMLElement =>
                within(back).getByRole("group", { name: new RegExp(`^${name}(,|$)`) });
            await waitFor(() => {
                assert.strictEqual(
                    within(card("score")).getByRole<HTMLInputElement>("textbox", { name: "score from, number" }).value,
                    "5",
                );
            });
            assert.strictEqual(
                within(card("joined")).getByRole<HTMLInputElement>("combobox", {
                    name: "joined before, a date or a year",
                }).value,
                "Spring",
            );
            assert.strictEqual(
                within(card("team")).getByRole<HTMLInputElement>("textbox", { name: "Search team" }).value,
                "t1",
            );
            after.view.unmount();
        });

        it("reopens a layer's condition cards with the cards that have no value yet, in their order", async () => {
            const before = await openAutosaved("Les Miserables");
            const region = await openWhichNodes();
            // Neither card is given a value, so neither is written to the layer.
            await addCondition(region, "joined");
            await addCondition(region, "score");

            const after = await reload(before, { lostSession });
            const back = await screen.findByRole("group", { name: "Which nodes" });
            // Both cards, in the order they were added: joined, then score.
            await waitFor(() => {
                const cards = within(back).getAllByRole("group", { name: /^(joined|score)(,|$)/ });
                assert.lengthOf(cards, 2);
                assert.strictEqual(cards[0], within(back).getByRole("group", { name: /^joined(,|$)/ }));
            });
            after.view.unmount();
        });

        it("reopens a new label's words box on the words the reader was typing, which Enter still writes", async () => {
            const before = await openAutosaved("Les Miserables");
            const { text } = await openBusyText();
            await userEvent.click(
                page.elementLocator(text()).getByRole("button", { name: "Add to node text", exact: true }),
            );
            await userEvent.click(page.getByRole("menuitem", { name: /^Label(?! at )/ }));
            const list = await findValuePicker();
            await userEvent.click(page.elementLocator(list).getByRole("option", { name: "Fixed text", exact: true }));
            await within(text()).findByRole("textbox", { name: "Node label text" });
            await userEvent.keyboard("Hello");

            const after = await reload(before, { lostSession });
            const back = await screen.findByRole<HTMLInputElement>("textbox", { name: "Node label text" });
            assert.strictEqual(back.value, "Hello");
            const reopened = (await elementNow()).session;
            assert.isUndefined(busyLabel(reopened), "nothing is written before Enter");
            await userEvent.click(page.getByRole("textbox", { name: "Node label text", exact: true }));
            await userEvent.keyboard("{Enter}");
            await waitFor(() => {
                assert.strictEqual(busyLabel(reopened), "Hello");
            });
            after.view.unmount();
        });

        it("reopens a label's settings, and its words box on the words the reader was typing", async () => {
            const before = await openAutosaved("Les Miserables");
            const { text } = await openBusyText({ "node.label": "Hello" });
            await userEvent.click(
                page.elementLocator(text()).getByRole("button", { name: "Node label settings", exact: true }),
            );
            await screen.findByRole("dialog", { name: "Label settings" });

            const middle = await reload(before, { lostSession });
            await screen.findByRole("dialog", { name: "Label settings" });
            await userEvent.keyboard("{Escape}");
            await waitFor(() => {
                assert.isNull(screen.queryByRole("dialog", { name: "Label settings" }));
            });
            await userEvent.click(page.getByRole("textbox", { name: "Node label text", exact: true }));
            await userEvent.keyboard("{Control>}a{/Control}Bye");

            const after = await reload(middle, { lostSession });
            const back = await screen.findByRole<HTMLInputElement>("textbox", { name: "Node label text" });
            assert.strictEqual(back.value, "Bye");
            after.view.unmount();
        });

        it("reopens a bound size's binding pop-out, and its Range on the one end the reader gave", async () => {
            const before = await openAutosaved("Paper citations");
            await openBusyText({}, { "node.size": { by: "data.year" } });
            const tab = await screen.findByTestId("style-tab");
            const size = page.elementLocator(tab).getByRole("button", { name: /^Node size: / });
            await userEvent.click(size);
            await screen.findByRole("dialog", { name: /^Size by / });

            const middle = await reload(before, { lostSession });
            const popover = await screen.findByRole("dialog", { name: /^Size by / });
            await userEvent.click(page.elementLocator(popover).getByLabelText("Size from", { exact: true }));
            // Tab gives the end, and moves on to Size to.
            await userEvent.keyboard("{Control>}a{/Control}2{Tab}");

            const after = await reload(middle, { lostSession });
            const back = await screen.findByRole("dialog", { name: /^Size by / });
            const from = within(back).getByLabelText<HTMLInputElement>("Size from");
            assert.strictEqual(from.value, "2");
            const reopened = (await elementNow()).session;
            const binding = (): unknown =>
                reopened.styles.list().find((each) => each.name === "Busy")?.encode?.["node.size"];
            assert.notProperty(binding(), "range", "one end alone writes nothing");
            await userEvent.click(page.elementLocator(back).getByLabelText("Size to", { exact: true }));
            await userEvent.keyboard("{Control>}a{/Control}6{Tab}");
            await waitFor(() => {
                assert.deepEqual((binding() as { range?: unknown }).range, [2, 6], "both ends written together");
            });
            after.view.unmount();
        });

        it("reopens a binding's group list as left: the whole list, its search, and a group's detail with its Name typed", async () => {
            const before = await openAutosaved("Les Miserables");
            const { session } = await elementNow();
            await session.data.updateNodes(
                session.data.nodes().map((node, at) => ({ id: node.id, values: { team: `t${String(at % 12)}` } })),
            );
            await session.data.setType({ kind: "node", name: "team" }, "category");
            await openBusyText({}, { "node.shape": { by: "data.team" } });
            const tab = await screen.findByTestId("style-tab");
            await userEvent.click(page.elementLocator(tab).getByRole("button", { name: /^Node shape: / }));
            const popover = await screen.findByRole("dialog", { name: /^Shape by / });
            await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "4 more", exact: true }));
            await userEvent.type(page.elementLocator(popover).getByRole("textbox", { name: /groups$/ }), "t1");

            const middle = await reload(before, { lostSession });
            const list = await screen.findByRole("dialog", { name: /^Shape by / });
            const search = await within(list).findByRole<HTMLInputElement>("textbox", { name: /groups$/ });
            assert.strictEqual(search.value, "t1");
            assert.isNotNull(within(list).queryByRole("button", { name: "Show the first 8" }), "the whole list");
            assert.isNotNull(within(list).queryByRole("combobox", { name: "No value" }), "the list has No value");
            await userEvent.click(page.elementLocator(list).getByCss('[data-group-row="t1"] [data-group-name]'));
            const detail = await screen.findByRole("group", { name: "t1 properties" });
            const name = page.elementLocator(detail).getByRole("textbox", { name: /^Name of .* t1$/ });
            await userEvent.clear(name);
            await userEvent.type(name, "Bishops");

            const after = await reload(middle, { lostSession });
            const back = await screen.findByRole("group", { name: "t1 properties" });
            const typed = within(back).getByRole<HTMLInputElement>("textbox", { name: /^Name of .* t1$/ });
            assert.strictEqual(typed.value, "Bishops");
            assert.isNull(screen.queryByRole("combobox", { name: "No value" }), "the detail has the popover");
            const reopened = (await elementNow()).session;
            assert.isUndefined(reopened.data.valueLabels("data.team").get("t1"), "typing alone names nothing");
            await userEvent.click(page.elementLocator(back).getByRole("textbox", { name: /^Name of .* t1$/ }));
            await userEvent.keyboard("{Enter}");
            await waitFor(() => {
                assert.strictEqual(reopened.data.valueLabels("data.team").get("t1"), "Bishops");
            });
            after.view.unmount();
        });

        it("reopens several layers' binding pop-out as left: by Layer, then on the value of the data picked in it", async () => {
            const before = await openAutosaved("Les Miserables");
            const { session } = await openBusyText();
            await selectWithTwin(session, "Busy");
            const fill = await styleLine("node.color");
            await userEvent.hover(fill);
            await userEvent.click(
                page.elementLocator(fill).getByRole("button", { name: "Node color by attribute", exact: true }),
            );
            await screen.findByRole("dialog", { name: "Node color by attribute" });
            await userEvent.click(page.getByRole("option", { name: /^Each layer's own value/ }));
            await screen.findByRole("dialog", { name: "Color from each layer" });

            const middle = await reload(before, { lostSession });
            const byLayer = await screen.findByRole("dialog", { name: "Color from each layer" });
            await userEvent.click(
                page.elementLocator(byLayer).getByRole("button", { name: "Change source", exact: true }),
            );
            await userEvent.click(page.getByRole("option", { name: /^Node id\b/ }));
            await screen.findByRole("dialog", { name: /^Color by / });

            const after = await reload(middle, { lostSession });
            await screen.findByRole("dialog", { name: /^Color by / });
            await userEvent.click(page.getByRole("button", { name: /^Close Color by / }));
            const reopened = (await elementNow()).session;
            await waitFor(() => {
                assert.isNull(screen.queryByRole("dialog", { name: /^Color by / }));
                for (const name of ["Busy", "Busy too"]) {
                    const binding = reopened.styles.list().find((each) => each.name === name)?.encode?.["node.color"];
                    assert.isTrue(binding !== undefined && "by" in binding, `${name} holds its own copy`);
                }
            });
            after.view.unmount();
        });

        it("reopens several layers' shared binding pop-out on the Range the reader gave, written when it closes", async () => {
            const before = await openAutosaved("Paper citations");
            const { session } = await openBusyText({}, { "node.size": { by: "data.year" } });
            await session.styles.add({
                name: "Busy too",
                target: "node",
                selector: { match: "everything" },
                set: { "node.color": "#d55e00" },
                encode: { "node.size": { by: "data.year" } },
            });
            await session.styles.settled();
            const tree = await screen.findByRole("tree", { name: "Style layers" });
            await userEvent.keyboard("{Control>}");
            await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Busy too, / }));
            await userEvent.keyboard("{/Control}");
            const size = await styleLine("node.size");
            await userEvent.click(page.elementLocator(size).getByRole("button", { name: /^Node size: / }));
            const popover = await screen.findByRole("dialog", { name: /^Size by / });
            await userEvent.click(page.elementLocator(popover).getByLabelText("Size from", { exact: true }));
            await userEvent.keyboard("{Control>}a{/Control}2{Tab}{Control>}a{/Control}6{Tab}");

            const after = await reload(before, { lostSession });
            const back = await screen.findByRole("dialog", { name: /^Size by / });
            assert.strictEqual(within(back).getByLabelText<HTMLInputElement>("Size from").value, "2");
            assert.strictEqual(within(back).getByLabelText<HTMLInputElement>("Size to").value, "6");
            const reopened = (await elementNow()).session;
            const ranges = (): unknown[] =>
                ["Busy", "Busy too"].map(
                    (name) =>
                        (
                            reopened.styles.list().find((each) => each.name === name)?.encode?.["node.size"] as
                                { range?: unknown } | undefined
                        )?.range,
                );
            assert.notDeepEqual(
                ranges(),
                [
                    [2, 6],
                    [2, 6],
                ],
                "held until the pop-out closes",
            );
            await userEvent.click(page.getByRole("button", { name: /^Close Size by / }));
            await waitFor(() => {
                assert.deepEqual(ranges(), [
                    [2, 6],
                    [2, 6],
                ]);
            });
            after.view.unmount();
        });

        it("reopens a selection step on the number the reader typed and the Edges where ... they picked", async () => {
            const before = await openAutosaved("Les Miserables");
            await newDegreeFilter();
            await userEvent.click(page.getByRole("button", { name: "Settings for Degree", exact: true }));
            const settings = await screen.findByRole("dialog", { name: "Degree" });
            await userEvent.click(page.elementLocator(settings).getByText("Edges where ...", { exact: true }));
            await screen.findByRole("button", { name: "Edge value: none" });
            const from = page
                .elementLocator(cardA())
                .getByRole("textbox", { name: "Degree from, number", exact: true });
            await userEvent.click(from);
            await userEvent.keyboard("{Control>}a{/Control}7");

            const after = await reload(before, { lostSession });
            await screen.findByRole("button", { name: "Edge value: none" });
            await waitFor(() => {
                assert.strictEqual(
                    within(cardA()).getByRole<HTMLInputElement>("textbox", { name: "Degree from, number" }).value,
                    "7",
                );
            });
            after.view.unmount();
        });

        describe("with styles from files on, whose Style tab draws every property's own field", () => {
            withFeatures([]);

            it("puts back the words typed in a property row's text field, which Enter then writes", async () => {
                const before = await openAutosaved("Les Miserables");
                const { session } = await elementNow();
                await session.styles.add({
                    name: "Busy",
                    target: "node",
                    selector: { match: "everything" },
                    set: { "node.glyph": "A" },
                });
                await session.styles.settled();
                const tree = await screen.findByRole("tree", { name: "Style layers" });
                await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Busy, / }));
                const field = page.elementLocator(await styleLine("node.glyph")).getByRole("textbox");
                await userEvent.click(field);
                await userEvent.keyboard("{Control>}a{/Control}Z");

                const after = await reload(before, { lostSession });
                const back = await styleLine("node.glyph");
                const box = within(back).getByRole<HTMLInputElement>("textbox");
                assert.strictEqual(box.value, "Z");
                assert.strictEqual(
                    (await elementNow()).session.styles.list().find((each) => each.name === "Busy")?.set?.[
                        "node.glyph"
                    ],
                    "A",
                    "nothing is written until the reader commits",
                );
                await userEvent.click(page.elementLocator(back).getByRole("textbox"));
                await userEvent.keyboard("{End}{Enter}");
                const reopened = (await elementNow()).session;
                await waitFor(() => {
                    assert.strictEqual(
                        reopened.styles.list().find((each) => each.name === "Busy")?.set?.["node.glyph"],
                        "Z",
                    );
                });
                after.view.unmount();
            });

            it("puts back the words typed in a binding's one value for no value", async () => {
                const before = await openAutosaved("Paper citations");
                const { session } = await elementNow();
                await session.styles.add({
                    name: "Busy",
                    target: "node",
                    selector: { match: "everything" },
                    encode: { "node.glyph": { by: "data.year", missing: { value: "A" } } },
                });
                await session.styles.settled();
                const tree = await screen.findByRole("tree", { name: "Style layers" });
                await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Busy, / }));
                const glyph = await styleLine("node.glyph");
                await userEvent.click(page.elementLocator(glyph).getByRole("button", { name: /^Node glyph: / }));
                const popover = await screen.findByRole("dialog", { name: /^Glyph by / });
                await userEvent.click(
                    page.elementLocator(popover).getByRole("textbox", { name: "Value", exact: true }),
                );
                await userEvent.keyboard("{Control>}a{/Control}Z");

                const after = await reload(before, { lostSession });
                const back = await screen.findByRole("dialog", { name: /^Glyph by / });
                assert.strictEqual(within(back).getByRole<HTMLInputElement>("textbox", { name: "Value" }).value, "Z");
                after.view.unmount();
            });
        });
    });
}
