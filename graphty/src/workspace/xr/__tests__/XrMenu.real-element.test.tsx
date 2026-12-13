/**
 * The app's XR layer on the real element in an emulated Quest 3 (IWER): inside VR the reader points
 * the right controller at Analyze's "Rank nodes and edges" card and pulls the trigger, then at
 * Degree, and the element runs Degree and adds its layer, as Analyze's Run does on the desktop. More
 * pages a long heading and Back returns to the headings.
 */

import "@graphty/graphty-element";

import { afterEach, assert, beforeEach, test } from "vitest";
import { page } from "vitest/browser";

import { render, waitFor } from "../../../test/test-utils";
import { type Headset, installHeadset } from "../../../test/xr";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

let iwer: Headset;
/**
 * The workspace's element, once it is on the page.
 * @returns it, or null.
 */
const hosted = (): HTMLElementTagNameMap["graphty-element"] | null => document.querySelector("graphty-element");

beforeEach(() => {
    iwer = installHeadset();
});

afterEach(() => {
    iwer.uninstall();
});

/**
 * Let the XR session render more frames.
 * @param count - How many.
 */
async function frames(count = 5): Promise<void> {
    const target = iwer.frames() + count;
    await waitFor(() => {
        assert.isAtLeast(iwer.frames(), target, "the session stopped rendering");
    });
}

/**
 * Point the right controller at the menu card for an item and pull its trigger. The cards are
 * found in the XR session's scene, by the names the element gives them, and the controller is
 * turned, where it stands, until its ray reaches the card's center.
 * @param element - the element.
 * @param id - the item's id.
 */
async function press(element: NonNullable<ReturnType<typeof hosted>>, id: string): Promise<void> {
    const helper = element.getXRSessionManager()?.getXRHelper();
    const scene = helper?.baseExperience.camera.getScene();
    const mesh = await waitFor(() => {
        const at = (element.xr?.menu ?? []).findIndex((item) => item.id === id);
        assert.isAtLeast(at, 0, `the menu has no ${id}`);
        const found = scene?.getMeshByName(`graphty-xr-menu-${String(at)}`);
        assert.exists(found, `card ${String(at)} is not drawn`);
        return found;
    });
    const controller = helper?.input.controllers.find((source) => source.inputSource.handedness === "right");
    assert.exists(controller?.pointer, "no right controller");
    const to = mesh.getBoundingInfo().boundingSphere.centerWorld.subtract(controller.pointer.absolutePosition);
    to.normalize();
    // The scene's z runs opposite to WebXR's; a controller points down its -z. The turn that takes
    // -z to the card's direction, as a quaternion (x, y, z, w).
    const [x, y, z] = [to.x, to.y, -to.z];
    const turn = [y, -x, 0, 1 - z];
    const length = Math.hypot(...turn);
    const [qx = 0, qy = 0, qz = 0, qw = 1] = turn.map((value) => value / length);
    iwer.device.controllers.right?.quaternion.set(qx, qy, qz, qw);
    await frames();
    iwer.device.controllers.right?.updateButtonValue("trigger", 1);
    await frames(3);
    iwer.device.controllers.right?.updateButtonValue("trigger", 0);
    await frames(3);
}

/**
 * Open the workspace on a three-node graph and enter VR with both controllers tracked.
 * @returns the element.
 */
async function enterVr(): Promise<NonNullable<ReturnType<typeof hosted>>> {
    await page.viewport(1200, 800);
    render(<Workspace store={createWorkspaceStore({ project: { name: "Untitled", id: 1 } })} />);
    const element = await waitFor(() => {
        const found = hosted();
        assert.isTrue(found?.session.status.ready, "the element is not ready");
        return found;
    });
    assert.exists(element);
    const { session } = element;
    await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
    await session.data.addEdges([
        { src: "a", dst: "b" },
        { src: "a", dst: "c" },
    ]);

    await session.execute({ op: "view.immersive", mode: "vr" });
    await waitFor(() => {
        const controllers = element.getXRSessionManager()?.getXRHelper()?.input.controllers ?? [];
        assert.lengthOf(controllers, 2, "the emulated controllers are not tracked");
    });
    await frames();
    return element;
}

test("in VR, Analyze's menu runs Degree and adds its layer", async () => {
    const element = await enterVr();
    const { session } = element;

    // The app gave the element its menu: Analyze's headings.
    assert.isTrue(
        element.xr?.menu?.some((item) => item.id === "heading:rank"),
        "the app gave the element no menu",
    );
    await press(element, "heading:rank");
    await press(element, "run:degree");
    await waitFor(() => {
        assert.isTrue(
            session.runs.list().some((run) => run.algorithm === "degree" && run.status === "succeeded"),
            "Degree did not run",
        );
        assert.isTrue(
            session.styles.list().some((layer) => layer.name === "Degree"),
            "Degree's layer was not added",
        );
    });
    // Back at the headings.
    assert.isTrue(element.xr?.menu?.some((item) => item.id === "heading:rank"));
});

test("in VR, More pages a long heading and Back returns to the headings", async () => {
    const element = await enterVr();
    const ids = (): string[] => (element.xr?.menu ?? []).map((item) => item.id);

    await press(element, "heading:rank");
    // Six methods, then More and Back.
    const first = ids().filter((id) => id.startsWith("run:"));
    assert.lengthOf(first, 6);
    assert.includeMembers(ids(), ["more:rank:6", "back"]);

    await press(element, "more:rank:6");
    await waitFor(() => {
        assert.notInclude(ids(), "more:rank:6", "More did not page the heading");
    });
    const second = ids().filter((id) => id.startsWith("run:"));
    assert.isAbove(second.length, 0);
    assert.notIncludeMembers(second, first, "the second page repeats the first");
    assert.include(ids(), "back");

    await press(element, "back");
    await waitFor(() => {
        assert.include(ids(), "heading:rank", "Back did not return to the headings");
    });
    assert.notInclude(ids(), "back");
});
