/**
 * Applies a style fidelity run to the committed records, in the same commit as the change that moved them:
 *
 * - takes off the known failures every element that passes now (one that is not measurable any more stays listed);
 * - with `--prune`, also takes off a known failure that is not measurable because its element is gone from both
 *   drawings (no property judges or fails it any more), or because its property is judged only on the drawing as a
 *   whole now (an own-layout sample's `edge.curve`), or because the oracle draws the element with nothing to judge the
 *   property against (an edge with no line has no line color); one whose element is still drawn and judged one by one,
 *   or still fails, stays;
 * - raises every recorded pass rate (the informational floors) to what the run measured, never lowering one;
 * - with `--add "<reason>"`, adds every element failing that the known failures do not list, and records the reason,
 *   the date and how many came from the drawing or from the comparator (`--keys` and `--properties` limit what is
 *   added to those keys and properties). Nothing is added without a reason, and the reason names the issue tracking
 *   it (`#1234`);
 * - for the oracle scorecard, takes off an accepted drop (`drops` in the floors file) whose rate is back at its floor,
 *   and with `--add "<reason>"` accepts every rate below its floor at the rate measured, with the reason. The floor
 *   itself stays: it is the best the property has measured.
 *
 * It reads the verdicts the last run wrote: `tmp/oracle-report/gate.json` (the oracle scorecard,
 * `test/fidelity/oracle-report.test.ts`) into `test/fidelity/oracle-known-failures.json` and
 * `test/fidelity/oracle-floors.json`, and `test/fidelity/out/gate.json` (the drawn-scene scorecard,
 * `test/fidelity/fidelity.test.ts`) into `test/fidelity/baseline-scores.json`.
 *
 *     npm run fidelity:ratchet
 *     npm run fidelity:ratchet -- --add "why these elements fail now (#1234)" [--keys <key>,<key>] [--properties <p>,<p>]
 *         [--suite oracle|drawn]
 *     npm run fidelity:ratchet -- --prune [--keys <key>,<key>]
 *     npm run fidelity:ratchet -- --recite "why, naming the issue tracking them now (#1234)" --keys <key>,<key>
 *         --ids <id>,<id> [--id <id>]... [--properties <p>,<p>] [--suite oracle|drawn]
 *
 * `--keys` limits `--prune` to those keys too. `--recite` reads no run: it moves listed known failures (the named ids
 * under the named keys) off the reasons that added them onto one new reason, so they cite the issue tracking them now
 * (an accepted difference with its own issue). `--id` names one id each time it is given, for an id with commas in it
 * (a stray's, `polyline@1560,578,1564,581`), which `--ids` would split.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import {
    type AcceptedDrops,
    FLOOR_SECTIONS,
    type Floors,
    type FloorSection,
    floorsFileText,
    type KeyGate,
    type KnownRecords,
    knownText,
    raiseFloors,
    ratchetDrops,
    ratchetKnown,
    reciteKnown,
} from "../test/fidelity/oracle/floors";

const { values } = parseArgs({
    options: {
        add: { type: "string" },
        keys: { type: "string" },
        properties: { type: "string" },
        ids: { type: "string" },
        id: { type: "string", multiple: true },
        prune: { type: "boolean" },
        recite: { type: "string" },
        suite: { type: "string" },
    },
});

const today = new Date().toISOString().slice(0, 10);
const keys = values.keys?.split(",");
const prune = values.prune === true && (keys ?? true);
const add =
    values.add === undefined
        ? undefined
        : { reason: values.add, date: today, keys, properties: values.properties?.split(",") };

/** A run's verdicts, as the tests write them. */
interface GateFile {
    gpu: string;
    baseline: string | null;
    keys: KeyGate[];
}

/**
 * Reads a run's verdicts, or says there are none.
 * @param path - the gate file
 * @returns the verdicts, or null
 */
function readGate(path: string): GateFile | null {
    if (!existsSync(path)) {
        console.log(`${path}: no run to apply`);
        return null;
    }
    const gate = JSON.parse(readFileSync(path, "utf8")) as GateFile;
    console.log(
        `${path}: ${String(gate.keys.length)} keys, written ${statSync(path).mtime.toISOString()}, GPU path ${gate.gpu}`,
    );
    return gate;
}

/**
 * Prints what a ratchet changed.
 * @param name - the records file
 * @param out - the ratchet's counts
 * @param out.removed - elements taken off
 * @param out.added - elements added
 * @param out.unlisted - elements failing that were not added
 * @param raised - floors raised or recorded
 */
function report(name: string, out: { removed: number; added: number; unlisted: number }, raised: number): void {
    console.log(
        `${name}: ${String(out.removed)} known failures passing now taken off, ${String(out.added)} added, ${String(raised)} floors raised or recorded`,
    );
    if (out.unlisted > 0) {
        console.log(
            `${name}: ${String(out.unlisted)} elements fail that the known failures do not list; fix them, or add them with --add "<reason>" (see gate.txt)`,
        );
        process.exitCode = 1;
    }
}

const suite = values.suite ?? "all";

if (values.recite !== undefined) {
    const ids = [...(values.ids?.split(",") ?? []), ...(values.id ?? [])];
    if (keys === undefined || ids.length === 0) {
        throw new Error("--recite needs --keys and --ids (or --id)");
    }
    const recite = {
        reason: values.recite,
        date: today,
        keys,
        ids,
        properties: values.properties?.split(","),
    };
    const files = [
        ...(suite === "drawn" ? [] : ["test/fidelity/oracle-known-failures.json"]),
        ...(suite === "oracle" ? [] : ["test/fidelity/baseline-scores.json"]),
    ];
    let moved = 0;
    for (const path of files) {
        const file = JSON.parse(readFileSync(path, "utf8")) as KnownRecords & { floors?: Floors };
        const out = reciteKnown({ about: file.about, known: file.known, reasons: file.reasons }, recite);
        if (out.moved > 0) {
            writeFileSync(path, knownText(out.records, file.floors));
        }
        console.log(`${path}: ${String(out.moved)} known failures re-cited`);
        moved += out.moved;
    }
    if (moved === 0) {
        throw new Error("--recite: none of the named elements is listed");
    }
}

if (values.recite === undefined && (suite === "all" || suite === "oracle")) {
    const gate = readGate("tmp/oracle-report/gate.json");
    if (gate !== null) {
        const knownPath = "test/fidelity/oracle-known-failures.json";
        const floorsPath = "test/fidelity/oracle-floors.json";
        const known = JSON.parse(readFileSync(knownPath, "utf8")) as KnownRecords;
        const floors = JSON.parse(readFileSync(floorsPath, "utf8")) as Partial<Record<FloorSection, Floors>> & {
            about: string;
            lowered: Record<string, unknown>;
            drops?: AcceptedDrops;
        };
        const sections = Object.fromEntries(FLOOR_SECTIONS.map((s) => [s, floors[s] ?? {}])) as Record<
            FloorSection,
            Floors
        >;
        const out = ratchetKnown({ ...known, reasons: known.reasons ?? [] }, gate.keys, add, prune);
        const drops = ratchetDrops(floors.drops ?? {}, gate.keys, add);
        let raised = 0;
        const sectionOf = new Map(gate.keys.map((g) => [g.key, g.section]));
        for (const g of gate.keys) {
            // a key's floors go with the real programs, the stand-ins or the specification by what judged it
            const into = sections[g.section];
            const other = FLOOR_SECTIONS.map((s) => sections[s][g.key]).find((row) => row !== undefined);
            if (other !== undefined && into[g.key] === undefined) {
                into[g.key] = other;
            }
            raised += raiseFloors(into, g.key, g.scores);
        }
        const kept = (section: FloorSection): Floors =>
            Object.fromEntries(
                Object.entries(sections[section]).filter(([k]) => (sectionOf.get(k) ?? section) === section),
            );
        writeFileSync(knownPath, knownText(out.records));
        writeFileSync(
            floorsPath,
            floorsFileText({
                about: floors.about,
                floors: kept("floors"),
                standInFloors: kept("standInFloors"),
                specificationFloors: kept("specificationFloors"),
                lowered: floors.lowered,
                drops: drops.drops,
            }),
        );
        report(knownPath, out, raised);
        console.log(
            `${floorsPath}: ${String(drops.removed)} accepted drops back at their floor taken off, ${String(drops.added)} accepted`,
        );
        if (drops.unaccepted > 0) {
            console.log(
                `${floorsPath}: ${String(drops.unaccepted)} rates are below their floor; fix them, or accept them with --add "<reason>" (see gate.txt)`,
            );
            process.exitCode = 1;
        }
    }
}

if (values.recite === undefined && (suite === "all" || suite === "drawn")) {
    const gate = readGate("test/fidelity/out/gate.json");
    if (gate !== null) {
        const path = "test/fidelity/baseline-scores.json";
        const file = JSON.parse(readFileSync(path, "utf8")) as KnownRecords & { floors: Floors };
        const out = ratchetKnown(
            { about: file.about, known: file.known, reasons: file.reasons },
            gate.keys,
            add,
            prune,
        );
        let raised = 0;
        for (const g of gate.keys) {
            raised += raiseFloors(file.floors, g.key, g.scores);
        }
        writeFileSync(path, knownText(out.records, file.floors));
        report(path, out, raised);
    }
}
