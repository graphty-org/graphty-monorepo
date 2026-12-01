/**
 * @file Version 1 project files opened both ways: through the version 1 reader, and through the
 * version 1 to 2 migration (`migrate: true`). Each file's session state is compared slice by slice
 * with the state digest (`src/session/project/digest.ts`), so a slice the migration opens
 * differently shows up by name.
 *
 * Issue #10876 routes every version 1 open through the migration once the two agree. Until then
 * `STILL_DIFFERENT` lists, per file, the slices that still differ: the test fails when a slice
 * starts differing (a regression) and when one stops (shrink the list). Filter steps, filter
 * conditions and fixed data issues already open alike, and are compared on their own.
 */

import { readFileSync } from "node:fs";

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../../session";
import { dispatcherOf } from "../../../src/session/GraphSession";
import { ISSUES_VALUE, type IssueState } from "../../../src/session/issues";
import { stateDigest } from "../../../src/session/project/digest";
import type { ProjectState } from "../../../src/session/project/state";
import { FIXTURE_EDGES, FIXTURE_NODES, SELF_CONTAINED_KINDS } from "../../saved-format/kinds";

/** A filter step list: one keep step, one hide step and one switched off. */
const STEPS = [
    { id: "big", on: true, rule: { kind: "range", attribute: "data.weight", min: 2 } },
    {
        id: "not-g2",
        on: true,
        rule: { kind: "not", of: { kind: "categories", attribute: "data.grp", values: ["g2"] } },
    },
    { id: "off", on: false, rule: { kind: "degree", min: 5 } },
] as const;

/**
 * A session holding the saved-format fixture graph.
 * @returns The session.
 */
async function fixtureSession(): Promise<GraphSession> {
    const session = createGraphSession();
    await session.data.addNodes(FIXTURE_NODES);
    await session.data.addEdges(FIXTURE_EDGES);
    return session;
}

/**
 * Read a visibility fixture.
 * @param name - The file name.
 * @returns Its text.
 */
function fixture(name: string): string {
    return readFileSync(new URL(`../visibility/fixtures/${name}`, import.meta.url), "utf8");
}

/**
 * The version 1 files: what the saved-format tests save, files with filter steps (written by
 * this release, with conditions beside them, and by an older one, steps only, well formed and
 * not), and a file with a fixed data issue.
 * @returns Each file by name.
 */
async function corpus(): Promise<[string, string][]> {
    const files: [string, string][] = [];
    for (const row of SELF_CONTAINED_KINDS) {
        const source = await fixtureSession();
        const { saves } = await row.useEvery(source);
        files.push([`${row.kind} 0`, (await source.project.save()).text]);
        saves.forEach((text, at) => files.push([`${row.kind} ${String(at + 1)}`, text]));
        source.dispose();
    }

    const stepped = await fixtureSession();
    await stepped.visibility.setSteps(STEPS);
    files.push(["steps", (await stepped.project.save()).text]);
    stepped.dispose();

    const fixedIssue = createGraphSession();
    await fixedIssue.data.import({ type: "csv", config: { data: "source,target\nA,B\nA,B\nC,D\n" }, name: "e.csv" });
    await fixedIssue.data.fix("repeated-edge:edge", "keep");
    files.push(["fixed issue", (await fixedIssue.project.save()).text]);
    fixedIssue.dispose();

    files.push(["master-steps", fixture("master-steps.project.json")]);
    files.push(["master-steps-malformed", fixture("master-steps-malformed.project.json")]);
    return files;
}

let built: Promise<[string, string][]> | undefined;

/**
 * The corpus, built once for every test here.
 * @returns Each file by name.
 */
function corpusOnce(): Promise<[string, string][]> {
    built ??= corpus();
    return built;
}

/**
 * The slices still opened differently by the migration, per file; see the file comment. Why, today:
 * `graph` and `rows` hold the migrated data as one derived source ("Version 1 data") with a
 * `version-1-loads` column, where version 1 kept its own load records; `config` gains every
 * unmapped known field as null, loses the ones the migration reports left out, and sets
 * `timelineHiddenAdded` and `startingCamerasWritten`; `layout` stays unset when the file's layout
 * is the session's own default, which version 1 sets explicitly; `styles` mints new layer ids.
 */
const STILL_DIFFERENT: Readonly<Record<string, string>> = {
    "default-settings 0": "config,graph,layout,rows",
    "defaultPalettes 0": "config,graph,layout,rows,styles",
    "fixed issue": "config,graph,layout,rows",
    "labelLooks 0": "config,graph,layout,rows,styles",
    "master-steps": "config,graph,layout,rows",
    "master-steps-malformed": "config,graph,layout,rows",
    "palettes 0": "config,graph,layout,rows,styles",
    "shaders 0": "config,graph,layout,rows,styles",
    "shaders 1": "config,graph,layout,rows,styles",
    steps: "config,graph,layout,rows",
};

/** What one open left. */
interface Opened {
    readonly state: ProjectState;
    readonly rows: string;
    readonly steps: string;
    readonly conditions: string;
    readonly fixed: string;
}

/**
 * Open a file into a new session.
 * @param text - The file.
 * @param migrate - Whether to open it through the migration.
 * @returns What the session holds after.
 */
async function open(text: string, migrate: boolean): Promise<Opened> {
    const session = createGraphSession();
    await session.project.open(text, { migrate });
    const { state } = dispatcherOf(session);
    const issues = state.graph.values.get(ISSUES_VALUE) as IssueState | undefined;
    const opened = {
        state,
        rows: stateDigest(state, { snapshot: session.snapshot() }),
        steps: JSON.stringify(session.visibility.steps),
        conditions: JSON.stringify(session.visibility.conditions),
        fixed: JSON.stringify(issues?.fixed ?? []),
    };
    session.dispose();
    return opened;
}

/**
 * The slices of two states whose digests differ, and whether the rows behind the graph differ.
 * @param a - The version 1 open.
 * @param b - The migrated open.
 * @returns The slice names, sorted, with `rows` when the rows differ.
 */
function differing(a: Opened, b: Opened): string {
    const base = stateDigest(a.state);
    const slices = (Object.keys(a.state) as (keyof ProjectState)[]).filter(
        (key) => stateDigest({ ...a.state, [key]: b.state[key] }) !== base,
    );
    return [...slices, ...(a.rows === b.rows ? [] : ["rows"])].sort().join(",");
}

describe("a version 1 file opened through the migration", () => {
    it("keeps its filter steps, its conditions and its fixed issues", async () => {
        for (const [name, text] of await corpusOnce()) {
            const [a, b] = [await open(text, false), await open(text, true)];
            assert.strictEqual(b.steps, a.steps, `${name}: steps`);
            assert.strictEqual(b.conditions, a.conditions, `${name}: conditions`);
            assert.strictEqual(b.fixed, a.fixed, `${name}: fixed issues`);
        }
    });

    it("differs from the version 1 open only in the slices still listed", async () => {
        const found: Record<string, string> = {};
        for (const [name, text] of await corpusOnce()) {
            const slices = differing(await open(text, false), await open(text, true));
            if (slices !== "") {
                found[name] = slices;
            }
        }

        assert.deepEqual(found, STILL_DIFFERENT);
    });

    it("holds a fixed issue the corpus file fixed and a steps list the corpus file set", async () => {
        const files = new Map(await corpusOnce());
        const fixed = await open(files.get("fixed issue") ?? "", true);
        assert.include(fixed.fixed, "repeated-edge", "the corpus file holds a fix, so the comparison means something");
        const stepped = await open(files.get("steps") ?? "", true);
        assert.include(stepped.steps, "not-g2", "the corpus file holds steps, so the comparison means something");
    });
});
