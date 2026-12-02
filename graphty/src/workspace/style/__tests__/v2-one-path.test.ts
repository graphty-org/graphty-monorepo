/**
 * One path to any control (design/ui/style-panel-v2/design.md, "Input rules"): within one thing's row and pop-overs,
 * no two lines write the same channel, and within a label's no two lines write the same label style field (the label
 * Letters group's Weight line duplicated the Style line's Bold, issue #10380). That no channel is a line of two things
 * is v2-homes.test.ts's check. A Unit line only moves the value its number line edits to another unit's field, so it
 * is not a second path to that value.
 *
 * Across panels: no Style line writes what a Graph settings line sets ("make sure we aren't duplicating settings
 * across multiple panels", owner, 2026-11-27, #10950). A graph setting `labels.<x>` is a label's field `<x>`, and
 * `node.<x>` or `<x>` is the channel `node.<x>` or `edge.<x>`, the way graphty-element names a graph-wide default
 * and its per-layer twin (`labels.declutter`, `LabelStyle.declutter`).
 */

import { assert, describe, it } from "vitest";

import graphSettingsSource from "../../inspector/GraphSettingsV2.tsx?raw";
import { LABEL_RUBRIC, type LabelLineSpec } from "../v2/labelRubric";
import { EDGE_RUBRIC, type LineSpec, NODE_RUBRIC, type ThingRubric } from "../v2/rubric";

/**
 * What a line writes, its Unit lines left out.
 * @param line - the line.
 * @returns the channels or fields.
 */
function writes(line: LineSpec | LabelLineSpec): readonly string[] {
    if (line.unit !== undefined) {
        return [];
    }
    const own = "channel" in line ? line.channel : line.field;
    const choices = "choices" in line ? (line.choices ?? []).flatMap((choice) => Object.keys(choice.writes)) : [];
    const more = "field" in line ? [...(line.toggles ?? []), ...(line.sides ?? [])] : [];
    return [...new Set([own, ...(line.pair === undefined ? [] : [line.pair]), ...choices, ...more])];
}

/**
 * The names written by more than one line.
 * @param lines - each line's name and what it writes.
 * @returns "channel: line, line" for each one written twice.
 */
function twice(lines: readonly (readonly [string, readonly string[]])[]): readonly string[] {
    const by = new Map<string, string[]>();
    for (const [name, written] of lines) {
        for (const each of written) {
            by.set(each, [...(by.get(each) ?? []), name]);
        }
    }
    return [...by].filter(([, names]) => names.length > 1).map(([each, names]) => `${each}: ${names.join(", ")}`);
}

/**
 * Every line of a thing's rubric, named by where it sits.
 * @param rubric - the rubric.
 * @returns each line's place and what it writes.
 */
function thingLines(rubric: ThingRubric): readonly (readonly [string, readonly string[]])[] {
    return [
        ...(rubric.rowOwns ?? []).map((channel) => ["row", [channel]] as const),
        ...(rubric.row === undefined ? [] : [["row", writes(rubric.row)] as const]),
        ...(rubric.strip === undefined ? [] : [["strip", writes(rubric.strip)] as const]),
        ...(rubric.common ?? []).map((line) => [`common ${line.name ?? line.channel}`, writes(line)] as const),
        ...rubric.main.map((line) => [`main ${line.name ?? line.channel}`, writes(line)] as const),
        ...(rubric.groups ?? []).flatMap((group) =>
            group.lines.map((line) => [`${group.name} ${line.name ?? line.channel}`, writes(line)] as const),
        ),
    ];
}

describe("one path to any control", () => {
    for (const [side, rubrics] of [
        ["node", NODE_RUBRIC],
        ["edge", EDGE_RUBRIC],
    ] as const) {
        it(`${side}: no two lines of one thing write the same channel`, () => {
            const found = Object.entries(rubrics).flatMap(([key, rubric]) =>
                twice(thingLines(rubric)).map((each) => `${key} ${each}`),
            );
            assert.deepEqual(found, []);
        });
    }

    it("a label: no two lines write the same field", () => {
        const lines = [
            ...LABEL_RUBRIC.common.map((line) => [`common ${line.name ?? line.field}`, writes(line)] as const),
            ...LABEL_RUBRIC.main.map((line) => [`main ${line.name ?? line.field}`, writes(line)] as const),
            ...LABEL_RUBRIC.groups.flatMap((group) =>
                group.lines.map((line) => [`${group.name} ${line.name ?? line.field}`, writes(line)] as const),
            ),
        ];
        assert.deepEqual(twice(lines), []);
    });
});

/**
 * Graph settings whose per-layer twin is a Style line on purpose, with why it is not a second path. Empty is the aim.
 */
const LAYER_TWINS: Readonly<Record<string, string>> = {
    // Graph settings' "Same size at any depth" switches every node to Focus; the Size row's Unit is one layer's own
    // unit, Graph, Focus or Screen, so Screen has no other home.
    "node.sizeSpace": "the Size row's Unit offers Screen, which Graph settings does not",
};

describe("one path to any setting across panels", () => {
    it("no Style line writes what a Graph settings line sets", () => {
        const keys = [
            ...new Set([
                ...[...graphSettingsSource.matchAll(/line\(\s*"([\w.]+)"/g)].map(([, key]) => key),
                ...[...graphSettingsSource.matchAll(/line="([\w.]+)"/g)].map(([, key]) => key),
            ]),
        ];
        assert.include(keys, "labels.declutter", "the sweep reads Graph settings' lines");
        const styleWrites = new Map<string, string>();
        for (const [side, rubrics] of [
            ["node", NODE_RUBRIC],
            ["edge", EDGE_RUBRIC],
        ] as const) {
            for (const [key, rubric] of Object.entries(rubrics)) {
                for (const [name, written] of thingLines(rubric)) {
                    written.forEach((channel) => styleWrites.set(channel, `${side} ${key} ${name}`));
                }
            }
        }
        for (const line of [
            ...LABEL_RUBRIC.common,
            ...LABEL_RUBRIC.main,
            ...LABEL_RUBRIC.groups.flatMap((group) => group.lines),
        ]) {
            writes(line).forEach((field) => styleWrites.set(`label:${field}`, `label ${line.name ?? line.field}`));
        }
        const twins = (key: string): readonly string[] => {
            const [scope, ...rest] = key.split(".");
            const own = rest.join(".");
            if (scope === "labels") {
                return [`label:${own}`];
            }
            const bare = scope === "node" || scope === "edge" ? own : key;
            return [`node.${bare}`, `edge.${bare}`];
        };
        const found = keys.flatMap((key) =>
            twins(key)
                .filter((twin) => styleWrites.has(twin) && LAYER_TWINS[key] === undefined)
                .map((twin) => `${key}: ${styleWrites.get(twin) ?? twin}`),
        );
        assert.deepEqual(found, []);
        for (const key of Object.keys(LAYER_TWINS)) {
            assert.isTrue(
                twins(key).some((twin) => styleWrites.has(twin)),
                `${key} is still a Style line, or leaves LAYER_TWINS`,
            );
        }
    });
});
