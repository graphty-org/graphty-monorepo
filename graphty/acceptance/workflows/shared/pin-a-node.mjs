/**
 * Pin a node: drag it on the canvas, or the inspector's Pin; a later layout leaves it where it was
 * put (design/user-research/app-coverage/acceptance/common-functionality.md, "Pin a node").
 *
 * The data is five nodes in a plus (fixtures/five-points-in-a-plus.csv): Center at 0,0 and the
 * others 40 away. A file with positions opens drawn by Keep positions and framed, so Center is
 * drawn in the middle of the canvas, where the user's hand finds it without reading the element.
 */
import assert from "node:assert/strict";

import { canvasTool, openFile } from "../steps.mjs";

/**
 * The Layout list, Circle, its Shape 2D (in a 3D view the form starts on 3D, which spreads the
 * nodes over a sphere), then Apply. Apply closes the list itself: an Escape after it lands on the
 * drawing and clears the selection, and the inspector leaves the node.
 * @param u the user's hands
 */
async function applyCircle2D(u) {
    await u.click(canvasTool(u, "Layout"));
    await u.page
        .getByRole("listbox", { name: "Layouts" })
        .getByRole("option")
        .filter({ has: u.page.getByText("Circle", { exact: true }) })
        .click();
    const form = u.page.getByRole("form", { name: "Circle" });
    await form.getByText("2D", { exact: true }).click();
    await form.getByRole("button", { name: "Apply" }).click();
}

/** Where Center was dropped, kept by the drag case for the cases after it (they run in order). */
const kept = new Map();

/**
 * Whether two points agree to a thousandth of the second one's distance from the plus's center
 * (Center's place before it was dragged).
 * @param a [x, y, z]
 * @param b [x, y, z]
 * @returns true when they are the same spot
 */
const sameSpot = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= Math.hypot(...b) * 1e-3);

/**
 * Drag Center, drawn in the middle of the canvas, right and down.
 * @param u the user's hands
 */
async function dragCenter(u) {
    const from = await middle(u);
    await u.page.mouse.move(from.x, from.y);
    await u.page.mouse.down();
    await u.page.mouse.move(from.x + 60, from.y + 30, { steps: 5 });
    await u.page.mouse.move(from.x + 120, from.y + 60, { steps: 5 });
    await u.page.mouse.up();
}

/**
 * The middle of the graph drawing, in page coordinates.
 * @param u the user's hands
 * @returns an object with  x, y
 */
async function middle(u) {
    const box = await u.page.getByRole("img", { name: "Graph drawing" }).boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * Every node's position once the layout has settled, and which are pinned.
 * @param g the readers
 * @returns an object with  at: id to [x, y, z], pinned: ids
 */
const placed = (g) =>
    g.session(async (s) => {
        await s.layout.settle();
        const at = {};
        for (const n of s.data.nodes()) {
            const p = s.positions.get(n.id);
            at[n.id] = [p.x, p.y, p.z];
        }
        return { at, pinned: [...s.positions.pinned], layout: s.layout.id };
    });

/**
 * The four nodes other than Center share one circle in one plane, and Center is not on it: Circle
 * moved them and left the pinned node. Circle puts all five on the circle and keeps four of its
 * slots for them, so the circle's middle is not their average: it is the center of the circle
 * through three of them, and the fourth must lie on that circle too.
 * @param at id to [x, y, z]
 */
function othersOnACircleWithoutCenter(at) {
    const others = ["North", "East", "South", "West"].map((id) => at[id]);
    const depth = others.map((p) => p[2]);
    assert.ok(Math.max(...depth) - Math.min(...depth) <= 1e-3, `the four are in one plane: ${depth}`);
    const [[ax, ay], [bx, by], [cx, cy]] = others;
    const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    assert.ok(Math.abs(d) > 1e-9, `three of the four are not on one line: ${JSON.stringify(others)}`);
    const sq = (x, y) => x * x + y * y;
    const mid = [
        (sq(ax, ay) * (by - cy) + sq(bx, by) * (cy - ay) + sq(cx, cy) * (ay - by)) / d,
        (sq(ax, ay) * (cx - bx) + sq(bx, by) * (ax - cx) + sq(cx, cy) * (bx - ax)) / d,
    ];
    const r = others.map((p) => Math.hypot(p[0] - mid[0], p[1] - mid[1]));
    assert.ok(Math.max(...r) - Math.min(...r) <= Math.max(...r) * 0.01, `the four share a circle: ${r}`);
    const c = Math.hypot(at.Center[0] - mid[0], at.Center[1] - mid[1]);
    assert.ok(Math.abs(c - r[0]) > r[0] * 0.05, `Center is off their circle: ${c} against ${r[0]}`);
}

export default {
    id: "pin-a-node",
    name: "Pin a node",
    cases: [
        {
            name: "inspector Pin",
            async walk(u) {
                await u.step("open five-points-in-a-plus.csv", () => openFile(u, "five-points-in-a-plus.csv"));
                await u.step("find Center, Pin", async () => {
                    await u.page.getByRole("combobox", { name: "Find" }).click();
                    await u.type("Center");
                    await u.key("Enter");
                    await u.click("Pin");
                });
                await u.step("Layout, Circle, Shape 2D, Apply", () => applyCircle2D(u));
            },
            checks: {
                "Center is pinned": async (g) => assert.deepEqual((await placed(g)).pinned, ["Center"]),
                "the inspector offers Unpin": async (g) =>
                    assert.ok(await g.page.getByRole("button", { name: "Unpin", exact: true }).isVisible()),
                "Circle drew the graph and left Center where it was, at 0,0": async (g) => {
                    const { at, layout } = await placed(g);
                    assert.equal(layout, "circular");
                    assert.ok(Math.hypot(...at.Center) <= 1e-3 * Math.hypot(...at.North), JSON.stringify(at));
                    othersOnACircleWithoutCenter(at);
                },
            },
        },
        {
            name: "drag",
            async walk(u) {
                await u.step("open five-points-in-a-plus.csv", () => openFile(u, "five-points-in-a-plus.csv"));
                await u.step("drag Center right and down", () => dragCenter(u));
            },
            checks: {
                "Center is pinned": async (g) => assert.deepEqual((await placed(g)).pinned, ["Center"]),
                "Center is dropped right of and below where it was": async (g) => {
                    const { at } = await placed(g);
                    assert.ok(at.Center[0] > 0 && at.Center[1] < 0, JSON.stringify(at.Center));
                    kept.set("dropped", at.Center);
                },
            },
        },
        {
            name: "drag, then a relayout",
            async walk(u) {
                await u.step("open five-points-in-a-plus.csv", () => openFile(u, "five-points-in-a-plus.csv"));
                await u.step("drag Center right and down", () => dragCenter(u));
                await u.step("Layout, Circle, Shape 2D, Apply", () => applyCircle2D(u));
            },
            checks: {
                "Center is pinned": async (g) => assert.deepEqual((await placed(g)).pinned, ["Center"]),
                "Circle drew the others and left Center exactly where it was dropped": async (g) => {
                    const { at, layout } = await placed(g);
                    assert.equal(layout, "circular");
                    assert.ok(kept.has("dropped"), "the drag case kept where Center was dropped");
                    assert.ok(
                        sameSpot(at.Center, kept.get("dropped")),
                        JSON.stringify([at.Center, kept.get("dropped")]),
                    );
                    othersOnACircleWithoutCenter(at);
                },
            },
        },
        {
            name: "drag, then save and reopen",
            async walk(u) {
                await u.step("open five-points-in-a-plus.csv", () => openFile(u, "five-points-in-a-plus.csv"));
                await u.step("drag Center right and down", () => dragCenter(u));
                await u.step("Control+S, name it Pinned plus, then Save", async () => {
                    await u.key("Control+s");
                    const dialog = u.page.getByRole("dialog", { name: /^Save .* as$/ });
                    await dialog.getByRole("textbox", { name: "Name", exact: true }).click();
                    await u.key("Control+a");
                    await u.type("Pinned plus");
                    await u.click(dialog.getByRole("button", { name: "Save", exact: true }));
                    await dialog.waitFor({ state: "hidden" });
                    // a first save keeps the project in this browser and says so; a report dialog
                    // opens only when a save leaves something out
                    await u.page
                        .getByRole("status")
                        .filter({ hasText: /^Saved Pinned plus in this browser\./ })
                        .waitFor();
                });
                await u.step("Main menu, Back to start", async () => {
                    await u.click("Main menu");
                    await u.page.getByRole("menuitem", { name: "Back to start", exact: true }).click();
                });
                await u.step("Recent projects, Pinned plus", async () => {
                    await u.page.getByRole("gridcell", { name: /^Pinned plus/ }).click();
                    await u.page.getByRole("button", { name: "Project: Pinned plus" }).waitFor();
                });
            },
            checks: {
                "Center is still pinned": async (g) => assert.deepEqual((await placed(g)).pinned, ["Center"]),
                "Center is still where it was dropped": async (g) => {
                    const { at } = await placed(g);
                    assert.ok(kept.has("dropped"), "the drag case kept where Center was dropped");
                    assert.ok(
                        sameSpot(at.Center, kept.get("dropped")),
                        JSON.stringify([at.Center, kept.get("dropped")]),
                    );
                },
            },
        },
    ],
};
