/**
 * A reload of this tab puts back the network data form as the reader left it (issue #10850): the
 * form open, with what was typed in it and not yet loaded, but never the password; and the node
 * Expand rows' settings, changed and not yet used.
 * Safari ends a background tab and loads it again, often with its session storage emptied, so each
 * case runs with that storage kept and with it emptied. Real element, real autosave, real input.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { defineSource, registerSource } from "@graphty/graphty-element/session";
import { afterEach, assert, beforeAll, beforeEach, describe, it } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import { forgetAutosave, openAutosaved, reload } from "../../../test/reload";
import { screen, waitFor, within } from "../../../test/test-utils";
import { openGroup } from "./openGroup";

/** A server of a few nodes in a chain, each of which expands to one more. */
registerSource(
    defineSource({
        id: "test-reload-chain",
        descriptor: {
            plainName: "Chain server",
            defaultEndpoint: "https://chain.example",
            auth: ["basic"],
            authRequired: "optional",
            features: ["expand"],
            params: [{ name: "query", plainName: "Query", type: "query", language: "cypher" }],
        },
        async *records() {
            yield await Promise.resolve({
                nodes: ["c0", "c1", "c2"].map((id) => ({ id })),
                edges: [
                    { source: "c0", target: "c1" },
                    { source: "c1", target: "c2" },
                ],
                next: null,
            });
        },
        expand(request, sink, ctx) {
            for (const id of request.ids) {
                sink.addNodeRecord(`${String(id)}-next`, {});
                sink.addEdgeRecord(id, `${String(id)}-next`, {});
            }
            return Promise.resolve(ctx.finish({ next: null }));
        },
    }),
);

/** Starts with nothing kept: no autosaved work, nothing in this tab's session storage. */
async function forget(): Promise<void> {
    await forgetAutosave();
    sessionStorage.clear();
}

/**
 * Opens the network data form from the Data place's "+" and picks the Chain server.
 * @returns the form.
 */
async function openChainForm(): Promise<HTMLElement> {
    await userEvent.click(page.getByRole("button", { name: "Data", exact: true }));
    const place = await screen.findByRole("region", { name: "Data place" });
    await userEvent.click(page.elementLocator(place).getByRole("button", { name: "Add source", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: "Network data...", exact: true }));
    const form = await screen.findByRole("form", { name: "Network data" });
    await userEvent.click(page.elementLocator(form).getByRole("combobox", { name: "Kind", exact: true }));
    await userEvent.click(page.getByRole("option", { name: "Chain server", exact: true }));
    return form;
}

/**
 * The form's Query box.
 * @returns its locator.
 */
function query(): Locator {
    return page.getByRole("form", { name: "Network data" }).getByRole("textbox", { name: "Query", exact: true });
}

/**
 * Right-clicks a node on the canvas and opens its Expand rows.
 * @param node - the node.
 * @returns the rows' Depth slider.
 */
async function openExpand(node: string): Promise<HTMLElement> {
    const element = document.querySelector<HTMLElementTagNameMap["graphty-element"]>(
        "graphty-element:not([data-start-page])",
    );
    if (element === null) {
        throw new Error("no opened element");
    }
    await element.waitForStableFrame();
    const at = element.nodeScreenPosition(node);
    assert.isTrue(at?.visible, `${node} is on screen`);
    await userEvent.click(page.getByRole("img", { name: "Graph drawing", exact: true }), {
        button: "right",
        position: { x: at?.x ?? 0, y: at?.y ?? 0 },
    });
    await userEvent.click(page.getByRole("menuitem", { name: /Expand/ }));
    const rows = await screen.findByRole("dialog", { name: "Expand" });
    return within(rows).getByRole("slider", { name: "Depth" });
}

describe.each([{ lostSession: false }, { lostSession: true }])(
    "the network data form across a reload (session storage emptied: $lostSession)",
    ({ lostSession }) => {
        beforeAll(async () => {
            await page.viewport(1440, 900);
        });
        beforeEach(forget);
        afterEach(forget);

        it("reopens with the source and query typed, and never the password", async () => {
            const before = await openAutosaved("Les Miserables");
            const form = await openChainForm();
            await userEvent.clear(query());
            await userEvent.type(query(), "MATCH (n) RETURN n");
            // The password is in the Connection group, behind the form's "...".
            await openGroup(form, "Connection");
            const connection = page.getByRole("dialog", { name: "Connection" });
            await userEvent.type(connection.getByLabelText("Password"), "hunter2");
            await userEvent.click(connection.getByRole("button", { name: "Close Connection", exact: true }));
            await waitFor(() => {
                assert.isNull(screen.queryByRole("dialog", { name: "Connection" }));
            });

            const after = await reload(before, { lostSession });
            const again = await screen.findByRole("form", { name: "Network data" });
            assert.strictEqual(
                within(again).getByRole<HTMLInputElement>("combobox", { name: "Kind" }).value,
                "Chain server",
            );
            assert.strictEqual(
                within(again).getByRole<HTMLTextAreaElement>("textbox", { name: "Query" }).value,
                "MATCH (n) RETURN n",
            );
            assert.notInclude(JSON.stringify(after.store.get().serverWork), "hunter2", "the password is never kept");
            const stored = Object.keys(sessionStorage).map((key) => sessionStorage.getItem(key) ?? "");
            assert.notInclude(stored.join("\n"), "hunter2", "nor written to this tab's storage");
            after.view.unmount();
        });

        it("keeps the Expand rows' Depth changed and not used", async () => {
            const before = await openAutosaved("Les Miserables");
            const form = await openChainForm();
            await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Load", exact: true }));
            await waitFor(() => {
                assert.isNull(screen.queryByRole("form", { name: "Network data" }));
            });
            const depth = await openExpand("c0");
            await userEvent.click(page.getByRole("dialog", { name: "Expand" }).getByRole("slider", { name: "Depth" }));
            await userEvent.keyboard("{ArrowRight}");
            await waitFor(() => {
                assert.strictEqual(depth.getAttribute("aria-valuenow"), "2");
            });
            await userEvent.keyboard("{Escape}");
            await waitFor(() => {
                assert.isNull(screen.queryByRole("dialog", { name: "Expand" }));
            });

            const after = await reload(before, { lostSession });
            const again = await openExpand("c0");
            assert.strictEqual(again.getAttribute("aria-valuenow"), "2");
            after.view.unmount();
        });
    },
);
