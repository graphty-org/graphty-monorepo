/**
 * One file whose rows are of several kinds splits into a node type per kind, on the REAL
 * graphty-element with the source-steps experiment on, driven by real clicks: the kind column's
 * "Attribute actions" menu offers Type by value, and picking it gives each row the type its kind
 * column names (issue #10952).
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { columnVerb } from "../../../test/column-header";
import { withFeatures } from "../../../test/features";
import { render, screen, waitFor } from "../../../test/test-utils";
import { REGISTRATIONS } from "../../registrations";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

withFeatures(["source-steps"]);

const PEOPLE_AND_COMPANIES =
    "id,kind,name\nP1,person,Ann\nC1,company,Acme\nP2,person,Bo\nC2,company,Initech\nP3,person,Cy";

describe("Type by value", () => {
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("splits one file's rows into a node type per value of its kind column", async () => {
        const store = createWorkspaceStore({ project: { name: "Mixed", id: 1 }, place: "data" });
        render(<Workspace store={store} registrations={REGISTRATIONS} />);
        const element = await waitFor(() => {
            const found = document.querySelector("graphty-element");
            assert.isDefined(found?.session);
            return found;
        });
        if (element === null) {
            throw new Error("the element never came up");
        }
        const { session } = element;
        await session.data.import(
            { type: "csv", name: "mixed.csv", config: { data: PEOPLE_AND_COMPANIES } },
            { key: "id" },
        );
        assert.lengthOf(session.data.types(), 0, "one file, no types yet");
        await columnVerb("node", "kind", "Details");
        await userEvent.click(page.getByRole("button", { name: "Attribute actions", exact: true }));
        await screen.findByRole("menu");
        await userEvent.click(page.getByRole("menuitem", { name: "Type by value", exact: true }));
        await waitFor(() => {
            assert.deepStrictEqual(session.data.count({ type: "person" }), { nodes: 3, edges: 0 });
        });
        assert.deepStrictEqual(session.data.count({ type: "company" }), { nodes: 2, edges: 0 });
    });
});
