/**
 * W31 Producing the Publication Sociogram: a journal figure of the food bank volunteers, with
 * isolates hidden, a seeded force layout, nodes colored by role, sized by hours and labeled by
 * pseudonym, Louvain groups outlined by a hull, one node pinned, a relation filter that leaves every
 * position where it was, a saved camera and the legend. Every runnable step is a shared step, so
 * the prepare builds the figure and the walk shows the legend, then saves the project and reopens
 * it ("Open a file" from the start page), so the checks read the figure as it comes back.
 *
 * The relation filter leaves every position where it was only with the Layout settings' "Shown
 * nodes only" off: on (the app's default) a filter change lays out what is shown again. That is app
 * state a project does not save, so the prepare adds the "Works with" card switched off and saves
 * the figure; the walk switches "Shown nodes only" off as a reader would (before the reopen, since
 * switching it lays the open graph out again), reopens the figure, then switches the card on, and the
 * checks find every node where the saved figure put it.
 *
 * Against the plan: the app's Run paints each Louvain group in a layer of its own, in a folder above
 * the Everything layer, so node color by role written into Everything would not show; the prepare
 * switches those group layers off, as a reader would, and the hull still outlines the groups.
 *
 * Fixture: fixtures/sociogram.graphml, made from design/ui/studio/tool/files/volunteers-shifts.graphml
 * (its 24 people and 63 ties) with a pseudonym per person (P01-P26 in file order), each tie's
 * relation ("works-with" at 2 or more shared shifts: 31 ties, else "knows": 32) and two people with no
 * ties, Iso A and Iso B (volunteer, 0 hours). 26 nodes, 63 edges.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W31.
 */
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { canvasTool, legend, opened, place, useFilter } from "../steps.mjs";

// what the prepare recorded: Maria Lopez's moved place, and the figure before saving
let recorded = null;
// the saved project, written where the walk's file chooser can pick it
let savedProject = null;

/**
 * Runs in the page: what must come back when the saved figure is reopened.
 * @param s the session
 * @returns positions, layer names and node colors
 */
function figure(s) {
    const round = (v) => Math.round(v * 1000) / 1000;
    const positions = {};
    // the whole graph: what a filter hides keeps its place too
    for (const n of s.data.nodes({ scope: "graph" })) {
        const at = s.positions.get(n.id);
        positions[n.id] = at && [round(at.x), round(at.y), round(at.z)];
    }
    const colors = {};
    for (const n of s.data.nodes({ scope: "graph" })) {
        const c = s.styles.explain({ node: n.id }).merged["node.color"];
        colors[n.id] = c && typeof c === "object" && "hex" in c ? c.hex.toUpperCase() : (c ?? null);
    }
    return { positions, layers: s.styles.list().map((l) => l.name), colors };
}

/**
 * A node look's values, each node's value of one channel, none of them missing.
 * @param g the readers
 * @param channel the channel
 * @returns node id to value
 */
async function look(g, channel) {
    const values = await g.nodeLook(channel);
    const unset = Object.keys(values).filter((id) => values[id] === null);
    assert.deepEqual(unset, [], `every node has a ${channel}`);
    return values;
}

/**
 * Main menu, Back to start: the start page, answering Discard when the app asks about unsaved changes.
 * @param u the user's hands
 */
async function backToStart(u) {
    await u.click(u.button("Main menu"));
    await u.page.getByRole("menuitem", { name: "Back to start" }).click();
    const discard = u.page.getByRole("dialog", { name: "Discard unsaved changes?" });
    const start = u.page.getByRole("button", { name: /^Open a file/ });
    await discard.or(start).first().waitFor();
    if (await discard.isVisible()) await discard.getByRole("button", { name: "Discard", exact: true }).click();
}

export default {
    id: "W31",
    name: "Producing the Publication Sociogram",
    data: "fixtures/sociogram.graphml: 26 nodes (name, role: board 3 / staff 5 / volunteer 18, hours, pseudonym), 63 undirected edges (shifts, relation)",

    async prepare(p) {
        await p.openFile("sociogram.graphml");
        recorded = await p.session(async (s) => {
            const everything = () => s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            // add-a-filter-card: the two isolates hidden
            await s.visibility.addCondition({ effect: "exclude", rule: { kind: "isolated" }, name: "No isolates" });
            // apply-a-layout: force, ForceAtlas2, with the app's starting seed
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
            // run-an-algorithm: Louvain, seeded, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
            await s.runs.start(
                "louvain",
                {},
                {
                    seed: 1,
                    style: {
                        name: "Louvain",
                        groups: "layers",
                        groupName: ({ rank, taken }) => {
                            let n = rank;
                            while (taken.includes(`Group ${n}`)) n += 1;
                            return `Group ${n}`;
                        },
                        groupPalettes: s.catalog
                            .palettes()
                            .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                            .map((palette) => palette.id),
                    },
                },
            );
            // the Louvain folder's group layers paint each group's color above the Everything layer, so
            // the reader switches them off for the role colors to show; the hull still groups by the result
            for (const layer of s.styles.list())
                if (layer.selector?.where?.attribute === "results.louvain.group")
                    await s.styles.update(layer.id, { enabled: false });
            // bind-a-node-style-to-a-column, three times, into the Everything node layer as the Style panel does
            for (const [channel, name] of [
                ["node.color", "role"],
                ["node.size", "hours"],
                ["node.label", "pseudonym"],
            ]) {
                const own = everything();
                const proposal = s.styles.proposeEncoding({ column: { kind: "node", name }, channel });
                if (!proposal.ok) throw new Error(`no ${channel} binding for ${name}: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
            }
            // add-a-shader: a hull around each Louvain group on the Everything node layer
            const own = everything();
            await s.styles.update(
                own.id,
                {
                    set: {
                        ...own.set,
                        "node.shaders": [{ shader: "metaball-hull", groupBy: "results.louvain.group" }],
                    },
                },
                { keepEmpty: true },
            );
            // pin-a-node: Maria Lopez moved 40 world units along x, then pinned
            const maria = s.data.nodes().find((n) => n.name === "Maria Lopez").id;
            const at = s.positions.get(maria);
            await s.positions.set([{ id: maria, x: at.x + 40, y: at.y, z: at.z }]);
            await s.positions.pin([maria]);
            // add-a-filter-card: only the works-with ties, added off; the walk switches it on once
            // "Shown nodes only" is off, so the figure is compared before and after it
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "edges", where: "data.relation == 'works-with'" },
                name: "Works with",
                on: false,
            });
            // save-and-open-a-camera-view: the current camera as Figure
            await s.views.save([{ name: "Figure" }]);
            return { maria: { id: maria, x: at.x + 40 } };
        });
        recorded.figure = await p.session(figure);
        // save-and-reopen-a-project: the project's text, for the walk to open again
        const text = await p.session(async (s) => (await s.project.save({ format: 1 })).text);
        savedProject = join(mkdtempSync(join(tmpdir(), "w31-")), "sociogram-figure.graphty.json");
        writeFileSync(savedProject, text);
    },

    async walk(u) {
        // before the reopen: unticking "Shown nodes only" lays the open graph out again over all of it
        // (graphty-element's Graph.ts, followShown on a layout.visibleOnly switch), which would move
        // the reopened figure's nodes; the setting is the reader's and stays through Open a file
        await u.step('Layout settings: "Shown nodes only" off, so a filter moves no node', async () => {
            await u.click(canvasTool(u, "Layout"));
            const popover = u.page.getByRole("dialog", { name: "Layout" });
            await u.click(popover.getByRole("button", { name: "Layout settings", exact: true }));
            const settings = u.page.getByRole("dialog", { name: "Layout settings" });
            const shownOnly = settings.getByRole("checkbox", { name: "Shown nodes only", exact: true });
            if (await shownOnly.isChecked()) await u.click(shownOnly);
            await settings.getByRole("checkbox", { name: "Shown nodes only", exact: true, checked: false }).waitFor();
            await u.key("Escape");
            await settings.waitFor({ state: "hidden" });
            if (await popover.isVisible()) await u.key("Escape");
            await popover.waitFor({ state: "hidden" });
        });
        await u.step("reopen the saved figure: Main menu, the start page, Open a file", async () => {
            await backToStart(u);
            await u.upload(u.page.getByRole("button", { name: /^Open a file/ }), savedProject);
            await opened(u);
        });
        await u.step('switch the "Works with" card on', async () => {
            await place(u, "Data");
            await useFilter(u, "Works with", true);
        });
        await u.step("show the legend (L)", () => legend(u));
    },

    checks: {
        "the reopened figure has the positions, layers and colors it was saved with": async (g) => {
            const now = await g.session(figure);
            assert.deepEqual(now.layers, recorded.figure.layers);
            // the nodes whose position changed, each with its saved and reopened position, so a failure
            // names them (a whole-object diff of 26 positions is cut off in the report)
            const moved = Object.keys(recorded.figure.positions)
                .filter((id) => JSON.stringify(now.positions[id]) !== JSON.stringify(recorded.figure.positions[id]))
                .map(
                    (id) =>
                        `${id} saved ${JSON.stringify(recorded.figure.positions[id])} now ${JSON.stringify(now.positions[id])}`,
                );
            assert.deepEqual(moved, []);
            assert.deepEqual(now.colors, recorded.figure.colors);
        },
        "24 nodes are shown: the two isolates are hidden": async (g) => {
            const shown = await g.session((s) => s.data.nodes({ scope: "visible" }).map((n) => n.name));
            assert.equal(shown.length, 24);
            assert.ok(!shown.includes("Iso A") && !shown.includes("Iso B"), JSON.stringify(shown));
        },
        "nodes are drawn in exactly 3 colors, one per role": async (g) => {
            const [colors, nodes] = [await look(g, "node.color"), await g.nodes()];
            const byRole = {};
            for (const n of nodes) {
                byRole[n.role] ??= new Set();
                byRole[n.role].add(colors[n.id]);
            }
            assert.deepEqual(Object.keys(byRole).sort(), ["board", "staff", "volunteer"]);
            for (const [role, set] of Object.entries(byRole)) assert.equal(set.size, 1, `every ${role} shares a color`);
            assert.equal(new Set(Object.values(byRole).map((set) => [...set][0])).size, 3);
        },
        "node size grows with hours": async (g) => {
            const [sizes, nodes] = [await look(g, "node.size"), await g.nodes()];
            const sorted = [...nodes].sort((a, b) => a.hours - b.hours);
            assert.ok(new Set(sorted.map((n) => sizes[n.id])).size > 1, "sizes vary");
            for (let i = 1; i < sorted.length; i++)
                assert.ok(sizes[sorted[i].id] >= sizes[sorted[i - 1].id], `${sorted[i].name} is not drawn smaller`);
        },
        "each node is labeled with its pseudonym": async (g) => {
            const [labels, nodes] = [await look(g, "node.label"), await g.nodes()];
            for (const n of nodes) assert.equal(String(labels[n.id]), n.pseudonym, n.name);
        },
        "the Everything node layer draws a hull grouped by the Louvain groups": async (g) =>
            assert.deepEqual(
                await g.session(
                    (s) =>
                        s.styles.list().find((l) => l.name === "Everything" && l.target === "node").set["node.shaders"],
                ),
                [{ shader: "metaball-hull", groupBy: "results.louvain.group" }],
            ),
        "Maria Lopez is pinned where she was moved": async (g) => {
            const { pinned, x } = await g.session(
                (s, id) => ({ pinned: s.positions.pinned.has(id), x: s.positions.get(id).x }),
                recorded.maria.id,
            );
            assert.ok(pinned, "Maria Lopez is pinned");
            assert.ok(Math.abs(x - recorded.maria.x) < 1e-3, `x ${x} is ${recorded.maria.x}`);
        },
        "the 'Works with' card is on, and with it on every node is where the saved figure put it": async (g) => {
            const now = await g.session((s) => ({
                on: s.visibility.conditions.find((c) => c.name === "Works with")?.on,
            }));
            assert.equal(now.on, true);
            // the live positions after the walk: a filter that set off a re-layout on later frames moves them
            assert.deepEqual((await g.session(figure)).positions, recorded.figure.positions);
        },
        "only works-with ties are shown": async (g) => {
            const shown = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => e.relation));
            assert.ok(shown.length > 0);
            assert.deepEqual([...new Set(shown)], ["works-with"]);
        },
        "the Figure camera is saved": async (g) => assert.ok(await g.session((s) => s.views.has("Figure"))),
        "the legend lists the three roles": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const text = await region.innerText();
            for (const role of ["board", "staff", "volunteer"]) assert.match(text, new RegExp(role));
        },
    },

    pending: [
        {
            step: 12,
            action: "Check the figure in grayscale before export",
            reason: "missing capability journal-figure-export: no grayscale preview in the app or graphty-element",
        },
        {
            step: 15,
            action: "Export at physical width (90/140/190 mm), dpi, and as SVG/EPS/PDF/TIFF",
            reason: "pending shared step export-a-vector-image (element-only): graphty-element can write SVG and PDF (screenshot/figure.ts); the app's Export offers PNG, JPEG and WebP only and no mm/dpi sizing (graphty/src/workspace/export/choices.ts)",
        },
    ],
    knownBugs: [
        // the reopened project starts its force layout again, which moves the restored positions
        {
            check: "the reopened figure has the positions, layers and colors it was saved with",
            bug: 11605,
        },
        {
            check: "the 'Works with' card is on, and with it on every node is where the saved figure put it",
            bug: 11605,
        },
    ],
};
