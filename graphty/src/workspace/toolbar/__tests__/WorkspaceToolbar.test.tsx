/**
 * The toolbar without the element: what it draws, its states with nothing drawn, Quick actions
 * and the commands it registers. The element is not registered in this file, so no session
 * arrives; `tasks.real-element.test.tsx` walks the tier 1 tasks on the real element.
 */
import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { act, render, screen, within } from "../../../test/test-utils";
import { createRegistry, defineRegistration, stubCommands } from "../../commands/registry";
import { REGISTRATIONS } from "../../registrations";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { togglePopover } from "../popover";

const OPEN = { project: { name: "Les Miserables", id: 1 } } as const;

/** A command a later package declares but has not built yet: a stub, with a key. */
const LATER = defineRegistration({
    owner: "later",
    commands: stubCommands([{ id: "later.tool", label: "Later tool", group: "View", keys: ["Mod+Alt+L"] }]),
});

describe("the canvas toolbar", () => {
    // The design's frame, 1366 x 768. At the runner's default 414 px the panels leave the canvas
    // no width, the toolbar is clipped, and Mantine hides a popover whose anchor is hidden.
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("draws Analyze, Layout, Camera, Mode, Legend, Table and Quick actions in order", () => {
        render(<Workspace initialState={OPEN} />);

        const toolbar = screen.getByRole("toolbar", { name: "Canvas tools" });
        const names = within(toolbar)
            .getAllByRole("button")
            .map((button) => button.getAttribute("aria-label"));
        assert.deepEqual(names, ["Analyze", "Layout", "Camera", "Mode, 3D", "Legend", "Table", "Quick actions"]);
    });

    it("draws Layout as a network chart and Quick actions as a search", () => {
        render(<Workspace initialState={OPEN} />);

        const icon = (name: string): string | undefined =>
            [...(screen.getByRole("button", { name }).querySelector("svg")?.classList ?? [])].find(
                (c) => c.startsWith("lucide-") && c !== "lucide-icon",
            );
        assert.equal(icon("Layout"), "lucide-chart-network");
        assert.equal(icon("Quick actions"), "lucide-search");
        assert.equal(icon("Camera"), "lucide-camera");
        // The Mode tool's face in 3D is the words "3D", not an icon.
        const mode = screen.getByRole("button", { name: "Mode, 3D" });
        assert.isNull(mode.querySelector("svg"));
        assert.equal(mode.querySelector("[data-mode]")?.textContent, "3D");
    });

    it("draws the clock only while timeline.toggle is registered and shown, and runs it on a click", async () => {
        let hasTime = false;
        let runs = 0;
        const timeline = defineRegistration({
            owner: "timeline",
            commands: [
                {
                    id: "timeline.toggle",
                    label: "Timeline",
                    group: "View",
                    shown: () => hasTime,
                    run: ({ workspace }) => {
                        runs += 1;
                        workspace.set((state) => ({ timelineOpen: !state.timelineOpen }));
                    },
                },
            ],
        });
        const store = createWorkspaceStore(OPEN);
        render(
            <Workspace store={store} registrations={[...REGISTRATIONS.filter((r) => r.owner !== "time"), timeline]} />,
        );
        const toolbar = screen.getByRole("toolbar", { name: "Canvas tools" });
        assert.isNull(within(toolbar).queryByRole("button", { name: "Timeline" }));

        hasTime = true;
        // In the app a session change re-renders the toolbar; here any store change does.
        store.set({ legendShown: false });
        const clock = await within(toolbar).findByRole("button", { name: "Timeline" });
        await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: "Timeline", exact: true }));
        assert.equal(runs, 1);
        // Shut until the reader asks, so the first click opens it.
        assert.isTrue(store.get().timelineOpen);
        assert.equal(clock.getAttribute("aria-pressed"), "true");
    });

    it("disables everything but Quick actions with nothing drawn, saying why", () => {
        render(<Workspace initialState={OPEN} />);

        for (const name of ["Analyze", "Layout", "Camera", "Mode, 3D"]) {
            const button = screen.getByRole("button", { name });
            assert.equal(button.getAttribute("aria-disabled"), "true", name);
            assert.equal(button.getAttribute("aria-description"), "Nothing is drawn", name);
        }
        const table = screen.getByRole("button", { name: "Table" });
        assert.equal(table.getAttribute("aria-disabled"), "true");
        assert.equal(table.getAttribute("aria-description"), "The graph is still loading");
        assert.isFalse(screen.getByRole("button", { name: "Quick actions" }).hasAttribute("aria-disabled"));
    });

    it("gives Legend and Table their own buttons, pressed while showing, and keeps them out of Mode", async () => {
        const store = createWorkspaceStore({ ...OPEN, dialog: "view" });
        render(<Workspace store={store} />);

        const toolbar = screen.getByRole("toolbar", { name: "Canvas tools" });
        // No element comes up in this file, so each says why it cannot switch yet.
        const legend = within(toolbar).getByRole("button", { name: "Legend" });
        // The switch is on, but with no key drawn the toggle does not read pressed.
        assert.equal(legend.getAttribute("aria-pressed"), "false");
        assert.equal(legend.getAttribute("aria-description"), "Nothing is drawn");
        const table = within(toolbar).getByRole("button", { name: "Table" });
        assert.equal(table.getAttribute("aria-pressed"), "false");
        assert.equal(table.getAttribute("aria-description"), "The graph is still loading");

        act(() => {
            store.set({ keyHasEntries: true });
        });
        assert.equal(legend.getAttribute("aria-pressed"), "true", "pressed once a key is drawn");
        act(() => {
            store.set({ keyHasEntries: false, legendAsked: true });
        });
        assert.equal(legend.getAttribute("aria-pressed"), "true", "pressed over nothing once the reader asked");

        const menu = await screen.findByRole("dialog", { name: /^Mode/ });
        assert.notInclude(menu.textContent, "Legend");
        assert.notInclude(menu.textContent, "Table");
    });

    it("names the Switch between 2D and 3D key on the Mode button it would switch to", async () => {
        const { unmount } = render(<Workspace store={createWorkspaceStore({ ...OPEN, dialog: "view" })} />);
        const menu = await screen.findByRole("dialog", { name: /^Mode/ });
        // With no element the canvas reads 3D, so the key sits on 2D, said by its tooltip.
        const twoD = within(menu).getByText("2D", { exact: true });
        assert.equal(twoD.getAttribute("aria-keyshortcuts"), "5");
        assert.isNull(within(menu).getByText("3D", { exact: true }).getAttribute("aria-keyshortcuts"));
        await userEvent.hover(page.getByRole("dialog", { name: /^Mode/ }).getByText("2D", { exact: true }));
        await screen.findByText(/^2D \(5\)/);
        unmount();

        // The row reads the command's binding, so a rebinding moves the shown key with it.
        const rebound = REGISTRATIONS.map((registration) => ({
            ...registration,
            commands: registration.commands.map((command) =>
                command.id === "view.toggle-dimension" ? { ...command, keys: ["Shift+5"] } : command,
            ),
        }));
        render(<Workspace store={createWorkspaceStore({ ...OPEN, dialog: "view" })} registrations={rebound} />);
        const reboundMenu = await screen.findByRole("dialog", { name: /^Mode/ });
        const reboundRow = within(reboundMenu).getByText("2D", { exact: true });
        assert.equal(reboundRow.getAttribute("aria-keyshortcuts"), "Shift+5");
        await userEvent.hover(page.getByRole("dialog", { name: /^Mode/ }).getByText("2D", { exact: true }));
        await screen.findByText(/^2D \(Shift\+5\)/);
    });

    it("opens Quick actions with Ctrl+K, listing built commands by their homes", async () => {
        render(<Workspace initialState={OPEN} registrations={[...REGISTRATIONS, LATER]} />);

        await userEvent.keyboard("{Control>}k{/Control}");
        const list = await screen.findByRole("listbox");
        assert.isNotNull(within(list).getByRole("group", { name: "Analyze" }));
        assert.isNotNull(within(list).getByRole("option", { name: /Keyboard shortcuts/ }));
        // A stub is not listed until its package builds it.
        assert.isNull(within(list).queryByRole("option", { name: /Later tool/ }));
    });

    it("runs a command from Quick actions and closes the palette", async () => {
        render(<Workspace initialState={OPEN} />);

        await userEvent.click(page.getByRole("button", { name: "Quick actions", exact: true }));
        await userEvent.click(page.getByRole("option", { name: /Keyboard shortcuts/ }));
        assert.isNotNull(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
        assert.isNull(screen.queryByRole("listbox"));
    });

    it("holds one popover at a time in the store's dialog slot", () => {
        const store = createWorkspaceStore();
        togglePopover(store, "analyze");
        assert.equal(store.get().dialog, "analyze");
        togglePopover(store, "layout");
        assert.equal(store.get().dialog, "layout");
        togglePopover(store, "layout");
        assert.isNull(store.get().dialog);
    });

    it("builds every Toolbar, Analyze and Layout command (no stubs left)", () => {
        const registry = createRegistry(REGISTRATIONS);
        for (const id of [
            "analyze.open",
            "layout.open",
            "layout.rerun",
            "layout.reshuffle",
            "view.open",
            "view.camera",
            "view.auto-rotate",
            "view.legend",
            "view.fit",
            "view.frame-selection",
            "view.toggle-dimension",
            "quick-actions.open",
            "selection.neighborhood",
        ]) {
            assert.isDefined(registry.built(id), id);
        }
    });
});
