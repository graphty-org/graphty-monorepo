/**
 * The style options and the shader gallery on the REAL graphty-element, driven by real input:
 * Glow is an effect, added from Effects' "+" at its starting color with focus in its hex box,
 * rewritten by a typed hex and taken away by its minus; Control-clicking two layers and adding Reticle gives both
 * layers Reticle, and one Control+Z takes both back; a Target arrow added from Arrows' "+" and set
 * to None writes `none`. Every assertion reads what the element reports.
 */

import type { Channel, LayerId } from "@graphty/graphty-element/schema";
import type { GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { screen, waitFor, within } from "../../../test/test-utils";
import { showKind } from "./kindTab";
import {
    addByName,
    addNodeLayer,
    idOf,
    mountElement,
    mountWorkspace,
    removeElement,
    renderPanel,
    section,
    treeRow,
    usesOn,
} from "./shaderHarness";

afterEach(removeElement);

/**
 * What a layer writes for a channel.
 * @param session - the element's session.
 * @param id - the layer.
 * @param channel - the channel.
 * @returns the value, if any.
 */
function written(session: GraphSession, id: LayerId, channel: Channel): unknown {
    return session.styles.get(id)?.set?.[channel];
}

/**
 * The glow the element draws on node 1, as `styles.explain` reports it.
 * @param session - the element's session.
 * @returns its hex, or undefined when no layer writes one.
 */
function glowOf(session: GraphSession): string | undefined {
    return session.styles.explain({ node: "1" }).merged["node.glow"]?.hex.slice(0, 7).toLowerCase();
}

describe("style options and the Shaders gallery", () => {
    beforeAll(async () => {
        await page.viewport(1024, 768);
    });

    it("Effects '+' then Glow adds a Glow row at its starting color with focus in its hex box; a typed hex writes the glow; the minus removes it", async () => {
        const mounted = await mountElement();
        const layer = await addNodeLayer(mounted.session);
        renderPanel(mounted, [layer]);
        const effects = (): HTMLElement => section("node", "effects");

        await userEvent.click(
            page.elementLocator(effects()).getByRole("button", { name: "Add to node effects", exact: true }),
        );
        await userEvent.click(page.getByRole("menuitem", { name: "Glow", exact: true }));
        const row = await waitFor(() => {
            const found = effects().querySelector<HTMLElement>('[data-thing="glow"]');
            assert.isNotNull(found, "a Glow row");
            return found;
        });
        // "+" starts the glow at its color, so the row is never empty (design 5.1), with focus in its hex box.
        await waitFor(() => {
            assert.isDefined(written(mounted.session, layer, "node.glow"), "Glow starts with its color");
            assert.strictEqual(
                document.activeElement,
                within(row).getByRole("textbox", { name: /^Node glow color/ }),
                "focus in its hex box",
            );
        });
        await userEvent.tripleClick(page.elementLocator(row).getByRole("textbox", { name: /^Node glow color/ }));
        await userEvent.keyboard("FF00FF{Enter}");
        await waitFor(() => {
            assert.equal(written(mounted.session, layer, "node.glow"), "#FF00FF");
            assert.equal(glowOf(mounted.session), "#ff00ff");
        });

        await userEvent.click(page.elementLocator(row).getByRole("button", { name: "Remove node glow", exact: true }));
        await waitFor(() => {
            assert.isUndefined(written(mounted.session, layer, "node.glow"), "removed from the layer");
            assert.isNull(effects().querySelector('[data-thing="glow"]'), "the row is gone");
        });
    });
    it("Control-clicking two layers and adding Reticle gives both Reticle; one Control+Z takes both back", async () => {
        const session = await mountWorkspace();
        const alpha = await addNodeLayer(session, { "node.size": 1 }, "Alpha");
        const beta = await addNodeLayer(session, { "node.size": 1 }, "Beta");
        await session.styles.settled();
        const reticle = idOf(session, "Reticle");

        await userEvent.click(await treeRow("Beta"));
        await userEvent.click(await treeRow("Alpha"), { modifiers: ["Control"] });
        await waitFor(() => {
            assert.include(
                screen.queryAllByRole("heading").map((heading) => heading.textContent),
                "2 layers",
            );
        });
        await addByName("Reticle");
        await waitFor(() => {
            assert.deepEqual(usesOn(session, alpha), [{ shader: reticle }]);
            assert.deepEqual(usesOn(session, beta), [{ shader: reticle }]);
        });

        await userEvent.keyboard("{Escape}{Control>}z{/Control}");
        await waitFor(() => {
            assert.deepEqual(usesOn(session, alpha), [], "one undo takes it off the first layer");
            assert.deepEqual(usesOn(session, beta), [], "and off the second");
        });
    });

    it("a Target arrow added from Arrows' '+' and set to None writes none", async () => {
        const mounted = await mountElement();
        const nodes = await addNodeLayer(mounted.session);
        const edges = await mounted.session.styles.add({
            name: "Top edges",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.opacity": 1 },
        });
        renderPanel(mounted, [nodes, edges.id]);
        await showKind("edge");
        const arrows = section("edge", "arrows");
        await userEvent.click(
            page.elementLocator(arrows).getByRole("button", { name: /^Add to edge arrows/, exact: true }),
        );
        const head = await waitFor(() => {
            const found = arrows.querySelector<HTMLElement>('[data-value-listbox="edge.arrowHead"]');
            assert.isNotNull(found, "the Target arrow's row");
            return found;
        });
        await userEvent.click(head);
        const list = await screen.findByRole("group", { name: /values$/ });
        await userEvent.click(page.elementLocator(list).getByRole("combobox", { name: "Search", exact: true }));
        await userEvent.keyboard("none");
        await userEvent.click(page.elementLocator(list).getByRole("option", { name: /^None/ }));
        await waitFor(() => {
            assert.equal(written(mounted.session, edges.id, "edge.arrowHead"), "none");
        });
    });
});
