/**
 * A tooltip that names the node under the pointer, made from the Style tab on the REAL
 * graphty-element: "+" adds a Label, its link picks the attribute it reads, its Tooltip preset makes it a
 * tooltip, and hovering a node on the canvas shows that node's own value. What the tooltip says is read from the
 * element's `graphty-node-hover` event, which carries the words the tooltip draws.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { showKind } from "./kindTab";
import { addLinkedLabel, closeSettings, pickKind, sectionOf } from "./v2Harness";

/** What the element's hover event carries. */
type NodeEventDetail = HTMLElementEventMap["graphty-node-hover"]["detail"];

const NODES = [
    { id: "1", name: "Alpha" },
    { id: "2", name: "Beta" },
    { id: "3", name: "Gamma" },
];
const EDGES = [
    { source: "1", target: "2" },
    { source: "2", target: "3" },
];

describe("a tooltip from an attribute on the real element", () => {
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("Text + Tooltip, name: hovering a node shows that node's name", async () => {
        const store = createWorkspaceStore({
            project: { name: "Line", id: 1 },
            inspected: { kind: "everything-row" },
        });
        render(<Workspace store={store} />);
        let found: HTMLElementTagNameMap["graphty-element"] | null = null;
        await waitFor(() => {
            found = document.querySelector("graphty-element");
            assert.isDefined(found?.session);
        });
        if (found === null) {
            throw new Error("the element never came up");
        }
        const element: HTMLElementTagNameMap["graphty-element"] = found;
        await element.session.data.addNodes(NODES);
        await element.session.data.addEdges(EDGES);

        const tab = await screen.findByTestId("style-tab", {});
        await showKind("node");
        // "+" adds a Label of typed words; its link makes it read an attribute (layout rule 9).
        const list = await addLinkedLabel(tab, "node", "Node label");
        assert.isNotNull(
            await within(list).findByRole("option", { name: /^Node id(,|$)/ }),
            "the node id can be picked",
        );
        await userEvent.click(page.elementLocator(list).getByRole("option", { name: /^name(,|$)/ }));
        await waitFor(() => {
            assert.isTrue(
                element.session.styles.list().some((layer) => layer.encode?.["node.label"] !== undefined),
                "the label reads name",
            );
        });
        await userEvent.keyboard("{Escape}");
        // Tooltip is one of a label's presets: it moves the label's words to the hover-only tooltip.
        await pickKind(sectionOf(tab, "node-text"), "node label", "Tooltip");
        await waitFor(() => {
            const box = document.querySelector<HTMLInputElement>('[data-look-menu] input[role="combobox"]');
            assert.strictEqual(box?.value, "Tooltip", "the row's Preset reads Tooltip");
        });
        await closeSettings();
        // The entry says which attribute the tooltip reads.
        await screen.findByRole("button", { name: /^Node tooltip source/ });

        const heard: NodeEventDetail[] = [];
        element.addEventListener("graphty-node-hover", (event) => {
            heard.push(event.detail);
        });
        await element.waitForSettled();
        let at = element.nodeScreenPosition("2");
        await waitFor(() => {
            at = element.nodeScreenPosition("2");
            assert.isTrue(at?.visible, "node 2 is on screen");
        });
        await userEvent.hover(element, { position: { x: at?.x ?? 0, y: at?.y ?? 0 } });

        await waitFor(() => {
            assert.deepEqual(
                heard.map((d) => [d.nodeId, d.tooltip]),
                [["2", "Beta"]],
                "the tooltip on the hovered node says its name",
            );
        });
    });
});
