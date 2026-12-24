/**
 * The Toolbar's commands asked of the REAL graphty-element: a saved tour's row asks the element
 * whether it can play, and Auto-rotate asks the element whether reduced motion is on.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { afterAll, assert, beforeAll, describe, it } from "vitest";

import { waitFor } from "../../../test/test-utils";
import type { CommandContext } from "../../commands/registry";
import { createWorkspaceStore } from "../../state/store";
import { registration } from "../commands";

let ctx: CommandContext;
let session: GraphSession;

describe("the Toolbar's commands on the real element", () => {
    beforeAll(async () => {
        const element = document.createElement("graphty-element");
        document.body.append(element);
        session = await waitFor(() => {
            assert.isOk(element.session);
            return element.session;
        });
        await session.data.addNodes([{ id: "a" }, { id: "b" }]);
        await session.data.addEdges([{ source: "a", target: "b" }]);
        ctx = { session, element, workspace: createWorkspaceStore() };
    });
    afterAll(() => {
        document.querySelector("graphty-element")?.remove();
    });

    it("lets a saved tour play when the element can play it", async () => {
        await session.views.save([{ name: "Overview" }]);
        await session.tours.save([{ name: "Walk", tour: { stops: [{ view: "Overview" }] } }]);
        const tour = (registration.paletteRows?.(ctx) ?? []).find((row) => row.label === "Play tour: Walk");
        assert.isDefined(tour);
        assert.isNull(tour?.disabled?.(ctx) ?? null);
    });

    it("offers Auto-rotate in 3D with reduced motion off", () => {
        const rotate = registration.commands.find((each) => each.id === "view.auto-rotate");
        assert.isFalse(ctx.element?.isMotionReduced());
        assert.isNull(rotate?.disabled?.(ctx) ?? null);
    });
});
