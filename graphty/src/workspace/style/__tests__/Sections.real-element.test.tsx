/**
 * The Style tab's sections on the REAL graphty-element, driven by real input (the owner's style
 * panel design, 2026-10-13): a section lists only what the layer sets; "+" ("Add to <section>")
 * adds a property waiting for a value, writing nothing, with focus in it, and the minus removes
 * it, in every section; nothing a layer does not set looks like a value; Everything holds the
 * base look and its eye hides the graph; a covered row carries no caption; several rows read the
 * value the rows that set a property agree on, and say who does not set it; every eye in the tree
 * shows at rest; Everything can be neither deleted nor moved.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { Channel } from "@graphty/graphty-element/schema";
import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import lesMiserables from "../../../../public/samples/les-miserables.gml?raw";
import { withoutFeatures } from "../../../test/features";
import { findValuePicker, render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { SECTIONS } from "../words";
import { showKind } from "./kindTab";

// These tests drive the Style panel the app shows with file styles off; the panel by part of the
// drawing, which replaces the node tab with them on, is tested in PartsPanel.real-element.test.tsx.
withoutFeatures(["file-styles"]);

/** The scene: the session, the chrome store, and the Degree run's row name when it ran. */
interface Scene {
    readonly session: GraphSession;
    readonly store: WorkspaceStore;
    readonly degree?: string;
}

/**
 * Les Miserables with the starting rows holding the base look, and a "Key people" layer that sets
 * only a color on Valjean and Javert; Degree too when asked.
 * @param options - what to add.
 * @param options.degree - whether to run Degree, which colors every node.
 * @returns the scene.
 */
async function openScene({ degree = false }: { degree?: boolean } = {}): Promise<Scene> {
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
    await session.config.set({ startingRows: true, editableBase: true, runPlacement: "top" });
    const idOf = (name: string): string => String(session.data.nodes().find((n) => n.name === name)?.id);
    await session.styles.add({
        name: "Key people",
        target: "node",
        selector: { match: "ids", nodes: ["Valjean", "Javert"].map(idOf) },
        set: { "node.color": "#E8590C" },
    });
    let degreeRow: string | undefined;
    if (degree) {
        const { runId } = await session.runs.start("degree");
        await session.styles.settled();
        degreeRow = session.runs
            .bindings(runId)
            .map((id) => session.styles.get(id)?.name)
            .find((name) => name !== undefined);
    }
    await session.styles.settled();
    return { session, store, degree: degreeRow };
}

/**
 * Escapes a name for a regular expression.
 * @param name - the name.
 * @returns the pattern text.
 */
function escape(name: string): string {
    return name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/**
 * Opens a tree row's Style tab by a click on the row, and on the Style tab when it opened on Values.
 * @param name - the row's visible name.
 * @returns the Style tab.
 */
async function openStyle(name: string): Promise<HTMLElement> {
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: new RegExp(`^${escape(name)}, `) }));
    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    const style = await within(inspector).findByRole("tab", { name: "Style" });
    if (style.getAttribute("aria-selected") !== "true") {
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Style", exact: true }));
    }
    return screen.findByTestId("style-tab");
}

/**
 * One section of the open Style tab.
 * @param kind - nodes or edges.
 * @param id - the section's id.
 * @returns the section.
 */
function section(kind: "node" | "edge", id: string): HTMLElement {
    const found = screen.getByTestId("style-tab").querySelector<HTMLElement>(`[data-section="${kind}-${id}"]`);
    if (found === null) {
        throw new Error(`no ${kind} ${id} section`);
    }
    return found;
}

/**
 * Whether a section is drawn as not written: its dimmed title and "+" only.
 * @param box - the section.
 * @returns true when empty.
 */
function isEmpty(box: HTMLElement): boolean {
    return box.querySelector('[data-empty="true"]') !== null && box.querySelector(".ws-row") === null;
}

/**
 * The words the app last gave its status line.
 * @param store - the chrome store.
 * @returns what the status line says.
 */
function said(store: WorkspaceStore): string {
    return store.get().announcement;
}

/**
 * What one layer writes for a channel.
 * @param session - the session.
 * @param name - the layer's name.
 * @param channel - the channel.
 * @returns the value, or undefined.
 */
function written(session: GraphSession, name: string, channel: Channel): unknown {
    return session.styles.list().find((layer) => layer.name === name && layer.set?.[channel] !== undefined)?.set?.[
        channel
    ];
}

/**
 * The names of the nodes the renderer draws now, read from each node's render state.
 * @param session - the element's session.
 * @returns the names, sorted.
 */
function drawn(session: GraphSession): string[] {
    const element = document.querySelector("graphty-element");
    if (element === null) {
        throw new Error("no element");
    }
    return session.data
        .nodes()
        .filter((node) => element.getNode(node.id)?.getRenderState() === "visible")
        .map((node) => String(node.name))
        .sort();
}

describe("the Style tab's sections", () => {
    it("lists only what a layer sets, and draws nothing it does not set as a value", async () => {
        await openScene();
        let tab = await openStyle("Key people");
        const fill = section("node", "fill");
        assert.isNotNull(fill.querySelector('.ws-row[data-line="node.color"]'), "Fill lists Color");
        for (const spec of SECTIONS.node.filter((each) => each.id !== "fill")) {
            assert.isTrue(isEmpty(section("node", spec.id)), `${spec.title} is its dimmed title and "+"`);
            within(section("node", spec.id)).getByRole("button", { name: `Add to node ${spec.title.toLowerCase()}` });
        }
        assert.isNull(tab.querySelector('[data-group="edge"]'), "a layer on nodes has no Edges group");
        const placeholders = [...tab.querySelectorAll<HTMLInputElement>("input")].filter(
            (input) => input.placeholder !== "",
        );
        assert.deepEqual(
            placeholders.map((input) => input.placeholder),
            [],
            "no empty control shows a value",
        );
        // The color's opacity box shows the full opacity it draws at while the layer sets none.
        assert.isNull(
            tab.querySelector(
                '[data-beneath], [data-is-default="true"]:not([data-testid="compact-color-input-opacity"])',
            ),
            "no line from beneath",
        );

        tab = await openStyle("Hovered");
        assert.isNull(tab.querySelector(".ws-row"), "Hovered sets nothing");
        for (const spec of SECTIONS.node) {
            assert.isTrue(isEmpty(section("node", spec.id)), `Hovered: ${spec.title} is dimmed`);
        }

        await openStyle("Selected");
        const shape = section("node", "shape");
        assert.isNotNull(shape.querySelector('.ws-row[data-line="node.haloColor"]'), "a Halo row");
        assert.isNull(shape.querySelector('.ws-row[data-line="node.glow"]'), "Selected writes no glow");
        assert.isNull(shape.querySelector('.ws-row[data-line="node.shape"]'), "Selected writes no shape");
    });

    it.each(
        (["node", "edge"] as const).flatMap((kind) =>
            // Shaders' "+" opens the gallery: its add and remove are ShaderRows.real-element.test.tsx's.
            SECTIONS[kind]
                // Les Miserables is undirected, so Arrowheads add nothing there (tested on its own).
                .filter(
                    (spec) => spec.id !== "text" && spec.shaders !== true && !(kind === "edge" && spec.id === "ends"),
                )
                .map((spec) => [kind, spec.id, spec.title] as const),
        ),
    )("adds and removes a property in %s %s, with focus and an announcement each way", async (kind, id, title) => {
        const { session, store } = await openScene();
        await session.styles.addRow({ name: "Both", target: "both", selector: { match: "everything" } });
        await session.styles.settled();
        await openStyle("Both");
        await showKind(kind);
        const where = `${kind} ${title}`;
        await userEvent.click(
            page
                .elementLocator(section(kind, id))
                .getByRole("button", { name: `Add to ${kind} ${title.toLowerCase()}`, exact: true }),
        );
        // A "+" with one thing to add adds it at once; with more, it opens a menu.
        const items = await waitFor(() => {
            const found = screen.queryAllByRole("menuitem");
            assert.isTrue(found.length > 0 || section(kind, id).querySelector(".ws-row") !== null, where);
            return found;
        });
        const first = items[0]?.textContent ?? "its one property";
        if (items.length > 0) {
            await userEvent.click(items[0]);
        }
        const row = await waitFor(() => {
            const found = section(kind, id).querySelector<HTMLElement>(".ws-row");
            assert.isNotNull(found, `${where}: ${first} added`);
            return found;
        });
        const channel = row.dataset.line as Channel;
        // Hide is itself a value, written at once; every other property waits for one.
        const picked = channel.endsWith(".visible");
        assert.strictEqual(written(session, "Both", channel) !== undefined, picked, `${where}: written only if picked`);
        await waitFor(() => {
            assert.isTrue(row.contains(document.activeElement), `${where}: focus in the new row`);
            assert.match(said(store), picked ? / added$/ : / added: pick a value$/, where);
        });
        await userEvent.click(page.elementLocator(row).getByRole("button", { name: /^Remove / }));
        await waitFor(() => {
            assert.isTrue(isEmpty(section(kind, id)), `${where}: removed`);
            assert.equal(
                document.activeElement?.getAttribute("aria-label"),
                `Add to ${kind} ${title.toLowerCase()}`,
                `${where}: focus on "+"`,
            );
            assert.match(said(store), / removed$/, where);
        });
        assert.isUndefined(written(session, "Both", channel), `${where}: the layer no longer writes it`);
    });

    it("keeps a layer whose last property is removed, its sections all dimmed", async () => {
        const { session } = await openScene();
        await openStyle("Key people");
        const color = section("node", "fill").querySelector<HTMLElement>('.ws-row[data-line="node.color"]');
        assert.isNotNull(color);
        await userEvent.click(
            page.elementLocator(color).getByRole("button", { name: "Remove node color", exact: true }),
        );
        await waitFor(() => {
            assert.isTrue(isEmpty(section("node", "fill")), "Fill is its dimmed title and '+'");
        });
        const layer = session.styles.list().find((each) => each.name === "Key people");
        assert.isDefined(layer, "the layer is kept");
        assert.isUndefined(layer?.set);
        within(screen.getByRole("tree", { name: "Style layers" })).getByRole("treeitem", { name: /^Key people, / });
    });

    it("hands focus to the restored row, or the section's '+', on every Undo, and announces each", async () => {
        const { session, store } = await openScene();
        await openStyle("Key people");
        await userEvent.click(
            page
                .elementLocator(section("node", "shape"))
                .getByRole("button", { name: "Add to node shape", exact: true }),
        );
        await userEvent.click(page.getByRole("menuitem", { name: "Size", exact: true }));
        const row = await waitFor(() => {
            const found = section("node", "shape").querySelector<HTMLElement>('.ws-row[data-line="node.size"]');
            assert.isNotNull(found);
            assert.isTrue(found?.contains(document.activeElement), "focus in the new row");
            return found;
        });
        assert.isNotNull(row);
        // The new line's starting value is selected, so typing replaces it rather than appending.
        const field = document.activeElement as HTMLInputElement;
        assert.strictEqual(field.selectionStart, 0, "the value is selected from its start");
        assert.strictEqual(field.selectionEnd, field.value.length, "to its end");
        await userEvent.keyboard("3{Enter}");
        const set = await waitFor(() => {
            const found = section("node", "shape").querySelector<HTMLElement>('.ws-row[data-line="node.size"]');
            assert.strictEqual(written(session, "Key people", "node.size"), 3);
            return found;
        });
        (document.activeElement as HTMLElement | null)?.blur();
        if (set === null) {
            throw new Error("no size line");
        }
        await userEvent.click(page.elementLocator(set).getByRole("button", { name: "Remove node size", exact: true }));
        await waitFor(() => {
            assert.equal(document.activeElement?.getAttribute("aria-label"), "Add to node shape");
        });
        const spoken = store.get().announced;
        await userEvent.keyboard("{Control>}z{/Control}");
        const back = await waitFor(() => {
            const found = section("node", "shape").querySelector<HTMLElement>('.ws-row[data-line="node.size"]');
            assert.isNotNull(found, "Undo brings the row back");
            assert.isTrue(
                found?.querySelector(".ws-field-control")?.contains(document.activeElement),
                "focus in the restored row's field",
            );
            return found;
        });
        // Said after the frame that draws the step (useCommandKeys).
        await waitFor(() => {
            assert.match(store.get().announcement, /^Undid /, "the Undo is announced");
            assert.isAbove(store.get().announced, spoken);
        });
        within(back).getByRole("button", { name: "Remove node size" }).focus();
        const again = store.get().announced;
        await userEvent.keyboard("{Control>}z{/Control}");
        await waitFor(() => {
            assert.isTrue(isEmpty(section("node", "shape")), "Undo takes the add back");
            assert.equal(document.activeElement?.getAttribute("aria-label"), "Add to node shape", "focus on its '+'");
            assert.isAbove(store.get().announced, again, "this Undo is announced too");
        });
    });

    it("says arrowheads are not available on an undirected graph, with '+' disabled and a set one removable", async () => {
        const { session } = await openScene();
        await openStyle("Everything");
        await showKind("edge");
        // Said by the disabled '+', never as a line in the sidebar (#8739).
        assert.isNull(within(section("edge", "ends")).queryByText("Not available: undirected graph"));
        const plus = within(section("edge", "ends")).getByRole("button", { name: "Add to edge arrowheads" });
        assert.equal(plus.getAttribute("aria-disabled"), "true");
        assert.equal(plus.getAttribute("aria-description"), "Not available: undirected graph");
        assert.strictEqual(plus.getAttribute("tabindex"), "-1", "a disabled '+' is no Tab stop");
        // An arrowhead a layer already sets stays, and can be removed.
        const everything = session.styles
            .list()
            .find((layer) => layer.name === "Everything" && layer.target === "edge");
        if (everything === undefined) {
            throw new Error("no Everything edge layer");
        }
        await session.styles.update(everything.id, { set: { ...everything.set, "edge.arrowHead": "normal" } });
        const line = await waitFor(() => {
            const found = section("edge", "ends").querySelector<HTMLElement>('[data-line="edge.arrowHead"]');
            assert.isNotNull(found);
            return found;
        });
        if (line === null) {
            throw new Error("no arrowhead line");
        }
        await userEvent.hover(line);
        await userEvent.click(
            page.elementLocator(line).getByRole("button", { name: "Remove edge target end", exact: true }),
        );
        await waitFor(() => {
            assert.isUndefined(written(session, "Everything", "edge.arrowHead"));
        });
    });

    it("starts an added pattern count at 10 marks, not the floor of 2 that reads as no line", async () => {
        const { session } = await openScene();
        await openStyle("Everything");
        await showKind("edge");
        // A dashed line: the count is the pattern's own setting, so its row's "+" adds it.
        const everything = session.styles
            .list()
            .find((layer) => layer.name === "Everything" && layer.target === "edge");
        if (everything === undefined) {
            throw new Error("no Everything edge layer");
        }
        await session.styles.update(everything.id, { set: { ...everything.set, "edge.style": "dash" } });
        // Everything sets no pattern of its own, so its Pattern line arrives with this write: wait for
        // it before locating the section, whose locator is built from the text it holds now.
        await waitFor(() => {
            assert.isNotNull(section("edge", "line").querySelector('[data-line="edge.style"]'));
        });
        // The count is the only setting the pattern has: its row's "+" adds it at once.
        await userEvent.click(
            page
                .elementLocator(section("edge", "line"))
                .getByRole("button", { name: "Add to edge pattern", exact: true }),
        );
        await waitFor(() => {
            const box = section("edge", "line").querySelector<HTMLInputElement>(
                '[data-line="edge.patternCount"] input',
            );
            assert.strictEqual(box?.value, "10");
        });
        assert.isUndefined(written(session, "Everything", "edge.patternCount"), "nothing written before a value");
    });

    it("lists styles, not their settings, in '+': Halo's and Glow's settings are added from their own rows", async () => {
        const { session } = await openScene();
        await openStyle("Key people");
        const shape = (): HTMLElement => section("node", "shape");
        await userEvent.click(
            page.elementLocator(shape()).getByRole("button", { name: "Add to node shape", exact: true }),
        );
        const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
        assert.includeMembers(items, ["Glow", "Halo"], "one entry per style");
        for (const setting of ["Glow strength", "Halo size", "Halo opacity"]) {
            assert.notInclude(items, setting, `${setting} is a setting of its style, not a menu entry`);
        }
        await userEvent.click(page.getByRole("menuitem", { name: "Halo", exact: true }));
        // Halo's row has its own "+", which lists its settings by their own names.
        await userEvent.click(
            page.elementLocator(shape()).getByRole("button", { name: "Add to node halo", exact: true }),
        );
        assert.deepEqual(
            (await screen.findAllByRole("menuitem")).map((item) => item.textContent),
            ["Size", "Opacity"],
        );
        await userEvent.click(page.getByRole("menuitem", { name: "Size", exact: true }));
        await waitFor(() => {
            const rows = [...shape().querySelectorAll<HTMLElement>(".ws-row")];
            assert.deepEqual(
                rows.map((row) => row.dataset.line),
                ["node.haloColor", "node.haloScale"],
                "the size sits under its halo",
            );
            assert.equal(rows[1]?.querySelector(".ws-field-name")?.textContent, "Size");
            assert.isDefined(rows[1]?.dataset.setting, "drawn as the halo's setting");
        });

        // Removing the halo takes its settings with it, in one step.
        const people = session.styles.list().find((layer) => layer.name === "Key people");
        if (people === undefined) {
            throw new Error("no Key people layer");
        }
        await session.styles.update(people.id, {
            set: { ...people.set, "node.haloColor": "#FF0000", "node.haloScale": 2, "node.glow": "#00B4FF" },
        });
        const halo = await waitFor(() => {
            const found = shape().querySelector<HTMLElement>('.ws-row[data-line="node.haloColor"]');
            assert.isNotNull(found);
            return found;
        });
        if (halo === null) {
            throw new Error("no halo row");
        }
        await userEvent.click(page.elementLocator(halo).getByRole("button", { name: "Remove node halo", exact: true }));
        await waitFor(() => {
            assert.isUndefined(written(session, "Key people", "node.haloColor"));
            assert.isUndefined(written(session, "Key people", "node.haloScale"), "the size goes with its halo");
        });
        assert.isDefined(written(session, "Key people", "node.glow"), "another style stays");
        // Glow's strength is added from the Glow row, the only setting it has.
        await userEvent.click(
            page.elementLocator(shape()).getByRole("button", { name: "Add to node glow", exact: true }),
        );
        await waitFor(() => {
            const strength = shape().querySelector<HTMLElement>('.ws-row[data-line="node.glowStrength"]');
            assert.equal(strength?.querySelector(".ws-field-name")?.textContent, "Strength");
        });
    });

    it("sets an outline's width per layer from the Outline row, leaving another layer's outline as it was", async () => {
        const { session } = await openScene();
        const idOf = (name: string): string => String(session.data.nodes().find((n) => n.name === name)?.id);
        const people = session.styles.list().find((layer) => layer.name === "Key people");
        if (people === undefined) {
            throw new Error("no Key people layer");
        }
        await session.styles.update(people.id, { set: { ...people.set, "node.outline": "#FF0000" } });
        await session.styles.add({
            name: "Bishop",
            target: "node",
            selector: { match: "ids", nodes: [idOf("Myriel")] },
            set: { "node.outline": "#0000FF" },
        });
        await session.styles.settled();
        await openStyle("Key people");
        const shape = (): HTMLElement => section("node", "shape");
        // The width is the outline's only setting: the Outline row's "+" adds it at once.
        await userEvent.click(
            page.elementLocator(shape()).getByRole("button", { name: "Add to node outline", exact: true }),
        );
        const width = await waitFor(() => {
            const row = shape().querySelector<HTMLElement>('.ws-row[data-line="node.outlineWidth"]');
            assert.equal(row?.querySelector(".ws-field-name")?.textContent, "Width");
            const box = row?.querySelector<HTMLInputElement>("input");
            assert.isDefined(box ?? undefined);
            return box as HTMLInputElement;
        });
        await userEvent.clear(width);
        await userEvent.type(width, "3{Enter}");
        await waitFor(() => {
            assert.strictEqual(written(session, "Key people", "node.outlineWidth"), 3);
        });
        await session.styles.settled();
        assert.strictEqual(session.styles.explain({ node: idOf("Valjean") }).merged["node.outlineWidth"], 3);
        assert.isUndefined(
            session.styles.explain({ node: idOf("Myriel") }).merged["node.outlineWidth"],
            "the other layer's outline keeps the graph's width",
        );
    });

    it("an end label on an undirected graph's edges says why it is not drawn", async () => {
        const { session } = await openScene();
        await openStyle("Everything");
        await showKind("edge");
        await userEvent.click(
            page.elementLocator(section("edge", "text")).getByRole("button", { name: "Add to edge text", exact: true }),
        );
        await userEvent.click(page.getByRole("menuitem", { name: "Label at target end", exact: true }));
        await userEvent.click(
            page.elementLocator(await findValuePicker()).getByRole("option", { name: "Fixed text", exact: true }),
        );
        await within(section("edge", "text")).findByRole("textbox", { name: /text$/ });
        await userEvent.keyboard("End{Enter}");
        // Les Miserables draws no arrowheads, so the element draws the end text on no edge; the
        // sidebar says nothing about it (#8739).
        await waitFor(() => {
            assert.equal(written(session, "Everything", "edge.arrowHeadText"), "End");
        });
        assert.notInclude(section("edge", "text").textContent, "Not drawn on");
    });

    it("names a grouping's field after its method, and a covered bound row carries no caption", async () => {
        const { session } = await openScene();
        const { runId } = await session.runs.start("louvain");
        await session.styles.encode({ run: runId, channel: "node.color", name: "Groups" });
        await session.styles.add({
            name: "Cover",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#123456" },
        });
        await session.styles.settled();
        await openStyle("Groups");
        const pill = await waitFor(() => {
            const found = section("node", "fill").querySelector<HTMLElement>(".cm-var-name");
            assert.equal(found?.textContent, "Louvain", "named after the method, as the tree names runs");
            return found;
        });
        assert.isNotNull(pill);
        const color = section("node", "fill").querySelector<HTMLElement>('.ws-row[data-line="node.color"]');
        assert.notInclude(color?.textContent ?? "", "Covered by", "no covered caption");
        assert.notInclude(color?.textContent ?? "", "Painted over", "no painted-over note");
    });

    it("inside a binding, shows the palette and each group's color it paints now, though the layer set none", async () => {
        const { session } = await openScene();
        const { runId } = await session.runs.start("louvain");
        await session.styles.encode({ run: runId, channel: "node.color", name: "Groups" });
        await session.styles.settled();
        const layer = session.styles.list().find((each) => each.name === "Groups");
        const binding = layer?.encode?.["node.color"];
        assert.isFalse(typeof binding === "object" && "palette" in binding, "the layer sets no palette");
        await openStyle("Groups");
        await userEvent.click(
            await waitFor(() => within(section("node", "fill")).getByRole("button", { name: /^Node color: / })),
        );
        const dialog = await screen.findByRole("dialog");
        const palette = within(dialog).getByLabelText(/^Palette/);
        // The palette the element filled in, drawn as the unset field's placeholder (no option is
        // checked as if it were set) and marked as not set.
        assert.equal((palette as HTMLInputElement).value, "", "no palette is set here");
        assert.notEqual((palette as HTMLInputElement).placeholder, "", "the palette in use is shown");
        within(dialog).getByRole("combobox", { name: /^Palette, not set, / });
        const chips = within(dialog).getAllByTestId("compact-color-input-chip");
        assert.isAbove(chips.length, 0);
        for (const chip of chips) {
            // Each chip names the color it paints in words, never "not set" beside it or a raw hex.
            const name = chip.getAttribute("aria-label") ?? "";
            assert.match(name, / color, [a-z ]+$/, "each chip names the color it paints");
            assert.notMatch(name, /not set|#[0-9A-F]{6}/i);
        }
    });

    it("shows an added property at the one value beneath, or the element's start over values that vary, writing nothing", async () => {
        const { session, degree } = await openScene({ degree: true });
        assert.isDefined(degree);
        // Shape over the one shape beneath (Everything sets none, so the element's default): the same
        // shape, so nothing changes on the canvas.
        await openStyle("Key people");
        await userEvent.click(
            page
                .elementLocator(section("node", "shape"))
                .getByRole("button", { name: "Add to node shape", exact: true }),
        );
        await userEvent.click(page.getByRole("menuitem", { name: "Shape", exact: true }));
        const beneath = (written(session, "Everything", "node.shape") ??
            session.styles.defaultValue("node.shape")) as string;
        await waitFor(() => {
            const line = section("node", "shape").querySelector<HTMLElement>('[data-line="node.shape"]');
            assert.isNotNull(line);
            within(line).getByRole("combobox", { name: new RegExp(`, default ${beneath}$`, "i") });
        });
        assert.isUndefined(written(session, "Key people", "node.shape"), "nothing written before a pick");

        // Color over Degree's ramp: one plain color, never Degree's mapping.
        await session.styles.add({
            name: "Over degree",
            target: "node",
            selector: { match: "everything" },
            set: { "node.size": 2 },
        });
        await session.styles.settled();
        await openStyle("Over degree");
        await userEvent.click(
            page.elementLocator(section("node", "fill")).getByRole("button", { name: "Add to node fill", exact: true }),
        );
        // Fill offers Color and Picture in a menu.
        await userEvent.click(page.getByRole("menuitem", { name: "Color", exact: true }));
        await waitFor(() => {
            assert.isNotNull(section("node", "fill").querySelector('[data-line="node.color"]'));
        });
        const layer = session.styles.list().find((each) => each.name === "Over degree");
        assert.isUndefined(layer?.set?.["node.color"], "no color written before a pick");
        assert.isUndefined(layer?.encode?.["node.color"], "no mapping copied");
    });

    it("holds the base look in Everything, and its eye hides what no other shown layer paints", async () => {
        const { session } = await openScene();
        const tab = await openStyle("Everything");
        assert.isNotNull(section("node", "fill").querySelector('.ws-row[data-line="node.color"]'));
        await showKind("edge");
        assert.isNotNull(section("edge", "line").querySelector('.ws-row[data-line="edge.color"]'));
        assert.isNotNull(tab);
        await session.styles.settled();
        const all = session.data.nodes().length;
        await waitFor(() => {
            assert.lengthOf(drawn(session), all, "the graph is drawn");
        });

        const tree = screen.getByRole("tree", { name: "Style layers" });
        const everything = within(tree).getByRole("treeitem", { name: /^Everything, / });
        await userEvent.click(
            page.elementLocator(everything).getByRole("button", { name: "Hide Everything", exact: true }),
        );
        await within(everything).findByRole("button", { name: "Show Everything" });
        await session.styles.settled();
        await waitFor(() => {
            assert.deepEqual(drawn(session), ["Javert", "Valjean"], "only Key people's two nodes stay drawn");
        });

        await userEvent.click(
            page.elementLocator(everything).getByRole("button", { name: "Show Everything", exact: true }),
        );
        await session.styles.settled();
        await waitFor(() => {
            assert.lengthOf(drawn(session), all, "shown again");
        });
    });

    it("draws no caption under a set row a layer above covers", async () => {
        await openScene({ degree: true });
        await openStyle("Everything");
        const color = await waitFor(() => {
            const found = section("node", "fill").querySelector<HTMLElement>('.ws-row[data-line="node.color"]');
            assert.isNotNull(found);
            return found;
        });
        assert.notInclude(color?.textContent ?? "", "Covered by");
    });

    it("reads the value the setting rows give a property only some selected rows set, and who sets it", async () => {
        const { session } = await openScene();
        const valjean = String(session.data.nodes().find((n) => n.name === "Valjean")?.id);
        await session.styles.add({
            name: "Big",
            target: "node",
            selector: { match: "ids", nodes: [valjean] },
            set: { "node.size": 3 },
        });
        await session.styles.settled();
        const tree = await screen.findByRole("tree", { name: "Style layers" });
        const user = userEvent.setup();
        await user.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Key people, / }));
        await user.keyboard("{Control>}");
        await user.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Big, / }));
        await user.keyboard("{/Control}");
        await waitFor(() => {
            const color = section("node", "fill").querySelector<HTMLElement>('.ws-row[data-line="node.color"]');
            assert.equal(
                color?.querySelector("[data-notes]")?.getAttribute("data-notes"),
                "1 layer sets color; not set: Big",
            );
            const size = section("node", "shape").querySelector<HTMLElement>('.ws-row[data-line="node.size"]');
            assert.equal(
                size?.querySelector("[data-notes]")?.getAttribute("data-notes"),
                "1 layer sets size; not set: Key people",
            );
            assert.equal(
                size?.querySelector<HTMLInputElement>("input")?.value,
                "3",
                "the one setting row's value, as a write reaches only the rows that set it",
            );
        });
    });

    it("hides a shown row's eye at rest, names a hidden row's eye 'Show', and deletes Everything like any row", async () => {
        const { session } = await openScene();
        const tree = await screen.findByRole("tree", { name: "Style layers" });
        await userEvent.unhover(page.getByRole("tree", { name: "Style layers", exact: true }));
        const eyes = within(tree).getAllByRole("button", { name: /^(Hide|Show) / });
        assert.isAbove(eyes.length, 3);
        // As Figma's eye (owner, 2026-11-27): drawn on a hovered or focused row, or while the layer is hidden.
        await waitFor(() => {
            for (const eye of eyes) {
                const name = eye.getAttribute("aria-label") ?? "";
                assert.equal(getComputedStyle(eye).opacity, name.startsWith("Show") ? "1" : "0", `${name} at rest`);
            }
        });
        const key = within(tree).getByRole("treeitem", { name: /^Key people, / });
        await userEvent.click(page.elementLocator(key).getByRole("button", { name: "Hide Key people", exact: true }));
        await within(key).findByRole("button", { name: "Show Key people" });

        await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Everything, / }));
        await userEvent.keyboard("{Delete}");
        await session.styles.settled();
        assert.isUndefined(
            session.styles.tree().find((row) => row.name === "Everything"),
            "Delete takes Everything away",
        );
    });
});
