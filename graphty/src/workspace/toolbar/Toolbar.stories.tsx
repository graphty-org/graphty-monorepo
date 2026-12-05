// Storybook does not run src/main.tsx, so the story defines the real <graphty-element> itself.
import "@graphty/graphty-element";

import type { Meta, StoryObj } from "@storybook/react";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { fixWallClock } from "../../test/fixedWallClock";
import { Workspace } from "../Workspace";

type GraphtyElement = HTMLElementTagNameMap["graphty-element"];

/**
 * Two rings of six joined by one bridge edge, laid out on a flat circle, which places them the
 * same way every time: PageRank ranks the bridge's ends highest and Louvain finds the two rings.
 */
const NODES = Array.from({ length: 12 }, (_, i) => ({ id: `n${String(i)}` }));
const ring = (from: number): { source: string; target: string }[] =>
    Array.from({ length: 6 }, (_, i) => ({
        source: `n${String(from + i)}`,
        target: `n${String(from + ((i + 1) % 6))}`,
    }));
const EDGES = [...ring(0), ...ring(6), { source: "n0", target: "n6" }, { source: "n1", target: "n3" }];

const OPEN = { project: { name: "Two rings", id: 1 } } as const;

/**
 * The story's element, once it has upgraded.
 * @param canvasElement - the story's root.
 * @returns the element.
 */
async function elementOf(canvasElement: HTMLElement): Promise<GraphtyElement> {
    await customElements.whenDefined("graphty-element");
    const element = canvasElement.querySelector("graphty-element");
    if (element === null) {
        throw new Error("the story rendered no <graphty-element>");
    }
    return element;
}

/**
 * Loads the two rings into the story's element and waits for a stable frame.
 * @param canvasElement - the story's root.
 * @returns the element.
 */
async function loadRings(canvasElement: HTMLElement): Promise<GraphtyElement> {
    const element = await elementOf(canvasElement);
    await element.session.layout.setDimension("2d");
    await element.session.layout.set("circular", { options: { scale: 0.2 } });
    await element.session.data.addNodes(NODES);
    await element.session.data.addEdges(EDGES);
    await element.waitForStableFrame();
    return element;
}

/**
 * Clicks a toolbar button by its accessible name.
 * @param canvasElement - the story's root.
 * @param name - the button's name.
 */
async function press(canvasElement: HTMLElement, name: string | RegExp): Promise<void> {
    // In the toolbar: the style tree's "+" menu also offers Analyze.
    const toolbar = await within(canvasElement).findByRole("toolbar", { name: "Canvas tools" });
    await userEvent.click(await within(toolbar).findByRole("button", { name }));
}

/** The Mode button, named with the mode its icon shows ("Mode, 2D"). */
const MODE = /^Mode\b/;

/** The body, where popovers render. */
const body = (): ReturnType<typeof within> => within(document.body);

const meta: Meta<typeof Workspace> = {
    title: "Workspace/Toolbar",
    component: Workspace,
    parameters: { layout: "fullscreen" },
    // A run Analyze starts opens in the inspector, whose header shows its start to the second,
    // so runs start on a fixed clock. Its cleanup puts the real clock back when the story ends.
    beforeEach: fixWallClock,
};

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing drawn: Analyze, Layout, Camera, Mode and Legend grayed; Quick actions live (`#/toolbar/nothing-drawn`). */
export const NothingDrawn: Story = { args: { initialState: OPEN } };

/** A graph drawn, nothing open; the legend switch on but no key to draw, so Legend reads not pressed (`#/toolbar/at-rest`). */
export const AtRest: Story = {
    args: { initialState: OPEN },
    play: async ({ canvasElement }) => {
        await loadRings(canvasElement);
    },
};

/** The legend switched off: Legend not pressed (`#/toolbar/legend-off`). */
export const LegendOff: Story = {
    args: { initialState: { ...OPEN, legendShown: false } },
    play: async ({ canvasElement }) => {
        await loadRings(canvasElement);
    },
};

/** The Analyze popover open on its list (`#/analyze-popover/open`). */
export const AnalyzeOpen: Story = {
    args: { initialState: OPEN },
    play: async ({ canvasElement }) => {
        await loadRings(canvasElement);
        await press(canvasElement, "Analyze");
    },
};

/** Filter analyses: "brokers" finds Betweenness (`#/analyze-popover/search`). */
export const AnalyzeFiltered: Story = {
    args: { initialState: OPEN },
    play: async ({ canvasElement }) => {
        await loadRings(canvasElement);
        await press(canvasElement, "Analyze");
        await userEvent.type(await body().findByRole("combobox", { name: "Filter analyses" }), "brokers");
    },
};

/** PageRank picked: its row with its settings button, the cost line and Run (`#/analyze-popover/essentials`). */
export const AnalyzeEssentials: Story = {
    args: { initialState: OPEN },
    play: async ({ canvasElement }) => {
        await loadRings(canvasElement);
        await press(canvasElement, "Analyze");
        await userEvent.click(await body().findByRole("option", { name: /^PageRank/ }));
    },
};

/** PageRank has run: Analyze lists it under Recent and offers to update its row (`#/analyze-popover/revise`). */
export const AnalyzeRevise: Story = {
    args: { initialState: OPEN },
    play: async ({ canvasElement }) => {
        const element = await loadRings(canvasElement);
        await element.session.runs.start("pagerank");
        await element.waitForStableFrame();
        await press(canvasElement, "Analyze");
        const recent = await body().findByRole("group", { name: "Recent" });
        await userEvent.click(within(recent).getByRole("option", { name: /^PageRank/ }));
    },
};

/** Louvain has run from Analyze: the canvas painted with its groups (`#/graph-place/louvain-open`). */
export const AfterLouvain: Story = {
    args: { initialState: OPEN },
    play: async ({ canvasElement }) => {
        const element = await loadRings(canvasElement);
        await press(canvasElement, "Analyze");
        await userEvent.click(await body().findByRole("option", { name: /^Louvain/ }));
        await userEvent.click(await body().findByRole("button", { name: /^Run\b/ }));
        await Promise.all(element.session.runs.list());
        // Run closes the popover and hands focus back to Analyze. A tooltip never opens on focus a
        // script returns, so the capture shows Analyze focused with no tooltip over the canvas.
        const toolbar = within(canvasElement).getByRole("toolbar", { name: "Canvas tools" });
        const analyze = within(toolbar).getByRole("button", { name: "Analyze" });
        await waitFor(() => expect(document.activeElement).toBe(analyze));
        await element.waitForStableFrame();
    },
};

/** The Layout popover: Method with its notes, and Seed where the method takes one (`#/toolbar/layout-open`). */
export const LayoutOpen: Story = {
    args: { initialState: OPEN },
    play: async ({ canvasElement }) => {
        await loadRings(canvasElement);
        await press(canvasElement, "Layout");
    },
};

/** The Camera menu in 2D: the starting cameras (the 3D-only ones disabled), Fit, Fit selection, zoom, and the two switches. */
export const CameraMenu2D: Story = {
    args: { initialState: OPEN },
    play: async ({ canvasElement }) => {
        await loadRings(canvasElement);
        await press(canvasElement, "Camera");
    },
};

/** The Camera menu in 3D: the starting cameras, Fit, Fit selection, Auto-rotate and Focus selected, each with its key. */
export const CameraMenu3D: Story = {
    args: { initialState: OPEN },
    play: async ({ canvasElement }) => {
        const element = await loadRings(canvasElement);
        await element.session.layout.setDimension("3d");
        await element.waitForStableFrame();
        await press(canvasElement, "Camera");
    },
};

/**
 * Saves two cameras of the reader's own in 3D, after the five starting ones, the second on key 2,
 * and a tour through them.
 * @param element - the story's element.
 */
async function saveCamerasAndTour(element: GraphtyElement): Promise<void> {
    await element.session.layout.setDimension("3d");
    await element.waitForStableFrame();
    await element.session.views.save([{ name: "Overview" }]);
    await element.applyCameraView("Top");
    await element.session.views.save([{ name: "From above", key: "2" }]);
    await element.applyCameraView("fitToGraph");
    await element.session.tours.save([
        {
            name: "Walk",
            tour: {
                stops: [
                    { view: "Overview", hold: 2000 },
                    { view: "From above", hold: 2000 },
                ],
            },
        },
    ]);
    await element.waitForStableFrame();
}

/** The Camera menu in 3D with the reader's own cameras listed after the starting ones, each with its key */
export const CameraMenuOwnCameras: Story = {
    args: { initialState: OPEN },
    play: async ({ canvasElement }) => {
        const element = await loadRings(canvasElement);
        await saveCamerasAndTour(element);
        await press(canvasElement, "Camera");
    },
};

/** The Camera menu in 2D with cameras saved in 3D: the 3D-only cameras, the reader's saved in 3D and Auto-rotate are not listed */
export const CameraMenu2DDisabledRows: Story = {
    args: { initialState: OPEN },
    play: async ({ canvasElement }) => {
        const element = await loadRings(canvasElement);
        await saveCamerasAndTour(element);
        await element.session.layout.setDimension("2d");
        await element.waitForStableFrame();
        await press(canvasElement, "Camera");
    },
};

/** A tour holding on its first stop: the Camera tool is Stop (Esc), in Camera's place, 8 px from Mode */
export const TourPlayingCameraIsStop: Story = {
    args: { initialState: OPEN },
    play: async ({ canvasElement }) => {
        const element = await loadRings(canvasElement);
        await saveCamerasAndTour(element);
        // A hold far past the capture, on a jump with no flight, so the camera stands still.
        await element.session.tours.save([{ name: "Hold", tour: { stops: [{ view: "Overview", hold: 3_600_000 }] } }]);
        void element.playTour("Hold");
        const toolbar = await within(canvasElement).findByRole("toolbar", { name: "Canvas tools" });
        await within(toolbar).findByRole("button", { name: "Stop tour" });
        await expect(within(toolbar).queryByRole("button", { name: "Camera" })).toBeNull();
        await element.waitForStableFrame();
    },
};

/** The Mode pop-over: one line of grouped buttons, 2D, 3D, VR and AR, the current mode checked, VR and AR disabled. */
export const ModeMenu: Story = {
    args: { initialState: OPEN },
    play: async ({ canvasElement }) => {
        await loadRings(canvasElement);
        await press(canvasElement, MODE);
    },
};

/** Quick actions: every built command by its home (`#/commands-and-search/quick-actions`). */
export const QuickActions: Story = {
    args: { initialState: OPEN },
    play: async ({ canvasElement }) => {
        await loadRings(canvasElement);
        await press(canvasElement, "Quick actions");
    },
};

/** One node selected: the toolbar is unchanged and nothing sits above it (`#/selection-bar/one-node`). */
export const OneNodeSelected: Story = {
    args: { initialState: OPEN },
    play: async ({ canvasElement }) => {
        const element = await loadRings(canvasElement);
        await element.session.selection.apply({ nodes: ["n0"] });
        await element.waitForStableFrame();
        await expect(within(canvasElement).queryByRole("toolbar", { name: "Selection" })).toBeNull();
    },
};
