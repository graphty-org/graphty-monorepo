/**
 * A group's Values tab lists the values over-represented in the group, as graphty-element's
 * `session.data.overRepresented` reports them, with the adjusted p and the correction it applied.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { type GraphSession, RESULT_SHAPE_CONTRACTS, type RunStyle } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { act, render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { groupInspected } from "../inspected";

/** Two rings of six joined by one bridge; each ring's nodes carry their own side. */
const NODES = Array.from({ length: 12 }, (_, i) => ({ id: `n${String(i)}`, side: i < 6 ? "left" : "right" }));
const ring = (from: number): { source: string; target: string }[] =>
    Array.from({ length: 6 }, (_, i) => ({
        source: `n${String(from + i)}`,
        target: `n${String(from + ((i + 1) % 6))}`,
    }));
const EDGES = [...ring(0), ...ring(6), { source: "n0", target: "n6" }];

/**
 * The app on two rings, Louvain run over them, and the group whose side is over-represented.
 * @param style - how the run paints its groups, as Analyze passes it.
 * @returns the store, the session, the run, the group and its side's row.
 */
async function louvainOnTwoRings(style?: RunStyle) {
    const store = createWorkspaceStore({ project: { name: "Two rings", id: 1 } });
    render(<Workspace store={store} />);
    let session: GraphSession | undefined;
    await waitFor(() => {
        session = document.querySelector("graphty-element")?.session;
        assert.isDefined(session);
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    const live = session;
    await live.data.addNodes(NODES);
    await live.data.addEdges(EDGES);
    const run = style === undefined ? live.runs.start("louvain") : live.runs.start("louvain", {}, { style });
    await act(async () => {
        await run;
        await live.styles.settled();
    });

    const louvain = live.runs.get(run.id);
    const field = louvain === undefined ? null : RESULT_SHAPE_CONTRACTS[louvain.shape].primaryField;
    if (louvain === undefined || field === null) {
        throw new Error("Louvain left no grouping");
    }
    const profile = live.data.overRepresented(live.results.path(run.id, field));
    const top = profile.groups.find((group) => group.values.some((row) => row.path === "data.side"));
    const side = top?.values.find((row) => row.path === "data.side");
    if (top === undefined || side === undefined || typeof top.group === "boolean") {
        throw new Error("no group has an over-represented side");
    }
    assert.isBelow(side.adjustedP, 0.05);
    return { store, live, run, top: { ...top, group: top.group }, side };
}

describe("a group's over-represented values", () => {
    it("lists the side its members share, with the adjusted p and the correction", async () => {
        const { store, live, run, top, side } = await louvainOnTwoRings();

        act(() => {
            store.set({
                inspected: { kind: "group-row", id: JSON.stringify([run.id, top.group]) },
                tabs: { "group-row": "values" },
            });
        });
        const inspector = within(screen.getByRole("complementary", { name: "Inspector" }));
        const section = await inspector.findByRole("group", { name: "Over-represented" });
        const text = section.textContent;
        assert.include(text, "Adjusted p (Benjamini-Hochberg)");
        assert.include(text, `: ${String(side.value)}`);

        // A member selects that node alone; Size, with the row open again, selects every member.
        // Either selection closes the group's row, as any new selection does.
        const members = await inspector.findByRole("group", { name: "Members" });
        const [first] = within(members).getAllByRole("button");
        const name = first.textContent ?? "";
        // Any change the element reports reads the members again; the rows stay put meanwhile, so
        // the row found is still the one clicked (#11279: it was unmounted and the click threw).
        await act(async () => {
            live.notes.add({ targets: [{ graph: true }], text: "a change the element reports" });
            await Promise.resolve();
        });
        assert.isTrue(first.isConnected, "the member row stays while the members are read again");
        await userEvent.click(first);
        await waitFor(() => {
            assert.strictEqual(live.selection.nodes.length, 1);
        });
        assert.include(name, String(live.selection.nodes[0]), "the node clicked is the one selected");

        act(() => {
            store.set({ inspected: { kind: "group-row", id: JSON.stringify([run.id, top.group]) } });
        });
        await inspector.findByRole("group", { name: "Summary" });
        // A locator, not the element: every row button shares one test id, so the element alone is
        // not a unique locator.
        await userEvent.click(
            page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("group", { name: "Summary" })
                .getByRole("button", { name: /^Size/ }),
        );
        await waitFor(() => {
            assert.strictEqual(live.selection.nodes.length, top.size);
        });
    });
    it("lists them too when the run paints each group as a layer, as Analyze's Run does (#11089)", async () => {
        const { store, live, run, top } = await louvainOnTwoRings({ groups: "layers" });
        // Opening the group opens the layer that paints it.
        const inspected = groupInspected(live, run.id, top.group);
        assert.strictEqual(inspected.kind, "layer-row");

        act(() => {
            store.set({ inspected, tabs: { "layer-row": "values" } });
        });
        const inspector = within(screen.getByRole("complementary", { name: "Inspector" }));
        const section = await inspector.findByRole("group", { name: "Over-represented" });
        assert.include(section.textContent, "Adjusted p (Benjamini-Hochberg)");
    });
});
