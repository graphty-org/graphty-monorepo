/**
 * The Layout popover and the inspector's Layout group on the REAL graphty-element: the list of
 * every layout, a form that runs nothing until Apply, and Flat, which draws Force flat in the
 * 3D view through the element's published `dim`. The Mode tool is the one 2D | 3D control: no
 * layout's form offers another.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { layoutEntry } from "@graphty/graphty-element/catalog";
import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { assertNoPills } from "../../../test/pills";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/** K5: five nodes, every pair joined, the smallest graph no layout can draw without crossings. */
const IDS = ["a", "b", "c", "d", "e"];
const K5 = IDS.flatMap((src, i) => IDS.slice(i + 1).map((dst) => ({ src, dst })));

/**
 * The workspace on K5, its element up and the Layout tool enabled.
 * @returns the element's session.
 */
async function openK5(): Promise<GraphSession> {
    render(<Workspace store={createWorkspaceStore({ project: { name: "K5", id: 1 } })} />);
    let session: GraphSession | undefined;
    await waitFor(() => {
        session = document.querySelector("graphty-element")?.session;
        assert.isDefined(session);
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.addNodes(IDS.map((id) => ({ id })));
    await session.data.addEdges(K5);
    const tool = screen.getByRole("button", { name: "Layout" });
    await waitFor(() => {
        assert.isFalse(tool.hasAttribute("aria-disabled"));
    });
    return session;
}

/**
 * The largest |z| over every placed node.
 * @param session - the element's session.
 * @returns the largest |z|.
 */
function deepest(session: GraphSession): number {
    const out = { x: 0, y: 0, z: 0 };
    let most = 0;
    for (let i = 0; i < session.data.statistics().nodeCount; i++) {
        session.positions.read(i, out);
        most = Math.max(most, Math.abs(out.z));
    }
    return most;
}

/**
 * Opens the group behind a layout form's "..." that holds a field, as the reader does: "...", then each
 * group of its menu in turn (or the one group "..." opens directly) until the field shows.
 * @param form - the form pop-over's name.
 * @param role - the field's role.
 * @param name - the field's name.
 * @returns the group's pop-over.
 */
async function openGroupWith(form: string, role: "spinbutton" | "textbox", name: string): Promise<HTMLElement> {
    const panel = screen.getByRole("dialog", { name: form });
    const more = page.elementLocator(panel).getByRole("button", { name: "More settings", exact: true });
    await userEvent.click(more);
    const items = await waitFor(() => {
        const found = screen.queryAllByRole("menuitem").map((item) => item.textContent);
        assert.isTrue(found.length > 0 || screen.queryAllByRole("dialog", { name: /^Advanced/ }).length > 0);
        return found;
    });
    for (const item of items.length === 0 ? ["Advanced"] : items) {
        if (items.length > 0) {
            if (screen.queryByRole("menuitem", { name: item }) === null) {
                await userEvent.click(more);
            }
            await userEvent.click(page.getByRole("menuitem", { name: item, exact: true }));
        }
        const group = await screen.findByRole("dialog", { name: item });
        if (within(group).queryByRole(role, { name }) !== null) {
            return group;
        }
    }
    throw new Error(`no group behind the ${form} form's "..." holds ${name}`);
}

describe("the Layout popover", () => {
    beforeAll(async () => {
        await page.viewport(1024, 768);
    });

    it("offers Rings by group once a community run has finished, grouped by that run", async () => {
        const session = await openK5();
        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        let popover = await screen.findByRole("dialog", { name: "Layout" });
        const before = within(popover).getByRole("option", { name: /^Rings by group/ });
        assert.strictEqual(before.getAttribute("aria-disabled"), "true", "no column groups K5 yet");
        assert.include(before.textContent, "run Louvain in Analyze first", "names what to run, in app words");
        await userEvent.keyboard("{Escape}");

        const run = await session.runs.start("louvain", {}, { style: false });
        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        popover = await screen.findByRole("dialog", { name: "Layout" });
        await waitFor(() => {
            const rings = within(popover).getByRole("option", { name: /^Rings by group/ });
            assert.notStrictEqual(rings.getAttribute("aria-disabled"), "true", rings.textContent);
        });
        // K5 is one group: Two columns names the grouping by the run's name, not its field path.
        const columns = within(popover).getByRole("option", { name: /^Two columns/ });
        assert.include(columns.textContent, "Needs exactly two groups; Louvain has 1");
        assert.notInclude(columns.textContent, "results.");
        await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^Rings by group/ }));
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));
        await waitFor(() => {
            assert.strictEqual(session.layout.id, "shell");
        });
        assert.deepInclude(session.layout.options, { groupBy: `results.${run.runId}.group` });
    });

    it("opens Rings by group grouped by the latest community run, not by a name column", async () => {
        const session = await openK5();
        // A name column with one name repeated can group in principle, so it is offered too.
        await session.data.updateNodes(IDS.map((id) => ({ id, values: { name: id === "b" ? "a" : id } })));
        const groupBy = async (): Promise<HTMLInputElement> => {
            await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
            const popover = await screen.findByRole("dialog", { name: "Layout" });
            await waitFor(() => {
                const rings = within(popover).getByRole("option", { name: /^Rings by group/ });
                assert.notStrictEqual(rings.getAttribute("aria-disabled"), "true", rings.textContent);
            });
            await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^Rings by group/ }));
            return within(popover).getByRole<HTMLInputElement>("combobox", { name: "Group by" });
        };
        assert.strictEqual((await groupBy()).value, "name", "the only column that groups");
        // Escape goes from the form back to the list, then closes the popover.
        await userEvent.keyboard("{Escape}{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Layout" }));
        });

        await session.runs.start("louvain", {}, { style: false });
        assert.strictEqual((await groupBy()).value, "Louvain");
    });

    it("lists every layout, opens a form that runs nothing until Apply, and draws Force flat with Flat", async () => {
        const session = await openK5();
        assert.strictEqual(session.layout.id, "force", "the app starts on the force layout by id");

        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        let popover = await screen.findByRole("dialog", { name: "Layout" });
        const rows = within(popover).getAllByRole("option");
        const engines = session.catalog
            .layouts()
            .map((layout) => layoutEntry(layout.id)?.implementations.length ?? 1)
            .reduce((sum, count) => sum + count, 0);
        assert.strictEqual(rows.length, engines, "every catalog layout and each of its engines is listed");
        // "Recommended" and "Slow" are glyphs named by their tooltips beside the name, not pills.
        assert.isTrue(
            rows.some((row) => row.querySelector('[aria-label="Recommended"]') !== null),
            "the element's recommendation is marked",
        );
        assertNoPills(popover, "the Layout pop-over");
        for (const row of rows) {
            const line = row.querySelector('[data-testid="layout-description"]')?.textContent ?? "";
            assert.isNotEmpty(line.trim(), `${row.textContent} has a description`);
        }
        assert.isFalse(
            rows.some((row) => {
                const description = row.querySelector('[data-testid="layout-description"]')?.textContent ?? "";
                return /flat/i.test(row.textContent.replace(description, ""));
            }),
            "no separate flat force",
        );
        const force = within(popover).getByRole("option", { name: /^Force(?!Atlas)/ });
        assert.strictEqual(force.getAttribute("aria-selected"), "true", "the current layout is checked");
        const rings = within(popover).getByRole("option", { name: /^Rings around a node/ });
        assert.strictEqual(rings.getAttribute("aria-disabled"), "true");
        assert.include(rings.textContent, "Select a node first");
        const planar = within(popover).getByRole("option", { name: /^No crossings/ });
        assert.strictEqual(planar.getAttribute("aria-disabled"), "true", "K5 cannot be drawn without crossings");
        assert.include(planar.textContent, "cannot be drawn without crossings");
        for (const elementWords of ["G is not planar", '"planar"', "results.", "dim:", "`"]) {
            assert.notInclude(planar.textContent, elementWords);
        }

        // Grid: nothing runs until Apply.
        await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^Grid/ }));
        assert.strictEqual(session.layout.id, "force", "picking a layout runs nothing");
        // The list stays open beside the form: the next layout is picked from it, with no Back.
        assert.isNull(within(popover).queryByRole("button", { name: "Back to layouts" }));

        // Force: Flat reads what is drawn, and nothing differs yet.
        await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^Force(?!Atlas)/ }));
        const flat = within(popover).getByRole<HTMLInputElement>("checkbox", { name: "Flat" });
        assert.isFalse(flat.checked);
        const applied = within(popover).getByRole("button", { name: "Applied" });
        assert.isTrue(applied.hasAttribute("disabled"));

        await userEvent.click(page.elementLocator(popover).getByRole("checkbox", { name: "Flat" }));
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));
        await waitFor(() => {
            assert.strictEqual(session.layout.arrangedDimension, "2d");
        });
        await waitFor(() => {
            assert.isBelow(deepest(session), 1e-6, "every node lies flat");
        });
        assert.strictEqual(session.layout.dimension, "3d", "the view stays 3D");

        // Reopened, Flat is ticked.
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Layout" }));
        });
        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        popover = await screen.findByRole("dialog", { name: "Layout" });
        await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^Force(?!Atlas)/ }));
        assert.isTrue(within(popover).getByRole<HTMLInputElement>("checkbox", { name: "Flat" }).checked);

        // Reshuffle applies a new seed at once.
        const before = session.layout.options.seed;
        // Every setting is in the Layout popover: no second dialog to open.
        assert.isNull(within(popover).queryByRole("button", { name: /Advanced/ }));
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Reshuffle", exact: true }));
        await waitFor(() => {
            assert.notStrictEqual(session.layout.options.seed, before);
        });
    });

    it("reads a project saved with the old flat force as Flat", async () => {
        const session = await openK5();
        await session.layout.set("force-2d");
        assert.strictEqual(session.layout.arrangedDimension, "2d");

        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        const popover = await screen.findByRole("dialog", { name: "Layout" });
        // The old flat force is Force drawn by its ARF engine: that engine's own row is checked.
        const arf = within(popover).getByRole("option", { name: /^ARF/ });
        assert.strictEqual(arf.getAttribute("aria-selected"), "true");
        await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^ARF/ }));
        // A layout that only draws flat shows Flat ticked and dimmed, and says so.
        const flat = within(popover).getByRole<HTMLInputElement>("checkbox", { name: "Flat" });
        assert.isTrue(flat.checked);
        assert.isTrue(flat.disabled);
        assert.isNotNull(popover.querySelector('[aria-description="Draws flat"]'));
    });

    it("lists Force's other engines under Force-directed, and choosing ForceAtlas2 runs force with that engine", async () => {
        const session = await openK5();
        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        const popover = await screen.findByRole("dialog", { name: "Layout" });
        const row = within(popover).getByRole("option", { name: /^ForceAtlas2/ });
        assert.strictEqual(row.closest('[role="group"]')?.getAttribute("aria-label"), "Force-directed");
        await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^ForceAtlas2/ }));
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));
        await waitFor(() => {
            assert.strictEqual(session.layout.id, "force");
            assert.strictEqual(session.layout.engine, "forceatlas2");
        });
    });

    it("applies on Enter in a field and keeps the form open, so several values can be tried in turn", async () => {
        const session = await openK5();
        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        const popover = await screen.findByRole("dialog", { name: "Layout" });
        await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^ForceAtlas2/ }));
        const form = within(popover).getByRole("form", { name: /ForceAtlas2/ });

        await userEvent.fill(
            page.elementLocator(form).getByRole("spinbutton", { name: "Cluster strength", exact: true }),
            "3",
        );
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.strictEqual(session.layout.engine, "forceatlas2");
            assert.deepInclude(session.layout.options, { clusterStrength: 3 });
        });
        assert.isTrue(form.isConnected, "the form is still open");

        await userEvent.fill(
            page.elementLocator(form).getByRole("spinbutton", { name: "Scaling factor", exact: true }),
            "5",
        );
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.deepInclude(session.layout.options, { clusterStrength: 3, scalingFactor: 5 });
        });
        assert.isTrue(form.isConnected, "and still open");

        // Max iterations sits behind the form's "...": no cap of the reader's, the element scales one to the graph.
        const group = await openGroupWith("ForceAtlas2", "textbox", "Max iterations");
        const cap = within(group).getByRole<HTMLInputElement>("textbox", { name: "Max iterations" });
        assert.strictEqual(cap.value, "", "no cap of the reader's: the element scales one to the graph");
        assert.strictEqual(cap.placeholder, "Automatic");
    });

    it('runs nothing on Enter in a field behind the "..." of a form the graph is drawn with already', async () => {
        const session = await openK5();
        await session.layout.set("force", { engine: "forceatlas2" });
        const steps = session.history.steps.length;
        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        const popover = await screen.findByRole("dialog", { name: "Layout" });
        await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^ForceAtlas2/ }));
        const form = within(popover).getByRole("form", { name: /ForceAtlas2/ });
        assert.isTrue(within(form).getByRole("button", { name: "Applied" }).hasAttribute("disabled"));

        const group = await openGroupWith("ForceAtlas2", "spinbutton", "Gravity");
        await userEvent.click(page.elementLocator(group).getByRole("spinbutton", { name: "Gravity", exact: true }));
        await userEvent.keyboard("{Enter}");
        assert.isTrue(form.isConnected, "the form stays open");
        assert.isTrue(within(form).getByRole("button", { name: "Applied" }).hasAttribute("disabled"));
        assert.lengthOf(session.history.steps, steps, "nothing was laid out");
    });

    it('applies on Enter in a field behind the form\'s "...", and keeps the form open', async () => {
        const session = await openK5();
        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        const popover = await screen.findByRole("dialog", { name: "Layout" });
        await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^ForceAtlas2/ }));
        const form = within(popover).getByRole("form", { name: /ForceAtlas2/ });

        // The group's pop-over is drawn beside the form, outside its <form>: Enter there applies all the same.
        const group = await openGroupWith("ForceAtlas2", "spinbutton", "Gravity");
        await userEvent.fill(page.elementLocator(group).getByRole("spinbutton", { name: "Gravity", exact: true }), "3");
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.strictEqual(session.layout.engine, "forceatlas2");
            assert.deepInclude(session.layout.options, { gravity: 3 });
        });
        assert.isTrue(form.isConnected, "the form is still open");
        assert.isTrue(group.isConnected, "and the group beside it");
    });

    it("offers 2D and 3D only in the Mode tool: no layout's form and no side panel has its own", async () => {
        await openK5();
        /**
         * Every control in a region named 2D or 3D outside the Mode tool.
         * @param region - where to look.
         * @returns each such control's name.
         */
        const strays = (region: ParentNode): string[] =>
            [...region.querySelectorAll<HTMLElement>("button, input, [role=radio], [role=menuitem], [role=option]")]
                .filter((control) => control.closest('[aria-label="Mode"]') === null)
                .map((control) => {
                    const label = control.id === "" ? null : document.querySelector(`label[for="${control.id}"]`);
                    return (
                        control.getAttribute("aria-label") ??
                        label?.textContent ??
                        control.textContent ??
                        ""
                    ).trim();
                })
                .filter((name) => /^(2D|3D)$/i.test(name));
        // Every place in the left panel, with the inspector beside it.
        for (const place of ["Graph", "Data", "Views", "Notes"]) {
            if (screen.queryByRole("button", { name: place }) === null) {
                continue;
            }
            await userEvent.click(page.getByRole("button", { name: place, exact: true }));
            assert.deepEqual(strays(document.body), [], `${place} place and inspector`);
        }
        // Every layout's form in the Layout popover.
        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        const popover = await screen.findByRole("dialog", { name: "Layout" });
        const rows = within(popover).getAllByRole("option");
        assert.isAbove(rows.length, 5, "the layouts are listed");
        let opened = 0;
        for (const [at, row] of rows.entries()) {
            // A layout this graph cannot use opens no form.
            if (row.getAttribute("aria-disabled") === "true") {
                continue;
            }
            await userEvent.click(page.elementLocator(popover).getByRole("option").nth(at));
            assert.deepEqual(strays(document.body), [], `form of ${row.textContent ?? ""}`);
            opened++;
        }
        assert.isAbove(opened, 5, "the forms were opened");
    });
});

describe("the layout form's Flat, against what is drawn", () => {
    beforeAll(async () => {
        await page.viewport(1024, 768);
    });

    /**
     * Opens the Layout popover on Force's form.
     * @returns the popover.
     */
    async function forceForm(): Promise<HTMLElement> {
        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        const popover = await screen.findByRole("dialog", { name: "Layout" });
        await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^Force(?!Atlas)/ }));
        return popover;
    }

    it("is Applied again when Flat is ticked and unticked, and Enter then applies nothing", async () => {
        const session = await openK5();
        const steps = session.history.steps.length;
        const popover = await forceForm();
        const form = within(popover).getByRole("form", { name: /^Force/ });
        assert.isTrue(within(form).getByRole("button", { name: "Applied" }).hasAttribute("disabled"));

        await userEvent.click(page.elementLocator(form).getByRole("checkbox", { name: "Flat" }));
        assert.isNotNull(within(form).queryByRole("button", { name: "Apply" }));
        await userEvent.click(page.elementLocator(form).getByRole("checkbox", { name: "Flat" }));
        assert.isTrue(within(form).getByRole("button", { name: "Applied" }).hasAttribute("disabled"));

        // Enter in a field of a form drawn so already runs nothing.
        await userEvent.click(page.elementLocator(form).getByRole("spinbutton", { name: "Seed", exact: true }));
        await userEvent.keyboard("{Enter}");
        assert.isTrue(form.isConnected, "the form stays open");
        assert.lengthOf(session.history.steps, steps, "nothing was laid out");
        assert.strictEqual(session.layout.arrangedDimension, "3d");
    });

    it("drawn flat, unticking Flat asks for 3D, and ticking it again is what is drawn", async () => {
        const session = await openK5();
        let popover = await forceForm();
        await userEvent.click(page.elementLocator(popover).getByRole("checkbox", { name: "Flat" }));
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));
        await waitFor(() => {
            assert.strictEqual(session.layout.arrangedDimension, "2d");
        });
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Layout" }));
        });

        popover = await forceForm();
        const flat = within(popover).getByRole<HTMLInputElement>("checkbox", { name: "Flat" });
        assert.isTrue(flat.checked);
        await userEvent.click(page.elementLocator(popover).getByRole("checkbox", { name: "Flat" }));
        assert.isFalse(flat.checked);
        await userEvent.click(page.elementLocator(popover).getByRole("checkbox", { name: "Flat" }));
        assert.isTrue(within(popover).getByRole("button", { name: "Applied" }).hasAttribute("disabled"));

        await userEvent.click(page.elementLocator(popover).getByRole("checkbox", { name: "Flat" }));
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));
        await waitFor(() => {
            assert.strictEqual(session.layout.arrangedDimension, "3d");
        });
        assert.strictEqual(session.layout.options.dim, 3);
    });
});
