/**
 * Zoom, pan and fit: the wheel over the canvas, a right-drag, Camera > Fit (or 0) and Camera > Fit
 * selection (or F) (design/user-research/app-coverage/acceptance/common-functionality.md, "Zoom, pan
 * and fit"). Each check reads where the element draws the nodes on screen.
 *
 * The data is five nodes in a plus (fixtures/five-points-in-a-plus.csv), drawn where its file places
 * them, so nothing moves on its own while the camera is zoomed, panned and fitted.
 */
import assert from "node:assert/strict";

import { canvasTool, openFile } from "../steps.mjs";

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
 * The wheel turned over the middle of the drawing: toward the user zooms in, away zooms out.
 * @param u the user's hands
 * @param dy each turn's amount, negative to zoom in
 */
async function wheel(u, dy) {
    const at = await middle(u);
    await u.page.mouse.move(at.x, at.y);
    for (let i = 0; i < 5; i++) await u.page.mouse.wheel(0, dy);
}

/**
 * Camera on the canvas toolbar, then one of its items.
 * @param u the user's hands
 * @param item the item's name, or the start of it
 */
async function camera(u, item) {
    await u.click(canvasTool(u, "Camera"));
    await u.page.getByRole("menuitem", { name: new RegExp(`^${item}`) }).click();
}

/**
 * Find, a node's name and Enter: the node is selected.
 * @param u the user's hands
 * @param name the node's name
 */
async function select(u, name) {
    await u.page.getByRole("combobox", { name: "Find" }).click();
    await u.type(name);
    await u.key("Enter");
    await u.page.getByRole("heading", { name, level: 2 }).waitFor();
}

/**
 * Where every node is drawn on the canvas, and the canvas's size, once the camera has settled.
 * @param g the readers
 * @returns an object with  width, height, at: id to { x, y, radius }
 */
const onScreen = (g) =>
    g.element(async (e) => {
        await e.waitForSettled?.();
        const box = e.getBoundingClientRect();
        const at = {};
        for (const n of e.session.data.nodes()) {
            const p = e.nodeScreenPosition(n.id);
            at[n.id] = p && { x: p.x, y: p.y, radius: p.radius };
        }
        return { width: box.width, height: box.height, at };
    });

const inside = (p, s) => p && p.x >= 0 && p.x <= s.width && p.y >= 0 && p.y <= s.height;

const everyNodeInside = {
    "every node is drawn inside the canvas": async (g) => {
        const s = await onScreen(g);
        for (const [id, p] of Object.entries(s.at)) assert.ok(inside(p, s), `${id} at ${JSON.stringify(p)}`);
    },
};

/**
 * East, the one node selected, is drawn in the middle of the canvas.
 * @returns the checks
 */
const eastFramed = () => ({
    "East is drawn in the middle of the canvas": async (g) => {
        const s = await onScreen(g);
        const p = s.at.East;
        assert.ok(
            Math.abs(p.x - s.width / 2) <= s.width * 0.05 && Math.abs(p.y - s.height / 2) <= s.height * 0.05,
            `East at ${JSON.stringify(p)} in ${s.width}x${s.height}`,
        );
    },
    "the camera came in closer than the whole graph: some other node is now outside the canvas": async (g) => {
        const s = await onScreen(g);
        assert.ok(
            Object.entries(s.at).some(([id, p]) => id !== "East" && !inside(p, s)),
            JSON.stringify(s),
        );
    },
});

export default {
    id: "zoom-pan-and-fit",
    name: "Zoom, pan and fit",
    cases: [
        {
            name: "zoom in",
            async walk(u) {
                await u.step("open five-points-in-a-plus.csv", () => openFile(u, "five-points-in-a-plus.csv"));
                await u.step("wheel toward you over the middle", () => wheel(u, -400));
            },
            checks: {
                "some node is now drawn outside the canvas": async (g) => {
                    const s = await onScreen(g);
                    assert.ok(
                        Object.values(s.at).some((p) => !inside(p, s)),
                        JSON.stringify(s),
                    );
                },
            },
        },
        {
            name: "zoom in, then out",
            async walk(u) {
                await u.step("open five-points-in-a-plus.csv", () => openFile(u, "five-points-in-a-plus.csv"));
                await u.step("wheel toward you over the middle", () => wheel(u, -400));
                await u.step("wheel away from you as far", () => wheel(u, 400));
            },
            checks: everyNodeInside,
        },
        {
            name: "pan",
            async walk(u) {
                await u.step("open five-points-in-a-plus.csv", () => openFile(u, "five-points-in-a-plus.csv"));
                await u.step("right-drag 150 pixels to the right", async () => {
                    const from = await middle(u);
                    await u.page.mouse.move(from.x, from.y - 60);
                    await u.page.mouse.down({ button: "right" });
                    await u.page.mouse.move(from.x + 75, from.y - 60, { steps: 5 });
                    await u.page.mouse.move(from.x + 150, from.y - 60, { steps: 5 });
                    await u.page.mouse.up({ button: "right" });
                });
            },
            checks: {
                "the plus is drawn where its file places it (Keep positions)": async (g) =>
                    assert.equal(await g.session((s) => s.layout.id), "fixed"),
                "the graph moved right with the drag: Center is drawn right of the middle": async (g) => {
                    const s = await onScreen(g);
                    const p = s.at.Center;
                    assert.ok(p.x - s.width / 2 >= 100, `Center at ${JSON.stringify(p)} in ${s.width}x${s.height}`);
                    assert.ok(Math.abs(p.y - s.height / 2) <= 50, `Center stayed level: ${JSON.stringify(p)}`);
                },
            },
        },
        {
            name: "Fit to graph",
            async walk(u) {
                await u.step("open five-points-in-a-plus.csv", () => openFile(u, "five-points-in-a-plus.csv"));
                await u.step("wheel toward you over the middle", () => wheel(u, -400));
                await u.step("Camera, Fit", () => camera(u, "Fit$"));
            },
            checks: everyNodeInside,
        },
        {
            name: "Fit to graph with the 0 key",
            async walk(u) {
                await u.step("open five-points-in-a-plus.csv", () => openFile(u, "five-points-in-a-plus.csv"));
                await u.step("wheel toward you over the middle", () => wheel(u, -400));
                await u.step("press 0", () => u.key("0"));
            },
            checks: everyNodeInside,
        },
        {
            name: "Fit selection",
            async walk(u) {
                await u.step("open five-points-in-a-plus.csv", () => openFile(u, "five-points-in-a-plus.csv"));
                await u.step("find East", () => select(u, "East"));
                await u.step("Camera, Fit selection", () => camera(u, "Fit selection"));
            },
            checks: eastFramed(),
        },
        {
            name: "Fit selection with the F key",
            async walk(u) {
                await u.step("open five-points-in-a-plus.csv", () => openFile(u, "five-points-in-a-plus.csv"));
                await u.step("find East", () => select(u, "East"));
                await u.step("press F", async () => {
                    await u.page.getByRole("img", { name: "Graph drawing" }).focus();
                    await u.key("f");
                });
            },
            checks: eastFramed(),
        },
    ],
};
