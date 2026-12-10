/**
 * The tier 1 tasks this package delivers, each walked from the empty app on the REAL
 * graphty-element: T7 (rank nodes), T8 (find groups) and T11 (a readable layout), plus the Mode and Camera
 * menus, the Legend and Table tools, and a node's neighborhood. Every assertion reads what the element reports, never pixels.
 *
 * Opening the sample goes through the element's own import by URL, as the Start screen package
 * will; until that package lands its sample cards are not drawn, so the walk calls the same door.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { RunId } from "@graphty/graphty-element/catalog";
import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { measureSurface } from "../../../test/input-rules";
import { panelsCaughtUp, render, screen, waitFor, within } from "../../../test/test-utils";
import { readableName } from "../../style/words";
import { Workspace } from "../../Workspace";

/**
 * A new, empty project, then Zachary's karate club opened through the element's
 * import, with the layout the element recommends for it.
 * @param place - the place to open on ("data" shows Filters), or the default one.
 * @returns the session, with the sample loaded.
 */
async function openKarate(place?: "data"): Promise<GraphSession> {
    render(<Workspace initialState={{ project: { name: "Untitled", id: 1 }, place }} />);
    let session: GraphSession | undefined;
    await waitFor(() => {
        session = document.querySelector("graphty-element")?.session;
        assert.isDefined(session);
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.import({ config: { url: "/samples/karate.gml" } }, { layout: "recommended" });
    const loaded = session;
    assert.equal(loaded.data.statistics().nodeCount, 34);
    await waitFor(() => {
        assert.isFalse(analyzeTool().hasAttribute("aria-disabled"));
    });
    return loaded;
}

/**
 * The toolbar's Analyze tool. The Graph place's footer line carries an Analyze link too.
 * @returns the tool.
 */
function analyzeTool(): HTMLElement {
    return within(screen.getByRole("toolbar", { name: "Canvas tools" })).getByRole("button", { name: "Analyze" });
}

/**
 * Opens Analyze, filters, picks an entry and runs it with its defaults.
 * @param filter - what to type in Filter analyses.
 * @param entry - the entry's name.
 */
async function analyze(filter: string, entry: string): Promise<void> {
    await userEvent.click(analyzeTool());
    const box = page.getByRole("combobox", { name: "Filter analyses", exact: true });
    await userEvent.type(box, filter);
    await userEvent.click(page.getByRole("option", { name: new RegExp(`^${entry}`) }));
    await userEvent.click(page.getByRole("button", { name: /^Run\b/ }));
}

/**
 * Waits for the run of an algorithm to finish.
 * @param session - the session.
 * @param algorithm - the algorithm key.
 * @returns the run's id (not the run: a run is awaitable, so returning it would await its result).
 */
async function finished(session: GraphSession, algorithm: string): Promise<RunId> {
    let found: RunId | undefined;
    await waitFor(() => {
        const run = session.runs.list().find((r) => r.algorithm === algorithm);
        assert.equal(run?.status, "succeeded");
        found = run?.id;
    });
    if (found === undefined) {
        throw new Error(`no ${algorithm} run`);
    }
    return found;
}

// Every experiment stays off here.
withFeatures([]);

describe("tier 1 tasks from the toolbar, on the real element", () => {
    // The design's frame, 1366 x 768. At the runner's default 414 px the panels leave the canvas
    // no width, the toolbar is clipped, and Mantine hides a popover whose anchor is hidden.
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("Table on the toolbar opens the table dock and closes it; no Timeline without a time column", async () => {
        await openKarate();
        const toolbar = screen.getByRole("toolbar", { name: "Canvas tools" });
        const table = within(toolbar).getByRole("button", { name: "Table" });
        assert.isNull(screen.queryByRole("region", { name: "Table" }));

        await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: "Table", exact: true }));
        assert.isNotNull(await screen.findByRole("region", { name: "Table" }));
        assert.equal(table.getAttribute("aria-pressed"), "true");
        // Karate has no column with the time role, so the clock is not drawn.
        assert.isNull(within(toolbar).queryByRole("button", { name: "Timeline" }));

        await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: "Table", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("region", { name: "Table" }));
        });
    });

    it("T7: Analyze > PageRank runs, lands painted, and Analyze then offers to update its row", async () => {
        const session = await openKarate();
        // The finished load is announced with its size, read from the element.
        await screen.findByText("Untitled: 34 nodes, 78 edges");

        await analyze("PageRank", "PageRank");
        // Running closes the popover; a screen reader hears the run start, then, on the same
        // line, that it finished (on Karate it may already have).
        await waitFor(() => {
            assert.isNull(screen.queryByRole("combobox", { name: "Filter analyses" }));
        });
        assert.isNotNull(screen.getByText(/^PageRank (added, running|finished: .+ ranks first, .+)$/));
        // Focus goes back to Analyze, not to the page.
        await waitFor(() => {
            assert.equal(document.activeElement, analyzeTool());
        });

        const runId = await finished(session, "pagerank");
        // It names the node that ranks first.
        await screen.findByText(/^PageRank finished: .+ ranks first, .+$/);
        // The run's suggested style landed as a layer bound to the run: it paints.
        await waitFor(() => {
            assert.isAbove(session.runs.bindings(runId).length, 0);
        });

        const steps = session.history.steps.length;
        // Picking it again revises the same row, so the button says so; with the settings the
        // layer already shows, pressing it would change nothing, so it is not offered.
        await userEvent.click(analyzeTool());
        const recent = await screen.findByRole("group", { name: "Recent" });
        await userEvent.click(page.elementLocator(recent).getByRole("option", { name: /^PageRank/ }));
        const update = await screen.findByRole("button", { name: "Update PageRank layer" });
        assert.strictEqual(update.getAttribute("aria-disabled"), "true");
        // A real press on the dimmed button (force: it is aria-disabled, so it would wait for enabled).
        await userEvent.click(page.getByRole("button", { name: "Update PageRank layer", exact: true }), {
            force: true,
        });
        assert.strictEqual(session.history.steps.length, steps, "pressing it records nothing");
        assert.isNotNull(screen.getByText("PageRank is up to date with these settings."));
        assert.isNotNull(screen.getByRole("combobox", { name: "Filter analyses" }), "Analyze stays open");
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("combobox", { name: "Filter analyses" }));
        });
    });

    it("a run that made no layer (canceled) leaves Analyze offering Run, not Update <name> layer", async () => {
        const session = await openKarate();
        const run = session.runs.start("betweenness");
        run.cancel();
        await waitFor(() => {
            assert.equal(session.runs.get(run.id)?.status, "canceled");
        });
        assert.lengthOf(session.runs.bindings(run.id), 0);

        await userEvent.click(analyzeTool());
        await userEvent.type(page.getByRole("combobox", { name: "Filter analyses", exact: true }), "Betweenness");
        await userEvent.click(page.getByRole("option", { name: /^Betweenness/ }));
        const action = await screen.findByRole("button", { name: /^(Run\b|(Update|Add) Betweenness layer)/ });
        assert.match(action.textContent ?? "", /^Run\b/);
        await userEvent.keyboard("{Escape}");
        await userEvent.keyboard("{Escape}");
    });

    it("Analyze picks and runs from the keyboard alone: a single match on Enter, Arrow keys otherwise", async () => {
        const session = await openKarate();

        // A single match: typing then Enter chooses it, focus moves to its Run, and Enter runs it.
        await userEvent.click(analyzeTool());
        await userEvent.type(page.getByRole("combobox", { name: "Filter analyses", exact: true }), "brokers{Enter}");
        const run = await screen.findByRole("button", { name: "Run Betweenness" });
        await waitFor(() => {
            assert.equal(document.activeElement, run);
        });
        await userEvent.keyboard("{Enter}");
        await finished(session, "betweenness");

        // No filter: ArrowDown moves the active entry, ArrowUp moves it back, Enter chooses it.
        await userEvent.click(analyzeTool());
        const box = await screen.findByRole("combobox", { name: "Filter analyses" });
        assert.isNull(box.getAttribute("aria-activedescendant"));
        await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowUp}");
        const options = screen.getAllByRole("option");
        assert.equal(box.getAttribute("aria-activedescendant"), options[1].id);
        assert.equal(options[1].getAttribute("aria-selected"), "true");
        assert.equal(document.activeElement, box);
        const name = options[1].getAttribute("aria-label") ?? "";
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.isTrue(screen.getAllByRole("option")[1].hasAttribute("data-chosen"), `${name} is chosen`);
        });
        assert.isNotNull(screen.getByRole("button", { name: new RegExp(`^(Run|Update|Add) ${name}`) }));
    });

    it("T8: after Betweenness, Analyze > Find groups > Louvain runs and paints", async () => {
        const session = await openKarate();

        // "brokers" finds Betweenness, the design's filter example.
        await analyze("brokers", "Betweenness");
        await finished(session, "betweenness");
        await analyze("communities", "Louvain");
        const louvain = await finished(session, "louvain");
        await waitFor(() => {
            assert.isAbove(session.runs.bindings(louvain).length, 0);
        });
    });

    it("a run whose folder of groups was deleted: the notice keeps its results, and Add Louvain layers puts it back without a rerun", async () => {
        const session = await openKarate();
        await analyze("communities", "Louvain");
        const louvain = await finished(session, "louvain");
        await waitFor(() => {
            assert.isAbove(session.runs.bindings(louvain).length, 0);
        });
        if (screen.queryByRole("tree", { name: "Style layers" }) === null) {
            await userEvent.click(page.getByRole("button", { name: "Graph", exact: true }));
        }
        const tree = await screen.findByRole("tree", { name: "Style layers" });
        // A grouping run's groups are layers in a folder named for it.
        await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Louvain, folder, / }));
        await userEvent.keyboard("{Delete}");
        await waitFor(() => {
            assert.isNull(within(tree).queryByRole("treeitem", { name: /^Louvain, folder, / }));
            assert.lengthOf(session.runs.bindings(louvain), 0);
        });
        // The toast; the workspace's status line speaks the same words.
        await screen.findByText("Deleted Louvain. Its results are kept.", { selector: ".cm-toast-message" });
        const computedAt = session.runs.get(louvain)?.startedAt;

        await userEvent.click(analyzeTool());
        await userEvent.type(page.getByRole("combobox", { name: "Filter analyses", exact: true }), "communities");
        await userEvent.click(page.getByRole("option", { name: /^Louvain/ }));
        await userEvent.click(page.getByRole("button", { name: "Add Louvain layers", exact: true }));
        // Nothing needs computing again, so the run settles once whatever Analyze asked of it has.
        await session.runs.get(louvain)?.then(
            () => undefined,
            () => undefined,
        );
        await session.styles.settled();
        assert.isAbove(session.runs.bindings(louvain).length, 0, "the run painted its layer again");
        assert.equal(session.runs.get(louvain)?.startedAt, computedAt, "restored from the stored result");
        await within(tree).findByRole("treeitem", { name: /^Louvain, folder, / });
    });

    it("a run's layer, its key entry and its values go by the algorithm's name: Closeness, not Reach", async () => {
        const session = await openKarate();
        await analyze("Closeness", "Closeness");
        const closeness = await finished(session, "closeness");
        await waitFor(() => {
            assert.isAbove(session.runs.bindings(closeness).length, 0);
        });
        if (screen.queryByRole("tree", { name: "Style layers" }) === null) {
            await userEvent.click(page.getByRole("button", { name: "Graph", exact: true }));
        }
        const tree = await screen.findByRole("tree", { name: "Style layers" });
        await within(tree).findByRole("treeitem", { name: /^Closeness, (node |edge |node and edge )?layer/ });
        assert.notMatch(tree.textContent ?? "", /Reach/);
        const legend = await screen.findByRole("region", { name: "Legend" });
        await within(legend).findByRole("group", { name: "Color: Closeness" });
        const names = session.data
            .readableValues()
            .filter((value) => value.runId === closeness)
            .map((value) => readableName(session, value).name);
        assert.include(names, "Closeness");
        assert.include(names, "Closeness rank (1 = highest)");
        assert.notInclude(names.join(), "Reach");
    });

    it("T11: the Layout popover shows the recommended layout and choosing another lays out again, one undo step", async () => {
        const session = await openKarate();
        const before = session.layout.id;

        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        // The graph's inspector shows the same group; this one is the popover's.
        const popover = await screen.findByRole("dialog", { name: "Layout" });
        // The sample opened on the layout the element recommends: checked, and the list says so.
        const current = within(popover)
            .getAllByRole("option")
            .find((row) => row.getAttribute("aria-selected") === "true");
        assert.isDefined(current);
        assert.isNotNull(current?.querySelector('[role="img"][aria-label="Recommended"]'), "the Recommended mark");

        await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^Circle(?!s)/ }));
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));
        await waitFor(() => {
            assert.equal(session.layout.id, "circular");
        });

        // Re-run layout, from Quick actions, lays the same method out again.
        await userEvent.keyboard("{Escape}");
        const { generation } = session.positions;
        await userEvent.keyboard("{Control>}k{/Control}");
        await userEvent.click(page.getByRole("option", { name: /Re-run layout/ }));
        await waitFor(() => {
            assert.notEqual(session.positions.generation, generation);
            // Recorded as a re-run, not as a change of layout.
            assert.equal(session.history.steps.at(-1)?.fact.code, "layout.rerun");
        });
        assert.equal(session.layout.id, "circular");

        // Undo takes back the re-run, then the change of method.
        await session.undo();
        await session.undo();
        assert.equal(session.layout.id, before);
    });

    it("names the view mode on the Mode tool, shows it as words, and offers 2D, 3D, VR and AR", async () => {
        const session = await openKarate();
        const toolbar = screen.getByRole("toolbar", { name: "Canvas tools" });
        // Named with the mode its face shows (WCAG 2.5.3).
        const view = within(toolbar).getByRole("button", { name: "Mode, 3D" });
        const face = (): string | null | undefined => view.querySelector("[data-mode]")?.getAttribute("data-mode");
        assert.equal(face(), "3d");
        assert.equal(view.textContent, "3D");
        // No XR buttons on the canvas: the menu is the one way in.
        assert.isNull(document.querySelector("graphty-element .xr-button-container, .xr-button-container"));

        await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: "Mode, 3D", exact: true }));
        // The Mode tool opens one line of grouped buttons: 2D | 3D | VR | AR.
        const menu = await screen.findByRole("dialog", { name: /^Mode/ });
        assert.equal(measureSurface(menu).rows, 1, "one line");
        assert.isNull(within(menu).queryByRole("menuitemradio"), "no menu rows");
        const radio = (name: string): HTMLInputElement => within(menu).getByRole<HTMLInputElement>("radio", { name });
        assert.isTrue(radio("3D").checked);
        // Key 5 is named on the button it switches to, not on the current one.
        assert.equal(within(menu).getByText("2D", { exact: true }).getAttribute("aria-keyshortcuts"), "5");
        assert.isNull(within(menu).getByText("3D", { exact: true }).getAttribute("aria-keyshortcuts"));
        // Without a headset (the test browser), VR and AR are disabled.
        for (const name of ["VR", "AR"]) {
            assert.isTrue(radio(name).disabled, name);
        }
        // The camera moves are the Camera tool's, not here.
        assert.isNull(within(menu).queryByRole("menuitem", { name: /^Front/ }));
        // The workspace turns XR on (graphty-element leaves it off unless a page asks), so a
        // missing mode is the browser's answer, never "disabled".
        const { reasons } = session.capabilities.xr;
        assert.notEqual(reasons.vr, "disabled");
        assert.notEqual(reasons.ar, "disabled");

        await userEvent.click(page.elementLocator(menu).getByText("2D", { exact: true }));
        await waitFor(() => {
            assert.equal(session.layout.dimension, "2d");
            assert.equal(face(), "2d");
        });
        await panelsCaughtUp(session);
        assert.equal(view.textContent, "2D");
        assert.equal(view.getAttribute("aria-label"), "Mode, 2D");
        await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: "Mode, 2D", exact: true }));
        const flat = await screen.findByRole("dialog", { name: /^Mode/ });
        assert.equal(within(flat).getByText("3D", { exact: true }).getAttribute("aria-keyshortcuts"), "5");
        // Key 5 switches back, and the face says so.
        await userEvent.keyboard("{Escape}");
        await userEvent.keyboard("5");
        await waitFor(() => {
            assert.equal(session.layout.dimension, "3d");
            assert.equal(view.textContent, "3D");
        });
    });

    it("moves the camera from the Camera tool, turns Auto-rotate on and off, and keeps 3D views for 3D", async () => {
        const session = await openKarate();
        const element = document.querySelector("graphty-element");
        assert.isNotNull(element);
        if (element === null) {
            return;
        }
        const camera = page
            .getByRole("toolbar", { name: "Canvas tools", exact: true })
            .getByRole("button", { name: "Camera", exact: true });
        const open = async (): Promise<HTMLElement> => {
            await userEvent.click(camera);
            return screen.findByRole("menu", { name: /^Camera/ });
        };

        let menu = await open();
        for (const name of [/^Fit(?! selection)/, /^Fit selection/, /^Front/, /^Side/, /^Top/, /^Isometric/]) {
            assert.isNotNull(within(menu).getByRole("menuitem", { name }));
        }
        // Each standard view shows its key on its row.
        assert.include(within(menu).getByRole("menuitem", { name: /^Front/ }).textContent, "1");
        assert.include(within(menu).getByRole("menuitem", { name: /^Top/ }).textContent, "7");
        // Zoom is the canvas's navigation buttons, never a Camera row.
        assert.isNull(within(menu).queryByRole("menuitem", { name: /^Zoom in/ }));
        const rotate = within(menu).getByRole("menuitemcheckbox", { name: /^Auto-rotate/ });
        assert.equal(rotate.getAttribute("aria-checked"), "false");
        // Auto-rotate shows its key, 9, on its row.
        assert.equal(rotate.getAttribute("aria-keyshortcuts"), "9");
        assert.equal(element.autoRotate, 0);
        await userEvent.click(page.elementLocator(menu).getByRole("menuitemcheckbox", { name: /^Auto-rotate/ }));
        await waitFor(() => {
            assert.isAbove(element.autoRotate, 0);
        });

        menu = await open();
        const on = within(menu).getByRole("menuitemcheckbox", { name: /^Auto-rotate/ });
        assert.equal(on.getAttribute("aria-checked"), "true");
        await userEvent.click(page.elementLocator(menu).getByRole("menuitemcheckbox", { name: /^Auto-rotate/ }));
        await waitFor(() => {
            assert.equal(element.autoRotate, 0);
        });

        // 9 turns it on and off from the keyboard.
        await userEvent.keyboard("9");
        await waitFor(() => {
            assert.isAbove(element.autoRotate, 0);
        });
        await userEvent.keyboard("9");
        await waitFor(() => {
            assert.equal(element.autoRotate, 0);
        });

        await session.layout.setDimension("2d");
        menu = await open();
        // In 2D the starting cameras that follow 3D-only views, and Auto-rotate, are not listed;
        // Top works in 2D. Zoom is the canvas's navigation buttons, never a Camera row.
        assert.notEqual(within(menu).getByRole("menuitem", { name: /^Top/ }).getAttribute("aria-disabled"), "true");
        for (const name of [/^Front/, /^Side/, /^Isometric/]) {
            assert.isNull(within(menu).queryByRole("menuitem", { name }));
        }
        assert.isNull(within(menu).queryByRole("menuitemcheckbox", { name: /^Auto-rotate/ }));
        assert.isNull(within(menu).queryByRole("menuitem", { name: /^Zoom/ }));
    });

    it("turns Focus selected off in the Views place, leaving the camera where it is on a pick", async () => {
        const session = await openKarate();
        const element = document.querySelector("graphty-element");
        assert.isNotNull(element);
        if (element === null) {
            return;
        }
        await element.waitForStableFrame();
        // Focus selected lives with the cameras in the Views place, never on the Camera menu.
        await userEvent.click(
            page
                .getByRole("toolbar", { name: "Canvas tools", exact: true })
                .getByRole("button", { name: "Camera", exact: true }),
        );
        const menu = await screen.findByRole("menu", { name: /^Camera/ });
        assert.isNull(within(menu).queryByRole("menuitemcheckbox", { name: /^Focus selected/ }));
        await userEvent.keyboard("{Escape}");
        await userEvent.click(
            page
                .getByRole("toolbar", { name: "Places", exact: true })
                .getByRole("button", { name: "Views", exact: true }),
        );
        const place = await screen.findByRole("region", { name: "Views place" });

        // Focus selected is on, and turning it off leaves the camera where it is on a pick.
        const follow = within(place).getByRole<HTMLInputElement>("checkbox", { name: "Focus selected" });
        assert.isTrue(follow.checked);
        await userEvent.click(page.elementLocator(place).getByRole("checkbox", { name: "Focus selected" }));
        await waitFor(() => {
            assert.isFalse(element.layoutBehavior?.camera?.pivotOnSelection);
        });
        await element.waitForStableFrame();
        const before = element.getCameraState();
        await session.selection.apply({ nodes: [session.data.nodes()[0].id] }, "replace", { cause: "user" });
        await element.waitForStableFrame();
        assert.deepEqual(element.getCameraState().target, before.target);
        assert.isFalse(within(place).getByRole<HTMLInputElement>("checkbox", { name: "Focus selected" }).checked);
    });

    it("frames a selected edge's two ends with Fit selection, and disables it with nothing selected", async () => {
        const session = await openKarate();
        const element = document.querySelector("graphty-element");
        assert.isNotNull(element);
        if (element === null) {
            return;
        }
        // Fit selection frames the ends where they are when it is pressed, and the layout is
        // still moving them after the queue empties: wait for the drawing to stop.
        await element.waitForStableFrame();
        const view = page
            .getByRole("toolbar", { name: "Canvas tools", exact: true })
            .getByRole("button", { name: "Camera", exact: true });
        const frameRow = async (): Promise<HTMLElement> => {
            await userEvent.click(view);
            const menu = await screen.findByRole("menu", { name: /^Camera/ });
            return within(menu).getByRole("menuitem", { name: /^Fit selection/ });
        };

        assert.equal((await frameRow()).getAttribute("aria-disabled"), "true", "nothing selected");
        await userEvent.keyboard("{Escape}");

        const edge = session.data.edges()[0];
        await session.selection.apply({ edges: [edge.id] });
        assert.lengthOf(session.selection.nodes, 0, "only the edge is selected");
        const ends = { nodes: [edge.source, edge.target] };
        assert.notDeepEqual(
            element.resolveCameraPreset("fitToGraph", ends),
            element.resolveCameraPreset("fitToGraph"),
            "the ends frame differently",
        );

        const row = await frameRow();
        assert.notEqual(row.getAttribute("aria-disabled"), "true", "an edge is selected");
        await userEvent.click(row);
        await waitFor(() => {
            // Measured when compared, so a canvas resized by the inspector opening counts. From
            // the angle the camera looks from: framing keeps it.
            const expected = element.resolveCameraPreset("fitToGraph", { ...ends, params: { keepAngle: true } });
            const now = element.getCameraState();
            const { position, target } = expected;
            assert.isDefined(position);
            assert.isDefined(target);
            for (const axis of ["x", "y", "z"] as const) {
                assert.closeTo(now.target?.[axis] ?? Number.NaN, target?.[axis] ?? 0, 1e-3, `target.${axis}`);
            }
            // The reported position carries the shift that centers the view on the part the
            // toolbar leaves free; the distance from what it looks at is the framing.
            const span = (axis: "x" | "y" | "z"): number => (position?.[axis] ?? 0) - (target?.[axis] ?? 0);
            assert.closeTo(now.cameraDistance ?? Number.NaN, Math.hypot(span("x"), span("y"), span("z")), 1e-3);
        });
    });

    it("says what f framed, by the node's name", async () => {
        const session = await openKarate();
        const node = session.data.nodes()[0].id;
        await session.selection.apply({ nodes: [node] });
        const name = session.data.name(node) ?? String(node);
        await userEvent.keyboard("f");
        // Said once the framing's camera animation (a second long) has finished.
        await waitFor(() => {
            assert.include(
                screen.getAllByRole("status").map((status) => status.textContent),
                `Framed ${name}`,
            );
        });
    });

    it("switches to 2D with 5, and opens a node's neighborhood from its Degree row, reaches two hops and filters to it", async () => {
        const session = await openKarate();

        // The graph's inspector holds the Layout group, whose closed Select stays mounted; a
        // single-key shortcut must still fire beside it.
        await userEvent.keyboard("5");
        await waitFor(() => {
            assert.equal(session.layout.dimension, "2d");
        });

        const node = session.data.nodes()[0].id;
        await session.selection.apply({ nodes: [node] });
        // A selection changes nothing about the toolbar: no bar appears above it.
        const values = await screen.findByRole("group", { name: "Summary values" });
        assert.isNull(screen.queryByRole("toolbar", { name: "Selection" }));

        await userEvent.click(page.elementLocator(values).getByRole("button", { name: /Degree/ }));
        let neighborhood = 0;
        await waitFor(() => {
            neighborhood = session.selection.nodes.length;
            assert.isAbove(neighborhood, 1);
            // The inspector shows the node's neighborhood, not a plain selection.
            assert.isNotNull(document.querySelector('[data-inspected="neighborhood"]'));
        });

        // Hops 2 in the list's header reselects two hops out and relists; the list, the
        // selection and the status line agree on the count.
        const hops = page.getByRole("spinbutton", { name: "Hops", exact: true });
        await userEvent.clear(hops);
        await userEvent.type(hops, "2{Enter}");
        await waitFor(() => {
            assert.isAbove(session.selection.nodes.length, neighborhood);
            assert.isNotNull(document.querySelector('[data-inspected="neighborhood"]'));
        });
        const grown = session.selection.nodes.length - 1;
        const heading = `${session.data.name(node) ?? String(node)} and ${String(grown)} connections`;
        const words = `${heading} within 2 hops`;
        await screen.findByRole("group", { name: heading });
        await waitFor(() => {
            assert.include(
                screen.getAllByRole("status").map((status) => status.textContent),
                words,
            );
        });
        // Karate is undirected, so there is no way to choose to follow.
        assert.isNull(screen.queryByRole("radiogroup", { name: "Follow" }));
        // The neighborhood has one home: no Grow by one hop in its "...".
        await userEvent.click(page.getByRole("button", { name: "Neighborhood actions", exact: true }));
        await screen.findByRole("menuitem", { name: /Fit selection/ });
        assert.isNull(screen.queryByRole("menuitem", { name: /Grow by one hop/ }));
        await userEvent.keyboard("{Escape}");

        // Filter to neighbors adds one card keeping the same two hops.
        await userEvent.click(page.getByRole("button", { name: "Filter to neighbors", exact: true }));
        await waitFor(() => {
            assert.deepEqual(
                session.visibility.conditions.map((c) => c.rule),
                [{ kind: "neighborhood", seeds: [node], depth: 2 }],
            );
            assert.equal(session.visibility.summary.visibleNodes, grown + 1);
        });
        await panelsCaughtUp(session);
        // A command, not a toggle: pressed again it leaves the one card, on.
        await userEvent.click(page.getByRole("button", { name: "Filter to neighbors", exact: true }), { force: true });
        await waitFor(() => {
            assert.deepEqual(
                session.visibility.conditions.map((c) => [c.on, c.rule]),
                [[true, { kind: "neighborhood", seeds: [node], depth: 2 }]],
            );
        });
    });

    it("Filter to neighbors pressed twice keeps one card on; its box in Filters turns it off and keeps it listed", async () => {
        const session = await openKarate("data");
        const node = session.data.nodes()[0].id;
        const name = session.data.name(node) ?? String(node);
        await session.selection.apply({ nodes: [node] });
        const degree = async (): Promise<void> => {
            const values = await screen.findByRole("group", { name: "Summary values" });
            await userEvent.click(page.elementLocator(values).getByRole("button", { name: /Degree/ }));
        };

        // Open at one hop, reach two, filter to it, twice.
        await degree();
        const hops = page.getByRole("spinbutton", { name: "Hops", exact: true });
        await userEvent.clear(hops);
        await userEvent.type(hops, "2{Enter}");
        await waitFor(() => {
            assert.isTrue(
                screen.getAllByRole("status").some((status) => /within 2 hops$/.test(status.textContent ?? "")),
            );
        });
        const command = screen.getByRole("button", { name: "Filter to neighbors" });
        // A plain command: never drawn as pressed.
        assert.isNull(command.getAttribute("aria-pressed"));
        const grown = session.selection.nodes.length - 1;
        await userEvent.click(page.getByRole("button", { name: "Filter to neighbors", exact: true }));
        await waitFor(() => {
            assert.equal(session.visibility.summary.visibleNodes, grown + 1);
        });
        // Its card is on at this reach, so a second press would change nothing: the command is
        // drawn disabled, and its tooltip, still shown on hover, says why.
        await waitFor(() => {
            assert.equal(command.getAttribute("data-disabled"), "true");
            assert.equal(command.getAttribute("aria-disabled"), "true");
        });
        await userEvent.hover(page.getByRole("button", { name: "Filter to neighbors", exact: true }));
        await screen.findByText("The drawing already shows only this neighborhood. Its card in Filters turns it off");
        await userEvent.click(page.getByRole("button", { name: "Filter to neighbors", exact: true }), { force: true });
        await waitFor(() => {
            assert.deepEqual(
                session.visibility.conditions.map((c) => [c.on, c.rule]),
                [[true, { kind: "neighborhood", seeds: [node], depth: 2 }]],
            );
            assert.equal(session.visibility.summary.visibleNodes, grown + 1);
        });
        assert.isNull(command.getAttribute("aria-pressed"));

        // Back to the node, then its Degree row again: the list opens at the filter's two hops.
        await userEvent.click(page.getByRole("button", { name: `Back to ${name}`, exact: true }));
        await degree();
        const words = `${name} and ${String(grown)} connections`;
        await screen.findByRole("group", { name: words });
        const reopened = await screen.findByRole<HTMLInputElement>("spinbutton", { name: "Hops" });
        assert.equal(reopened.value, "2");
        // Reopened under its own filter, the command is still disabled.
        assert.equal(screen.getByRole("button", { name: "Filter to neighbors" }).getAttribute("data-disabled"), "true");
        assert.equal(session.selection.nodes.length, grown + 1);
        // The heading is drawn whole: wrapped, never cut.
        const heading = screen
            .getByRole("group", { name: words })
            .querySelector<HTMLElement>('[data-testid="control-section-name"]');
        assert.isNotNull(heading);
        assert.equal(heading?.scrollWidth, heading?.clientWidth);
        assert.isAtMost(heading?.scrollHeight ?? 0, heading?.clientHeight ?? 0);

        // The card's box in Filters turns it off: every node is drawn again, and the card stays
        // listed.
        const filters = within(screen.getByRole("region", { name: "Data place" })).getByRole("list", {
            name: "Filters",
        });
        await userEvent.click(page.elementLocator(filters).getByRole("checkbox", { name: /^Use\b/ }));
        await waitFor(() => {
            assert.equal(session.visibility.summary.visibleNodes, 34);
            assert.deepEqual(
                session.visibility.conditions.map((c) => c.on),
                [false],
            );
        });
        await panelsCaughtUp(session);
        assert.lengthOf(within(filters).getAllByRole("listitem"), 1, "the card stays listed");
        // With the card off, the command is enabled again.
        await waitFor(() => {
            assert.isNull(screen.getByRole("button", { name: "Filter to neighbors" }).getAttribute("data-disabled"));
        });

        // Pressed again, the command turns that same card back on.
        await userEvent.click(page.getByRole("button", { name: "Filter to neighbors", exact: true }));
        await waitFor(() => {
            assert.deepEqual(
                session.visibility.conditions.map((c) => [c.on, c.rule]),
                [[true, { kind: "neighborhood", seeds: [node], depth: 2 }]],
            );
        });
    });

    it("opens Filters from the Graph place through Quick actions, with a new card open", async () => {
        await openKarate();
        assert.isNull(screen.queryByRole("region", { name: "Data place" }));
        await userEvent.keyboard("{Control>}k{/Control}");
        await userEvent.keyboard("filter");
        await userEvent.click(page.getByRole("option", { name: /^Filters/ }));
        await screen.findByRole("region", { name: "Data place" });
        // The new card opens in the selection workspace, its Value field ready.
        await screen.findByRole("button", { name: "Value" });
    });
});
it("shows and hides the legend and the table from their own toolbar buttons, pressed while showing", async () => {
    const session = await openKarate();
    const run = session.runs.start("pagerank");
    await run;
    await screen.findByRole("region", { name: "Legend" });
    const toolbar = screen.getByRole("toolbar", { name: "Canvas tools" });
    const legend = within(toolbar).getByRole("button", { name: "Legend" });
    const table = within(toolbar).getByRole("button", { name: "Table" });
    assert.equal(legend.getAttribute("aria-pressed"), "true");
    assert.equal(table.getAttribute("aria-pressed"), "false");
    assert.isNull(screen.queryByRole("region", { name: "Table" }));

    await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: "Legend", exact: true }));
    await waitFor(() => {
        assert.isNull(screen.queryByRole("region", { name: "Legend" }));
    });
    assert.equal(legend.getAttribute("aria-pressed"), "false");
    await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: "Legend", exact: true }));
    await screen.findByRole("region", { name: "Legend" });
    assert.equal(legend.getAttribute("aria-pressed"), "true");

    await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: "Table", exact: true }));
    await screen.findByRole("region", { name: "Table" });
    assert.equal(table.getAttribute("aria-pressed"), "true");
    await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: "Table", exact: true }));
    await waitFor(() => {
        assert.isNull(screen.queryByRole("region", { name: "Table" }));
    });
    assert.equal(table.getAttribute("aria-pressed"), "false");
});
