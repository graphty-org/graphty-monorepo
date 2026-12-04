/**
 * Two of the owner's input rules (2026-11-28), on the REAL graphty-element and real input:
 *
 * - "in the advanced icons for strips are two buttons that I can't read because they are text and the button size is
 *   very small. add a rule that buttons must use icons": the Stripes pop-over's Direction and its Stripe area's Band
 *   frame are icon buttons, each named by its tooltip, and still pick their option;
 * - "we MUST show items on different lines where the inheritance configured separately for each option": a line of two
 *   numbers (a shadow's Offset X | Y) is one setting, so typing one writes both and its one minus removes both; and
 *   two numbers a layer sets apart (a node's W and H, each of which keeps the shape's proportions while unset) are two
 *   lines, each with its own minus.
 *
 * Every other surface is swept by StylePanelV2InputRules ("Buttons showing words, not icons" and "Two settings
 * inherited apart on one line").
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { screen, waitFor, within } from "../../../test/test-utils";
import { showKind } from "./kindTab";
import { clickOption, openGraph, openGroup, openProject, openStyle, popoverLine, sectionOf } from "./v2Harness";

/**
 * The words a grouped button shows: its text without what is visually hidden (its name for a screen reader).
 * @param segment - the button's label.
 * @returns the words.
 */
function shownWords(segment: HTMLElement): string {
    const copy = segment.cloneNode(true) as HTMLElement;
    for (const hidden of copy.querySelectorAll(".mantine-VisuallyHidden-root")) {
        hidden.remove();
    }
    return copy.textContent.trim();
}

/**
 * Checks a line's grouped buttons are icons: each shows an icon and no words, and its name is its tooltip on hover.
 * @param group - the buttons' radio group.
 * @param names - the options' names, in order.
 */
async function iconButtons(group: HTMLElement, names: readonly string[]): Promise<void> {
    const radios = within(group).getAllByRole("radio");
    assert.deepEqual(
        radios.map((radio) => (radio as HTMLInputElement).labels?.[0]?.textContent.trim() ?? ""),
        [...names],
        "the options, by name",
    );
    for (const radio of radios) {
        const label = group.querySelector<HTMLElement>(`label[for="${CSS.escape(radio.id)}"]`);
        assert.isNotNull(label, "the button");
        assert.strictEqual(shownWords(label), "", "it shows no words");
        assert.isNotNull(label.querySelector("svg"), "it shows an icon");
    }
    await userEvent.hover(
        page
            .elementLocator(group)
            .getByCss(`label[for="${CSS.escape(radios[0].id)}"] span`)
            .first(),
    );
    // Its tooltip names it, in full where its name is short ("Whole node").
    await screen.findByRole("tooltip", { name: new RegExp(`^${names[0]}`) });
}

/**
 * Opens a layer with stripes, and its Stripes pop-over from the row's settings.
 * @returns the session, the layer and the pop-over.
 */
async function openStripes(): Promise<{
    session: Awaited<ReturnType<typeof openProject>>["session"];
    layer: string;
    pop: HTMLElement;
}> {
    const { session, id } = await openProject();
    await session.styles.update(id, {
        set: { "node.color": "#E8590C", "node.stripeColors": "#E69F00 #56B4E9" },
    });
    await session.styles.settled();
    const tab = await openStyle("Key people");
    await waitFor(() => {
        assert.isNotNull(sectionOf(tab, "node-fill").querySelector('[data-thing="stripes"]'), "the stripes row");
    });
    const located = page.elementLocator(sectionOf(tab, "node-fill")).getByCss('[data-thing="stripes"]');
    await userEvent.hover(located);
    await userEvent.click(located.getByRole("button", { name: /^Node stripes settings/ }));
    const pop = await waitFor(() => {
        const found = document.querySelector<HTMLElement>("[data-thing-popover]");
        assert.isNotNull(found, "the Stripes pop-over");
        return found;
    });
    return { session, layer: id, pop };
}

/**
 * Opens a row's settings pop-over on the node layer's Style tab, as a reader does.
 * @param section - the row's section.
 * @param thing - the row's thing.
 * @param name - its settings button's name.
 * @returns the pop-over's content.
 */
async function openSettings(section: string, thing: string, name: RegExp): Promise<HTMLElement> {
    const tab = await openStyle("Key people");
    await waitFor(() => {
        assert.isNotNull(sectionOf(tab, section).querySelector(`[data-thing="${thing}"]`), `the ${thing} row`);
    });
    const located = page.elementLocator(sectionOf(tab, section)).getByCss(`[data-thing="${thing}"]`);
    await userEvent.hover(located);
    await userEvent.click(located.getByRole("button", { name }));
    return waitFor(() => {
        const found = document.querySelector<HTMLElement>("[data-thing-popover]");
        assert.isNotNull(found, `the ${thing} pop-over`);
        return found;
    });
}

/**
 * A line of a surface by what it edits.
 * @param root - the surface.
 * @param line - its data-line.
 * @returns the line.
 */
async function lineOf(root: HTMLElement, line: string): Promise<HTMLElement> {
    return waitFor(() => {
        const found = root.querySelector<HTMLElement>(`.ws-row[data-line="${line}"]`);
        assert.isNotNull(found, line);
        return found;
    });
}

/** A line's number fields, set or not. */
const NUMBERS = 'input[inputmode="decimal"], input[role="spinbutton"]';

describe("Style panel v2: buttons are icons, and one inheritance a line (owner, 2026-11-28)", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("the Stripes pop-over's Direction and Band frame are icon buttons, each named by its tooltip, that still pick", async () => {
        const { session, layer, pop } = await openStripes();
        await iconButtons(await within(pop).findByRole("radiogroup", { name: /direction/i }), ["Rows", "Columns"]);
        const area = await openGroup(pop, "Stripe area");
        const frame = await within(area).findByRole("radiogroup", { name: "Band frame" });
        await iconButtons(frame, ["Whole", "Rim"]);
        await clickOption(frame, "Rim");
        await waitFor(() => {
            const held = session.styles.get(layer)?.set ?? {};
            assert.isDefined(held["node.stripeFrame" as keyof typeof held], "Rim writes a frame");
        });
    });

    it("a shader's own choices that have no icons are a drop-down, never word buttons, and picking one writes it", async () => {
        const { session, nodes } = await openGraph();
        const header = {
            id: "user/weave",
            name: "Weave",
            place: "paint",
            params: [
                {
                    name: "thread",
                    type: "enum",
                    default: "warp",
                    values: [
                        { value: "warp", label: "Warp" },
                        { value: "weft", label: "Weft" },
                    ],
                },
            ],
        };
        const added = await session.shaders.add(
            `/* graphty-shader 1\n${JSON.stringify(header)}\n*/\nvec4 shade(NodeInput n) { return n.color; }\n`,
        );
        assert.isTrue(added.ok, JSON.stringify(added));
        await session.styles.update(nodes, {
            set: { ...session.styles.get(nodes)?.set, "node.shaders": [{ shader: "user/weave" }] },
        });
        await session.styles.settled();
        const tab = await openStyle("Key people");
        const row = await waitFor(() => {
            const found = sectionOf(tab, "node-effects").querySelector<HTMLElement>('[data-shader="user/weave"]');
            assert.isNotNull(found, "the shader's row");
            return found;
        });
        await userEvent.click(page.elementLocator(row).getByRole("button", { name: / settings/ }));
        const pop = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-thing-popover]");
            assert.isNotNull(found?.querySelector('.ws-row[data-option="thread"]'), "the Thread line");
            return found as HTMLElement;
        });
        const line = pop.querySelector<HTMLElement>('.ws-row[data-option="thread"]') as HTMLElement;
        assert.isNull(within(line).queryByRole("radiogroup"), "no grouped buttons showing words");
        await userEvent.click(page.elementLocator(line).getByRole("combobox").first());
        await userEvent.click(page.getByRole("option", { name: "Weft", exact: true }));
        await waitFor(() => {
            const uses = session.styles.get(nodes)?.set?.["node.shaders"] as
                readonly { readonly shader: string; readonly params?: Readonly<Record<string, unknown>> }[] | undefined;
            assert.equal(uses?.[0]?.params?.thread, "weft", "the choice picked is written");
        });
    });

    it("a shadow's Offset X | Y is one setting: typing X writes X and Y, and its one minus removes both", async () => {
        const { session, nodes } = await openGraph();
        await session.styles.update(nodes, {
            set: { ...session.styles.get(nodes)?.set, "node.shadowColor": "#000000" },
        });
        await session.styles.settled();
        const pop = await openSettings("node-effects", "shadow", /^Node drop shadow settings/);
        const line = await lineOf(pop, "node.shadowOffsetX");
        assert.lengthOf(line.querySelectorAll(NUMBERS), 2, "X and Y share the line while they are one setting");
        await userEvent.click(
            page.elementLocator(pop).getByCss(`.ws-row[data-line="node.shadowOffsetX"] :is(${NUMBERS})`).first(),
        );
        await userEvent.keyboard("{Control>}a{/Control}3{Enter}");
        await waitFor(() => {
            const set = session.styles.get(nodes)?.set ?? {};
            assert.strictEqual(set["node.shadowOffsetX"], 3, "X as typed");
            assert.isDefined(set["node.shadowOffsetY"], "Y written with it, as it was drawn");
        });

        await waitFor(() => {
            assert.isNotNull(
                pop.querySelector('.ws-row[data-line="node.shadowOffsetX"] button[aria-label^="Remove "]'),
                "the line's minus",
            );
        });
        const offset = page.elementLocator(pop).getByCss('.ws-row[data-line="node.shadowOffsetX"]');
        await userEvent.hover(offset);
        await userEvent.click(offset.getByCss('button[aria-label^="Remove "]'));
        await waitFor(() => {
            const set = session.styles.get(nodes)?.set ?? {};
            assert.isUndefined(set["node.shadowOffsetX"], "X removed");
            assert.isUndefined(set["node.shadowOffsetY"], "Y removed with it");
        });
    });

    it("a node's W and H, which a layer sets apart (unset, each keeps the shape's proportions), are two lines, each with its own minus", async () => {
        const { session, nodes } = await openGraph();
        // As a file may write it: the width alone.
        await session.styles.update(nodes, { set: { ...session.styles.get(nodes)?.set, "node.width": 2 } });
        await session.styles.settled();
        const pop = await openSettings("node-shape", "size", /^Node size settings/);
        const width = await lineOf(pop, "node.width");
        const height = await lineOf(pop, "node.height");
        assert.notStrictEqual(width, height, "two lines");
        assert.lengthOf(width.querySelectorAll(NUMBERS), 1, "the width line holds the width alone");
        assert.lengthOf(height.querySelectorAll(NUMBERS), 1, "the height line holds the height alone");
        assert.isNotNull(width.querySelector('button[aria-label^="Remove "]'), "the width has its own minus");
        assert.isNull(height.querySelector('button[aria-label^="Remove "]'), "the height, not set here, has none");
    });

    it("a node's Fill color carries no opacity: Opacity is a line of its own in the Fill pop-over, with its own minus", async () => {
        const { session, nodes } = await openGraph();
        const tab = await openStyle("Key people");
        const fill = await waitFor(() => {
            const found = sectionOf(tab, "node-fill").querySelector<HTMLElement>('[data-thing="fill"]');
            assert.isNotNull(found, "the Fill row");
            return found;
        });
        assert.isNull(fill.querySelector(".cm-paint-opacity"), "the color has no opacity box");
        const pop = await openSettings("node-fill", "fill", /^Node fill settings/);
        const line = await popoverLine(pop, '.ws-row[data-line="node.opacity"]');
        assert.isNull(line.querySelector(".cm-paint-opacity"), "the Opacity line is not a color");
        await userEvent.click(
            page.elementLocator(pop).getByCss(`.ws-row[data-line="node.opacity"] :is(${NUMBERS})`).first(),
        );
        await userEvent.keyboard("{Control>}a{/Control}50{Enter}");
        await waitFor(() => {
            const set = session.styles.get(nodes)?.set ?? {};
            assert.strictEqual(set["node.opacity"], 0.5, "the opacity as typed");
        });
        const opacity = page.elementLocator(pop).getByCss('.ws-row[data-line="node.opacity"]');
        await userEvent.hover(opacity);
        await userEvent.click(opacity.getByCss('button[aria-label^="Remove "]'));
        await waitFor(() => {
            const set = session.styles.get(nodes)?.set ?? {};
            assert.isUndefined(set["node.opacity"], "the opacity removed");
            assert.isDefined(set["node.color"], "the color kept");
        });
    });

    it("an edge's solid Line color carries no opacity: Opacity is a line of its own in the Line pop-over", async () => {
        await openGraph();
        const tab = await openStyle("Links");
        await showKind("edge");
        const row = await waitFor(() => {
            const found = sectionOf(tab, "edge-line").querySelector<HTMLElement>('[data-thing="line"]');
            assert.isNotNull(found, "the Line row");
            return found;
        });
        assert.isNull(row.querySelector(".cm-paint-opacity"), "the color has no opacity box");
        const located = page.elementLocator(sectionOf(tab, "edge-line")).getByCss('[data-thing="line"]');
        await userEvent.hover(located);
        await userEvent.click(located.getByRole("button", { name: /^Edge line settings/ }));
        const pop = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-thing-popover]");
            assert.isNotNull(found, "the Line pop-over");
            return found;
        });
        const line = await popoverLine(pop, '.ws-row[data-line="edge.opacity"]');
        assert.isNull(line.querySelector(".cm-paint-opacity"), "the Opacity line is not a color");
    });
});
