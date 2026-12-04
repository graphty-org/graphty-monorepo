/**
 * The Data page at phone width, on the REAL graphty-element: its footer fits the window, so Cancel
 * and Load stay on screen and Load loads (issue #11356).
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { act } from "react";
import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { render, screen, waitFor } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { openDataPage } from "../request";

const GML = `graph [
  node [ id 0 label "a" ]
  node [ id 1 label "b" ]
  edge [ source 0 target 1 ]
]`;

beforeAll(async () => {
    await page.viewport(414, 896);
});

describe("the Data page at phone width", () => {
    it("keeps the footer, Cancel and Load inside the window, and Load loads", async () => {
        const store = createWorkspaceStore({ project: { name: "pair", id: 1 }, place: "graph" });
        render(<Workspace store={store} />);
        act(() => {
            openDataPage(store, { intent: "new", files: [new File([GML], "pair.gml")] });
        });
        const load = await screen.findByRole("button", { name: "Load" });
        await waitFor(() => {
            assert.isNull(load.getAttribute("aria-disabled"));
        });

        const width = document.documentElement.clientWidth;
        const footer = document.querySelector<HTMLElement>(".dp-footer");
        assert.isNotNull(footer);
        for (const element of [footer, screen.getByRole("button", { name: "Cancel" }), load]) {
            const box = element.getBoundingClientRect();
            assert.isAtMost(box.right, width, `${element.textContent ?? ""} ends inside the ${width}px window`);
            assert.isAtLeast(box.left, 0);
        }
        await userEvent.click(page.getByRole("button", { name: "Load", exact: true }));
        await waitFor(() => {
            assert.equal(store.get().page, "panels");
        });
    });
});
