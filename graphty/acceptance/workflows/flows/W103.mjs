/**
 * W103 Producing a Court or Briefing Chart by Hand: an analyst turns a small case file into an
 * exhibit, with people and organizations shaped apart, confirmed and suspected links drawn apart,
 * the entities pinned where the exhibit puts them, the office's style preset applied and a version
 * note. The entities and links are a project fixture with two sources
 * (fixtures/build-table-projects.mjs); every step is a shared step, prepared through graphty-element.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W103.
 * The preset fixtures/exhibit.style.json is written by hand in graphty-element's style file format
 * (a "graphty-style" document: people as spheres, organizations as boxes), standing in for the file
 * the export-and-reuse-styles shared step exports.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const PINNED = ["k1", "k2", "k3", "o1", "o2"];

export default {
    id: "W103",
    name: "Producing a Court or Briefing Chart by Hand",
    data: "fixtures/w103-court-chart.graphty.json (w103-entities.csv, then w103-links.csv as a second source) and fixtures/exhibit.style.json",

    async prepare(p) {
        await p.openProject("w103-court-chart.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [6, 6],
            "the fixture is 6 entities and 6 links",
        );
        // the style file's document, without the file's own "kind" marker
        const preset = JSON.parse(readFileSync(p.u.file("exhibit.style.json"), "utf8"));
        delete preset.kind;
        await p.session(
            async (s, { preset, pinned }) => {
                await s.visibility.addCondition({
                    effect: "exclude",
                    rule: { kind: "categories", attribute: "data.type", values: ["vehicle"] },
                    name: "People and organizations",
                });
                const bind = async (target, entries) => {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const encode = { ...own.encode };
                    for (const [channel, column] of entries) {
                        const proposal = s.styles.proposeEncoding({ column: { kind: target, name: column }, channel });
                        if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                        encode[channel] = proposal.binding;
                    }
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => !(c in encode)));
                    await s.styles.update(own.id, { set, encode });
                };
                await bind("node", [["node.shape", "type"]]);
                await bind("edge", [
                    ["edge.style", "grade"],
                    ["edge.color", "activity"],
                ]);
                await s.positions.pin(pinned);
                await s.styles.applyTemplate(preset);
                s.notes.add({ text: "Exhibit 4, version 2026-11-30, sequence 3", targets: [{ graph: true }] });
                const links = s.data.sources().find((x) => x.name === "w103-links.csv");
                await s.selection.apply(
                    {
                        scope: {
                            define: {
                                kind: "rule",
                                where: { kind: "source", sources: [links.key], side: "nodes" },
                                reading: "clipped",
                            },
                        },
                    },
                    "replace",
                    { cause: "user" },
                );
            },
            { preset, pinned: PINNED },
        );
    },

    // every step of this workflow is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "the vehicle x1 is hidden and the five people and organizations are shown": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .map((n) => String(n.id))
                        .sort(),
                ),
                ["k1", "k2", "k3", "o1", "o2"],
            ),
        "people share one shape and organizations another": async (g) => {
            const shapes = await g.session((s) =>
                Object.fromEntries(
                    ["k1", "k2", "k3", "o1", "o2"].map((id) => [
                        id,
                        s.styles.explain({ node: id }).merged["node.shape"],
                    ]),
                ),
            );
            assert.ok(shapes.k1 === shapes.k2 && shapes.k2 === shapes.k3, JSON.stringify(shapes));
            assert.equal(shapes.o1, shapes.o2);
            assert.notEqual(shapes.k1, shapes.o1);
        },
        "the suspected k2-o1 link is drawn in another style than the confirmed k1-o1": async (g) => {
            const look = await g.session((s) => {
                const of = (a, b) => {
                    const e = s.data.edges().find((x) => String(x.source) === a && String(x.target) === b);
                    return s.styles.explain({ edge: e.id }).merged;
                };
                return { suspected: of("k2", "o1"), confirmed: of("k1", "o1"), phone: of("k1", "k2") };
            });
            assert.notDeepEqual(look.suspected["edge.style"], look.confirmed["edge.style"]);
            assert.notDeepEqual(look.confirmed["edge.color"], look.phone["edge.color"], "finance and phone colors");
        },
        "the five entities are pinned": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.positions.pinned].map(String).sort()), [
                "k1",
                "k2",
                "k3",
                "o1",
                "o2",
            ]),
        "the style tree holds the preset's layers": async (g) => {
            const names = await g.session((s) => s.styles.list().map((l) => l.name));
            assert.ok(
                names.includes("People as circles") && names.includes("Organizations as boxes"),
                JSON.stringify(names),
            );
        },
        "the version note is on the graph": async (g) => {
            const note = await g.session((s) =>
                s.notes.list().find((n) => n.text === "Exhibit 4, version 2026-11-30, sequence 3"),
            );
            assert.deepEqual(note?.targets, [{ graph: true }]);
        },
    },

    pending: [],
    knownBugs: [],
};
