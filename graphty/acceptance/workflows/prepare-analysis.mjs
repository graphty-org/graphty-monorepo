/**
 * Prepared-state and reading helpers for the workflow tests that analyze a loaded table: runs
 * whose id a later step needs, relative-to style layers (downstream, upstream, within hops),
 * filter cards over a result, combined scores, notes, groups renamed by who is in them, and the
 * walk's "read the legend" step. Each prepared helper is the element-api equivalent of a shared
 * step in design/user-research/app-coverage/acceptance/common.json, made through `p.session`;
 * prepare-data.mjs beside this file holds the loading, joining and binding helpers these build on.
 */
import { canvasTool, legendLists } from "./steps.mjs";

/**
 * run-an-algorithm: a run started with the style the app's Run passes
 * (graphty/src/workspace/analyze/run.ts), waited for.
 * @param p the prepared state's helpers
 * @param key the algorithm ("louvain", "degree", ...)
 * @param name the app's name for it, which names its layers ("Louvain")
 * @param [params] its settings
 * @param [options] the run's own options besides its style, such as `{ seed: 1 }` (a seed is a
 *   run option, never one of the algorithm's settings)
 * @returns the run's id, for the runs, bindings and filters that read it
 */
export function runFor(p, key, name, params = {}, options = {}) {
    return p.session(
        async (s, o) => {
            const run = s.runs.start(o.key, o.params, {
                ...o.options,
                style: {
                    name: o.name,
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
            });
            await run;
            if (run.status !== "succeeded") throw new Error(`${o.key} ended ${run.status}: ${run.error?.message}`);
            return run.id;
        },
        { key, name, params, options },
    );
}

/**
 * A run's result field as a path a filter, a binding or a score reads (s.results.path).
 * @param p the prepared state's helpers
 * @param run the run's id
 * @param [field] the field (the run's main one when absent)
 * @returns the path
 */
export function resultPath(p, run, field) {
    return p.session((s, o) => s.results.path(o.run, o.field), { run, field });
}

/**
 * add-a-style-layer-with-a-condition, a relative-to set: a layer painting the nodes a chain of
 * steps holds, as the Style tree's "Downstream of", "Upstream of" and "Within hops of" items write
 * them (graphty/src/workspace/selection/values.ts): one branch that starts with nothing, adds what
 * the first step holds and keeps what each later one holds.
 * @param p the prepared state's helpers
 * @param name the layer's name
 * @param steps the rules, in order ({ kind: "hops", of: { nodes: [id] }, direction: "out" }, ...)
 * @param [color] the color it paints
 * @returns the layer's id
 */
export function relativeLayer(p, name, steps, color = "#FFA500") {
    return p.session(
        async (s, o) => {
            const layer = await s.styles.add({
                name: o.name,
                target: "node",
                selector: {
                    match: "rule",
                    where: {
                        kind: "union",
                        side: "nodes",
                        within: "graph",
                        branches: [
                            {
                                start: "none",
                                steps: o.steps.map((rule, i) => ({ op: i === 0 ? "add" : "keep", rule })),
                            },
                        ],
                    },
                },
                set: { "node.color": o.color },
            });
            return layer.id;
        },
        { name, steps, color },
    );
}

/**
 * combine-results-into-a-score: a node column that adds results with weights.
 * @param p the prepared state's helpers
 * @param name the column's name
 * @param runs the runs' ids, each weighted 1
 * @returns once it is done
 */
export function score(p, name, runs) {
    return p.session(
        async (s, o) => {
            await s.data.deriveScore(
                o.name,
                o.runs.map((run) => ({ path: s.results.path(run), weight: 1 })),
                { kind: "node" },
            );
        },
        { name, runs },
    );
}

/**
 * add-a-note: a note on one node.
 * @param p the prepared state's helpers
 * @param text the note
 * @param node the node's id
 * @returns once it is done
 */
export function noteOn(p, text, node) {
    return p.session(
        async (s, o) => {
            await s.notes.add({ text: o.text, targets: [{ node: o.node }] });
        },
        { text, node },
    );
}

/**
 * select-nodes-on-the-canvas: the nodes selected as a click and shift-clicks select them.
 * @param p the prepared state's helpers
 * @param nodes the nodes' ids
 * @returns once it is done
 */
export function selectNodes(p, nodes) {
    return p.session(async (s, ids) => {
        await s.selection.apply({ nodes: ids }, "replace", { cause: "user" });
    }, nodes);
}

/**
 * rename-a-style-layer, by content: a grouping run's "Group N" layers renamed for the planted
 * group most of their nodes belong to. "Group N" is numbered by group size, so groups of equal
 * size are named by who is in them, never by their number.
 * @param p the prepared state's helpers
 * @param run the grouping run's id
 * @param by what names a node's planted group: { column } (a node column) or { idPattern } (a
 *   regular expression whose first group, matched on the node's id, is the planted group)
 * @param names planted group value to the layer's new name
 * @returns layer name to its new name
 */
export function renameGroupsByMembers(p, run, by, names) {
    return p.session(
        async (s, o) => {
            const layers = s.styles.list().filter((l) => l.source?.by === "run" && l.source.runId === o.run);
            const groups = layers.filter((l) => /^Group \d+$/.test(l.name));
            const members = new Map(groups.map((l) => [l.id, []]));
            for (const n of s.data.nodes())
                for (const c of s.styles.explain({ node: n.id }).contributions)
                    members
                        .get(c.layerId)
                        ?.push(o.by.column ? n[o.by.column] : new RegExp(o.by.idPattern).exec(String(n.id))?.[1]);
            const renamed = {};
            for (const l of groups) {
                const tally = {};
                for (const value of members.get(l.id)) tally[value] = (tally[value] ?? 0) + 1;
                const [top] = Object.entries(tally).sort((a, b) => b[1] - a[1]);
                const name = top && o.names[top[0]];
                if (name && !Object.values(renamed).includes(name)) {
                    await s.styles.renameRow(l.row ?? l.id, name);
                    renamed[l.name] = name;
                }
            }
            return renamed;
        },
        { run, by, names },
    );
}

/**
 * Read the legend card the styling drew: it shows by default once a binding or a grouping draws a
 * key; L (the Legend button) toggles it, so it is pressed only when the card is not shown. With
 * `entries`, the reader also waits until the card lists each of them (the card redraws after the
 * styles settle, so a check that reads its text once must wait for it here).
 * @param u the user's hands
 * @param [entries] what the reader looks for in the card ("Color: group")
 */
export async function showLegend(u, entries = []) {
    const legend = canvasTool(u, "Legend");
    if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
    await u.page.getByRole("region", { name: "Legend" }).waitFor();
    await legendLists(u, entries);
}

/**
 * The reader switches off the layers runs added (the app's Run adds a color layer above the
 * Everything layer), so a column binding on the Everything layer shows instead of being painted
 * over, as the Style tree's switch does.
 * @param p the prepared state's helpers
 * @param runs the runs' ids
 * @returns when the layers are off
 */
export function hideRunLayers(p, runs) {
    return p.session(async (s, ids) => {
        for (const layer of s.styles.list())
            if (layer.source?.by === "run" && ids.includes(layer.source.runId) && layer.enabled !== false)
                await s.styles.update(layer.id, { enabled: false });
    }, runs);
}

/**
 * For checks: the Legend region is visible and its text names each of these words.
 * @param g the readers
 * @param words the words a reader looks for
 */
export async function legendNames(g, words) {
    const region = g.page.getByRole("region", { name: "Legend" });
    if (!(await region.isVisible())) throw new Error("the Legend region is hidden");
    const text = await region.innerText();
    for (const word of words) if (!text.includes(word)) throw new Error(`the legend does not name ${word}: ${text}`);
}

/**
 * For checks: the nodes a layer paints, by the element's own explanation of each node.
 * @param g the readers
 * @param name the layer's name
 * @param [scope] the nodes to read ("graph" for the hidden ones too); what is shown when absent
 * @returns the node ids, sorted
 */
export function layerMembers(g, name, scope) {
    return g.session(
        (s, o) => {
            const layer = s.styles.list().find((l) => l.name === o.name && l.target === "node");
            if (!layer) throw new Error(`no layer ${o.name}`);
            return s.data
                .nodes(o.scope === undefined ? undefined : { scope: o.scope })
                .filter((n) => s.styles.explain({ node: n.id }).contributions.some((c) => c.layerId === layer.id))
                .map((n) => String(n.id))
                .sort();
        },
        { name, scope },
    );
}

/**
 * For checks: every node's value of one run's main field (or a named field), by id.
 * @param g the readers
 * @param algorithm the run's algorithm key (the last run of it) or its id
 * @param [field] the field
 * @returns id to value
 */
export function resultValues(g, algorithm, field) {
    return g.session(
        (s, o) => {
            const run =
                s.runs.get(o.algorithm) ?? [...s.runs.list()].reverse().find((r) => r.algorithm === o.algorithm);
            if (!run) throw new Error(`no ${o.algorithm} run`);
            const path = s.results.path(run.id, o.field);
            return Object.fromEntries(s.data.nodes().map((n) => [n.id, s.styles.valueAt({ node: n.id }, path)]));
        },
        { algorithm, field },
    );
}

/**
 * The start page's guided chips, before any project opens (graphty/src/workspace/start/HeroGraph.tsx).
 * Communities starts on, already pressed and captioned (clicking it would turn it off), so the
 * reader reads it; Key players and Shortest path are each clicked once on the demo graph and must
 * read pressed and add their line to the caption under the chips.
 * @param u the user's hands
 * @returns what the reader saw: the chips pressed, the caption's lines and how many workspace
 *   graphs were open
 */
export async function guidedChips(u) {
    const bar = u.page.getByRole("toolbar", { name: "Analyze the graph" });
    // the caption is a live region with no role of its own (start.css draws it under the chips)
    const caption = u.page.locator(".ws-land-said");
    await bar.getByRole("button", { name: "Communities", exact: true, pressed: true }).waitFor();
    await caption.getByText(/^Colored by community: \d+ groups/).waitFor();
    const pressed = ["Communities"];
    for (const [chip, line] of [
        ["Key players", /^Sized by how often a node links the others/],
        ["Shortest path", /^The shortest route from /],
    ]) {
        await bar.getByRole("button", { name: chip, exact: true, disabled: false }).click();
        await bar.getByRole("button", { name: chip, exact: true, pressed: true }).waitFor();
        await caption.getByText(line).waitFor();
        pressed.push(chip);
    }
    return {
        pressed,
        lines: await caption.locator("p").allInnerTexts(),
        workspaces: await u.page.locator('graphty-element[aria-label="Graph drawing"]').count(),
    };
}

/**
 * Read what a measure means without running it: Analyze, the measure typed into its filter, its
 * row's description (also its hover tooltip), then Escape twice. The step fails when the row says
 * something else.
 * @param u the user's hands
 * @param measure the measure, as its row names it ("Betweenness")
 * @param means what the row must say
 */
export async function readMeaning(u, measure, means) {
    await u.click("Analyze");
    await u.type(measure);
    const list = u.page.getByRole("listbox", { name: "Analyses" });
    const description = await list.getByRole("option", { name: measure, exact: true }).getAttribute("aria-description");
    if (description !== means) throw new Error(`${measure} reads "${description}", not "${means}"`);
    // the first Escape closes the filter box's own open list (graphty/src/workspace/keys/keys.ts
    // isPanelEscape leaves an expanded combobox's Escape to it); the second closes Analyze
    await u.key("Escape");
    await u.key("Escape");
    await list.waitFor({ state: "hidden" });
}

/**
 * join-an-edge-table or join-columns-onto-nodes: a table read onto the open graph with the join
 * graphty-element suggests for it (draft.suggestJoin: values on the graph's edges or nodes, or new
 * edges between nodes it holds), as the join screen proposes it, then loaded.
 * @param p the prepared state's helpers
 * @param name the file, as prepare-data.mjs's fixturePath finds it
 * @param text the file's text
 * @param [choices] JoinChoices written over the suggestion (columns, unknownEnds, ...)
 * @returns the suggested shape and what the join report counted (matched, notInGraph)
 */
export function joinSuggested(p, name, text, choices = {}) {
    return p.session(
        async (s, o) => {
            const draft = await s.data.prepare(
                { config: { file: new File([o.text], o.name) }, name: o.name },
                { onto: "graph" },
            );
            const { keys, shape } = draft.suggestJoin();
            const join = { keys, shape, ...o.choices };
            const report = draft.joinReport(join);
            await draft.load({ join });
            return { shape, matched: report.matched, notInGraph: report.notInGraph };
        },
        { name, text, choices },
    );
}

/**
 * fix-a-data-issue: every open data issue fixed with the first fix it offers (the code the issue
 * offers, as the issues list's first button applies it).
 * @param p the prepared state's helpers
 * @returns each issue's code and the fix applied, in order
 */
export function fixEveryIssue(p) {
    return p.session(async (s) => {
        const done = [];
        for (const issue of s.data.issues()) {
            if (!issue.fixes.length) continue;
            await s.data.fix(issue, issue.fixes[0]);
            done.push(`${issue.code}: ${issue.fixes[0]}`);
        }
        return done;
    });
}

/**
 * For checks: the node with the highest value of a run's main field.
 * @param g the readers
 * @param algorithm the run's algorithm key (its last run)
 * @returns the node's id
 */
export async function topBy(g, algorithm) {
    const values = await resultValues(g, algorithm);
    return Object.entries(values).sort((a, b) => b[1] - a[1])[0][0];
}

/**
 * declare-a-field-role, location: two node columns declared as latitude and longitude, as the
 * Fields roles declare them, so the map layout reads them.
 * @param p the prepared state's helpers
 * @param [lat] the latitude column
 * @param [lon] the longitude column
 * @returns once it is done
 */
export function declareLocation(p, lat = "lat", lon = "lon") {
    return p.session(
        async (s, o) => {
            await s.data.setRole({ kind: "node", name: o.lat }, "latitude");
            await s.data.setRole({ kind: "node", name: o.lon }, "longitude");
        },
        { lat, lon },
    );
}

/**
 * apply-a-layout, the map: the app's starting values for Map (graphty/src/workspace/layout/methods.ts),
 * in 2D, settled.
 * @param p the prepared state's helpers
 * @returns once it is done
 */
export function mapLayout(p) {
    return p.session(async (s) => {
        await s.layout.setDimension("2d");
        await s.layout.set("location-map", { options: { seed: 1, mapScale: 6, flatNodeScale: 2 } });
        await s.layout.settle();
    });
}

/**
 * simulate-removing-nodes: the nodes (or edges) selected, then removal impact run on them.
 * @param p the prepared state's helpers
 * @param what { nodes } or { edges }
 * @returns the run's id
 */
export function removalImpact(p, what) {
    return p.session(async (s, w) => {
        await s.selection.apply(w, "replace", { cause: "user" });
        const run = s.runs.start("removal-impact", { nodes: w.nodes ?? [], edges: w.edges ?? [] });
        await run;
        return run.id;
    }, what);
}

/**
 * For checks: the nodes a removal-impact run says are cut off.
 * @param g the readers
 * @returns their ids, sorted
 */
export function cutOff(g) {
    return g.session((s) => {
        const run = [...s.runs.list()].reverse().find((r) => r.algorithm === "removal-impact");
        const result = s.results.get(run.id);
        // the whole graph: a filter added after the run may hide the nodes it cut off
        return s.data
            .nodes({ scope: "graph" })
            .filter((n) => result.node(n.id)?.in === true)
            .map((n) => String(n.id))
            .sort();
    });
}

/**
 * For checks: a node of a grouping run's largest group and a node of its second largest are drawn
 * in different colors (the run's "Group 1" and "Group 2" layers, as the Style tree shows them).
 * @param g the readers
 * @param algorithm the grouping run's algorithm key (its last run)
 * @returns the two nodes and their colors
 */
export async function firstTwoGroupColors(g, algorithm) {
    return g.session((s, key) => {
        const run = [...s.runs.list()].reverse().find((r) => r.algorithm === key);
        const layers = s.styles.list().filter((l) => l.source?.by === "run" && l.source.runId === run.id);
        const memberOf = (name) => {
            const layer = layers.find((l) => l.name === name);
            if (!layer) throw new Error(`no ${name} layer for ${key}: ${layers.map((l) => l.name).join(", ")}`);
            for (const n of s.data.nodes())
                for (const c of s.styles.explain({ node: n.id }).contributions) if (c.layerId === layer.id) return n.id;
            throw new Error(`${name} paints no node`);
        };
        return ["Group 1", "Group 2"].map((name) => {
            const id = memberOf(name);
            return { id, color: JSON.stringify(s.styles.explain({ node: id }).merged["node.color"]) };
        });
    }, algorithm);
}

/**
 * compare-before-and-after, prepared up to the switch (the source-steps experiment): a source draft
 * left open, as the Join workspace leaves one before Done. Its Before / After switch exists only
 * while the draft is open, so the walk opens the workspace on it and flips it.
 * @param p the prepared state's helpers
 * @param o the change: `file` and `text` (the second version), and `replace` true to swap it for
 *   the open graph's first source (a replace), else staged and joined by graphty-element's first
 *   suggested match; `import` the replace's import choices (its edge ends, `edges: { from, to }`,
 *   for a table whose headers graphty-element does not read as ends)
 * @returns the draft preview's node and edge totals, before and after
 */
export function openCompareDraft(p, o) {
    return p.session(async (s, a) => {
        const draft = s.data.draft();
        const source = { config: { file: new File([a.text], a.file) }, name: a.file };
        if (a.replace) {
            const old = s.data.sources()[0].key;
            await draft.import(source, a.import);
            draft.removeSource(old, { adds: "remove" });
        } else {
            const key = await draft.stage(source, { guess: "values" });
            const [first] = draft.suggestMatches(key);
            if (!first) throw new Error(`no suggested match for ${a.file}`);
            for (const match of first.matches) draft.connect(match);
        }
        const preview = draft.preview();
        return {
            before: { nodes: preview.before.nodes, edges: preview.before.edges },
            after: { nodes: preview.after.nodes, edges: preview.after.edges },
        };
    }, o);
}

/**
 * Compare before and after: the Join workspace opened on the open draft (Join +, Shift+J), then B
 * flips the preview to Before and back to After; each press must move the Before / After switch.
 * @param u the user's hands
 */
export async function flipBeforeAfter(u) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Data", exact: true }).click();
    await u.click(
        u.page.getByRole("region", { name: "Data place" }).getByRole("button", { name: "Join", exact: true }),
    );
    const side = u.page.getByRole("dialog", { name: "Join" }).getByRole("radiogroup", { name: "Before / After" });
    // a segmented control's radio inputs are drawn hidden (its labels are what shows), so wait for
    // the checked input to exist rather than to be visible
    const checked = (name) => side.getByRole("radio", { name, checked: true }).waitFor({ state: "attached" });
    await checked("After");
    await u.key("b");
    await checked("Before");
    await u.key("b");
    await checked("After");
}

/**
 * For checks: the join workspace's key ("3 merged nodes, 1 new node, 2 removed edges") counts what
 * graphty-element's preview of the open draft marks (draft.preview().marks) on the side drawn now:
 * nodes and edges merged, new, removed and changed, each named only when it is not 0.
 * @param g the readers
 * @returns the marks
 */
export async function joinKeyMatches(g) {
    // the key's items are named by their count ("3 merged nodes"), as a screen reader reads them
    const items = await g.page
        .getByRole("dialog", { name: "Join" })
        .getByLabel(/^[\d,]+ (merged|new|removed|changed) (node|edge)s?$/)
        .all();
    const shown = {};
    for (const item of items) {
        const [, count, effect, kind] = /^([\d,]+) (\w+) (node|edge)/.exec(await item.getAttribute("aria-label"));
        shown[`${kind}s.${effect}`] = Number(count.replaceAll(",", ""));
    }
    const marks = await g.session((s) => s.data.currentDraft()?.preview().marks ?? null);
    if (!marks) throw new Error("no draft is open");
    const want = {};
    for (const kind of ["nodes", "edges"])
        for (const effect of ["merged", "new", "removed", "changed"])
            if ((marks[kind][effect] ?? 0) > 0) want[`${kind}.${effect}`] = marks[kind][effect];
    if (JSON.stringify(shown, Object.keys(shown).sort()) !== JSON.stringify(want, Object.keys(want).sort()))
        throw new Error(`the key says ${JSON.stringify(shown)}, the draft marks ${JSON.stringify(want)}`);
    return marks;
}
