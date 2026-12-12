/**
 * The app's batched drawing (issue #3247), on the real element: the workspace draws every graph with
 * the batched render path and raised limits, and a reader turns Blending off in Line's settings,
 * which the layer then holds.
 */

import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import lesMiserables from "../../../public/samples/les-miserables.gml?raw";
import { render, screen, waitFor, within } from "../../test/test-utils";
import { createWorkspaceStore } from "../state/store";
import { showKind } from "../style/__tests__/kindTab";
import { popoverLine } from "../style/__tests__/v2Harness";
import { Workspace } from "../Workspace";

/**
 * Renders the workspace over Les Miserables with a layer on both kinds, and opens its Style tab on
 * the edges.
 * @returns the session.
 */
async function openEdgeStyle(): Promise<GraphSession> {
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
    await session.config.set({ startingRows: true, hideUnpainted: true });
    await session.styles.addRow({ name: "Both", target: "both", selector: { match: "everything" } });
    await session.styles.settled();
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Both, / }));
    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    const style = await within(inspector).findByRole("tab", { name: "Style" });
    if (style.getAttribute("aria-selected") !== "true") {
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Style", exact: true }));
    }
    await screen.findByTestId("style-tab");
    await showKind("edge");
    return session;
}

/**
 * The edges' Line section.
 * @returns it.
 */
function line(): HTMLElement {
    const found = screen.getByTestId("style-tab").querySelector<HTMLElement>('[data-section="edge-line"]');
    if (found === null) {
        throw new Error("no edge line section");
    }
    return found;
}

/**
 * The workspace's element.
 * @returns it.
 */
function element(): HTMLElementTagNameMap["graphty-element"] {
    const found = document.querySelector("graphty-element");
    if (found === null) {
        throw new Error("no element");
    }
    return found;
}

describe("the app's batched drawing", () => {
    it("draws batched, and a reader turns blending off in Line's settings", async () => {
        const session = await openEdgeStyle();
        await waitFor(() => {
            assert.strictEqual(element().renderPath, "batched");
        });
        // Fades and blending are Line's settings, in its pop-over's groups, never offered by its "+".
        await userEvent.click(
            page.elementLocator(line()).getByRole("button", { name: "Add to edge line", exact: true }),
        );
        assert.notInclude(
            (await screen.findAllByRole("menuitem")).map((item) => item.textContent),
            "Blending",
            "the + offers no Blending",
        );
        await userEvent.click(page.getByRole("menuitem", { name: "Line", exact: true }));
        await waitFor(() => {
            const found = line().querySelector<HTMLElement>('[data-thing="line"]');
            assert.isNotNull(found, "the Line row");
        });
        if (document.querySelector("[data-thing-popover]") === null) {
            const located = page.getByCss('[data-testid="style-tab"] [data-section="edge-line"] [data-thing="line"]');
            await userEvent.hover(located);
            await userEvent.click(located.getByRole("button", { name: /^Edge line settings/ }));
        }
        const settings = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-thing-popover]");
            assert.isNotNull(found, "the Line settings");
            return found;
        });
        const blending = await popoverLine(settings, '.ws-row[data-line="edge.blending"]');
        const group = blending.closest<HTMLElement>("[data-group-pop]") ?? settings;
        assert.isNotNull(group.querySelector('.ws-row[data-line="edge.fadeStart"]'), "the fade is beside it");
        await userEvent.click(page.elementLocator(blending).getByRole("checkbox"));
        await waitFor(() => {
            const layer = session.styles
                .list()
                .find((each) => each.name === "Both" && each.set?.["edge.blending"] !== undefined);
            assert.strictEqual(layer?.set?.["edge.blending"], false);
        });
    });

    it("raises the element's limits so a million nodes and edges may draw", async () => {
        await page.viewport(1440, 900);
        render(<Workspace store={createWorkspaceStore({ project: { name: "Untitled", id: 1 } })} />);
        const session = await waitFor(() => {
            const found = document.querySelector("graphty-element")?.session;
            assert.isDefined(found);
            assert.strictEqual(element().renderPath, "batched");
            return found;
        });
        if (session === undefined) {
            throw new Error("the element never came up");
        }
        const { limits } = session.capabilities;
        for (const key of ["renderCeiling", "edgesDrawn", "objectRows", "objectEdges"] as const) {
            assert.isAtLeast(limits[key], 1_000_000, `${key} in force`);
        }

        // One past the element's default ceiling of 100,000 nodes, which it refuses unraised; laid
        // out at random, since the rows drawn are what is asked, not a force layout of them. No
        // edges: the default edge ceiling is already a million, so 100,000 edges proved nothing the
        // limits above do not, and drawing them took most of this file's time on CI (#10823).
        await session.layout.set("random");
        const count = 100_001;
        await session.data.addNodes(Array.from({ length: count }, (_, i) => ({ id: `n${i}` })));
        await waitFor(() => {
            const drawn = element().rowCounts;
            assert.strictEqual(drawn.batchedNodes + drawn.objectNodes, count);
        });
    });
});
