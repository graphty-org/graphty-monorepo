/**
 * The style fidelity scorecards' pass/fail rule, with nothing tied to a browser, shared by the oracle scorecard (each
 * sample against the program's own drawing) and the drawn-scene scorecard (`test/fidelity/fidelity.test.ts`).
 *
 * A sample fails on elements, never on decimals: it fails when an element (a node, edge, group, label or stray) fails a
 * property that the known failures do not list for it, whether it passed before or is new. Everything else is a
 * report, written per run:
 *
 * - pass rates beside the recorded ones (the floors: the best each property has measured), each change said to come
 *   from the drawing or from the comparator when the run judged a baseline drawing too. The oracle scorecard
 *   (`gateFloors`) also fails a key for an element-judged rate below its floor, unless that drop was accepted with a
 *   reason at that rate or lower (`AcceptedDrop`, `ratchetDrops`): a known failure added with a reason lowers a rate
 *   as surely as a new one, and the floors alone never said so (#5319). The raster regions are never gated, since
 *   their floors are SwiftShader's and another GPU path draws them up to 0.046 apart;
 * - a whole-picture (raster) region that measures more than `RASTER_REPORT_DROP` under its recorded value;
 * - a known failure that passes now (the ratchet takes it off the list), and one that is not measurable any more (no
 *   element on the other side to compare it with), which is never a failure.
 *
 * With a baseline (an earlier run's drawings, re-judged by this run's comparator) every newly failing element is said
 * to come from the drawing (the baseline drawing passes it under this comparator), from the comparator (the baseline
 * drawing fails it too under this comparator, though its own run passed it), or to have failed on the baseline already.
 *
 * `scripts/fidelity-ratchet.ts` applies a run's report to the committed files (`ratchetKnown`, `raiseFloors`,
 * `ratchetDrops`).
 */

/** One judged property's elements and rates, as a run measured them. */
export interface Judgement {
    /** The elements failing each property. */
    failures: Partial<Record<string, string[]>>;
    /**
     * The elements judged for each property, passing or failing, where the comparison names them; a property judged
     * with no list here (a score and no list) counts every known failure of it as measured.
     */
    judged?: Partial<Record<string, string[]>>;
    /**
     * The elements judged as the drawing as a whole (the frame, the share of lines drawn bent): a property judging only
     * these judges no element one by one, so a known failure of one element there can never pass or fail.
     */
    wholeDrawing?: string[];
    /**
     * Per property, the elements the oracle draws with nothing to judge it against (an edge drawn with no line has no
     * line color): a known failure of one of them there can never pass or fail while the oracle stays as it is.
     */
    oracleBlank?: Partial<Record<string, string[]>>;
    /** Pass rate per judged property (and the raster regions' similarity as `raster.<region>`). */
    scores: Record<string, number>;
}

/** The same sample drawn in an earlier run: as that run judged it, and re-judged by this run's comparator. */
export interface Baseline {
    recorded: Judgement;
    rejudged: Judgement;
}

/**
 * Where a newly failing element comes from: the drawing (the baseline drawing passes it under this comparator), the
 * comparator (the baseline drawing fails it too under this comparator, though its own run passed it), the baseline (it
 * failed on the baseline already, with the comparator of either run), or unclassified (no baseline was judged).
 */
export type ChangeSource = "drawing" | "comparator" | "baseline" | "unclassified";

/** One element failing a property that the known failures do not list. */
export interface NewFailure {
    property: string;
    id: string;
    source: ChangeSource;
}

/** One property's pass rate beside its recorded value, and the baseline's when one was judged. */
export interface ScoreChange {
    property: string;
    /** The recorded value (the floor); undefined for a property never recorded. */
    recorded?: number;
    /** This run's; undefined when the property is not measurable any more. */
    now?: number;
    /** The baseline as its own run scored it, and as this run's comparator scores it. */
    baseline?: { recorded?: number; rejudged?: number };
    /** `drop` and `rise` against the recorded value; `not measurable` when nothing on the other side is left to judge. */
    kind: "drop" | "rise" | "new" | "not measurable";
    /** With a baseline: how much of the change the comparator made (`rejudged - recorded`) and the drawing (`now - rejudged`). */
    comparator?: number;
    drawing?: number;
}

/**
 * Where a key's recorded pass rates are kept: with the real programs, with the stand-ins, or with the specification's
 * expectations (a sheet judged per setting, `judges.ts`), each apart from the others.
 */
export type FloorSection = "floors" | "standInFloors" | "specificationFloors";

/** Every floors section, in the order the floors file keeps them. */
export const FLOOR_SECTIONS: readonly FloorSection[] = ["floors", "standInFloors", "specificationFloors"];

/**
 * A drop of a key's rate below its recorded floor, accepted with a reason (`npm run fidelity:ratchet -- --add`). The floor
 * itself is never lowered: the rate may sit at `to` or above until it is back at its floor, which takes the record off.
 */
export interface AcceptedDrop {
    /** The floor when the drop was accepted. */
    floor: number;
    /** The rate accepted. */
    to: number;
    reason: string;
    date: string;
}

/** Per key, per property: the accepted drops below a floor. */
export type AcceptedDrops = Record<string, Record<string, AcceptedDrop>>;

/** One sample's (or one sample@matched's, or one reference's of a sheet judged per setting) verdict and report. */
export interface KeyGate {
    key: string;
    /** Where its recorded pass rates are kept. */
    section: FloorSection;
    /** The gate: elements failing a property the known failures do not list. Any one fails the sample. */
    newlyFailing: NewFailure[];
    /**
     * The gate too, where the floors gate (`gateFloors`): element-judged rates below their floor and below any accepted
     * drop of theirs. Any one fails the sample.
     */
    belowFloor: (ScoreChange & { accepted?: AcceptedDrop })[];
    /** Known failures that pass now, by property: the ratchet takes them off. */
    nowPassing: Record<string, string[]>;
    /** Known failures not judged at all now, by property: not measurable, never a failure; the list keeps them. */
    notMeasurable: Record<string, string[]>;
    /**
     * The not-measurable known failures whose element neither drawing has any more (no property judges or fails it,
     * under the program's id or graphty's `graphty:<id>`), or that the oracle draws with nothing to judge the property
     * against (`Judgement.oracleBlank`): `npm run fidelity:ratchet -- --prune` takes them off. Absent from gate files
     * written before it existed.
     */
    gone?: Record<string, string[]>;
    /** Pass rates that moved from their recorded value, or are not measurable any more. */
    changes: ScoreChange[];
    /** Every element failing each property now, so the ratchet can list the new ones with a reason. */
    failures: Partial<Record<string, string[]>>;
    /** The scores the ratchet may record as floors. */
    scores: Record<string, number>;
}

/** Per key, per property: the elements known to fail. */
export type KnownFailures = Record<string, Record<string, string[]>>;

/** Why elements were added to the known failures, as the ratchet recorded it. */
export interface KnownReason {
    date: string;
    reason: string;
    /** Per key, per property: the elements added. */
    added: Record<string, Record<string, string[]>>;
    /** How many of them each source accounts for. */
    sources: Partial<Record<ChangeSource, number>>;
}

/** A known-failures list and the reasons its entries were added. */
export interface KnownRecords {
    about: string;
    known: KnownFailures;
    reasons: KnownReason[];
}

/** Per key, per property: the recorded pass rates (informational floors, raised by the ratchet, never lowered). */
export type Floors = Record<string, Record<string, number>>;

/**
 * How far a whole-picture (raster) region may measure under its recorded value before the drop is reported: two units
 * of its last place (regions are floored to 2 places). A raster drop never fails a sample; an element does.
 */
export const RASTER_REPORT_DROP = 0.02;

const EPSILON = 1e-9;

/**
 * The sha256 an oracle's metadata records for the sample file the program drew, which the gate checks against the
 * file graphty loads: `sha256` from the desktop programs' tools, `fileSha256` from the web oracles (Cytoscape.js,
 * sigma.js and vis-network), whose record the gate read as none (74 oracles checked against nothing).
 * @param meta - the oracle's metadata
 * @returns the recorded sha256, or null when it records none
 */
export function oracleFileSha256(meta: Record<string, unknown>): string | null {
    const sha = meta.sha256 ?? meta.fileSha256;
    return typeof sha === "string" ? sha : null;
}

/**
 * The scores a run on a GPU path may record: all of them on SwiftShader, and none of the raster regions elsewhere, since
 * the raster floors are SwiftShader's (another GPU path antialiases thin lines and glyph edges differently: a region up
 * to 0.046 apart over every oracle on one code state).
 * @param scores - a run's scores
 * @param gpu - `GRAPHTY_BROWSER_GPU`, "none" when unset
 * @returns the scores to record
 */
export function recordableScores(scores: Record<string, number>, gpu: string): Record<string, number> {
    return gpu === "none"
        ? scores
        : Object.fromEntries(Object.entries(scores).filter(([p]) => !p.startsWith("raster.")));
}

const has = (list: readonly string[] | undefined, id: string): boolean => list?.includes(id) === true;

/**
 * Where a newly failing element comes from, by the baseline drawing.
 * @param property - the property
 * @param id - the element
 * @param baseline - the baseline, when one was judged
 * @returns the source
 */
export function sourceOf(property: string, id: string, baseline: Baseline | undefined): ChangeSource {
    if (baseline === undefined) {
        return "unclassified";
    }
    if (!has(baseline.rejudged.failures[property], id)) {
        return "drawing";
    }
    return has(baseline.recorded.failures[property], id) ? "baseline" : "comparator";
}

/**
 * Whether a property is measured in a judgment, and which of a list of elements it judged.
 * @param run - the judgment
 * @param property - the property
 * @param ids - the elements asked about
 * @returns the elements it judged
 */
function measured(run: Judgement, property: string, ids: readonly string[]): string[] {
    const judged = run.judged?.[property];
    if (judged !== undefined) {
        const set = new Set(judged);
        return ids.filter((x) => set.has(x));
    }
    return run.scores[property] === undefined ? [] : [...ids];
}

/**
 * The not-measurable elements that neither drawing has any more: no property of the run judges or fails them, under
 * either side's id; and every one of a property the run judges only on the drawing as a whole (an own-layout sample's
 * `edge.curve`, judged as the share of lines bent since comparator round 5), however drawn; and every one the oracle
 * draws with nothing to judge the property against (an edge with no line: cx-radiation-bibliography's 776 -> 6 runs
 * under its source node's fill, so it has no line color), however drawn. A run that names no judged elements at all (a
 * sample that drew nothing) says nothing is gone.
 * @param run - the judgment
 * @param notMeasurable - the known failures not judged now, by property
 * @returns those whose element is gone, by property
 */
function goneFromBoth(run: Judgement, notMeasurable: Record<string, string[]>): Record<string, string[]> {
    if (Object.values(run.judged ?? {}).every((ids) => (ids ?? []).length === 0)) {
        return {};
    }
    // an edge's properties name graphty's edges by index (edge.extra's graphty:60), which a node's id can equal, so an
    // edge property's ids are looked up among the edges' alone and every other property's among the rest
    const isEdge = (property: string): boolean => property.startsWith("edge.");
    const present = (edges: boolean): Set<string> =>
        new Set(
            [...Object.entries(run.judged ?? {}), ...Object.entries(run.failures)]
                .filter(([property]) => isEdge(property) === edges)
                .flatMap(([, ids]) => ids ?? []),
        );
    const among = { edges: present(true), others: present(false) };
    const bare = (id: string): string => (id.startsWith("graphty:") ? id.slice("graphty:".length) : id);
    const gone: Record<string, string[]> = {};
    const whole = new Set(run.wholeDrawing ?? []);
    const wholeOnly = (p: string): boolean => {
        const ids = run.judged?.[p] ?? [];
        return ids.length > 0 && ids.every((id) => whole.has(id));
    };
    for (const [p, ids] of Object.entries(notMeasurable)) {
        const seen = isEdge(p) ? among.edges : among.others;
        const exists = (id: string): boolean => seen.has(bare(id)) || seen.has(`graphty:${bare(id)}`);
        const blank = new Set(run.oracleBlank?.[p] ?? []);
        const left = wholeOnly(p) ? ids : ids.filter((id) => !exists(id) || blank.has(id));
        if (left.length > 0) {
            gone[p] = left;
        }
    }
    return gone;
}

/**
 * One key's verdict and report: the elements failing that the known failures do not list (the gate), the known
 * failures that pass now or are not measurable, and the pass rates beside their recorded values.
 * @param key - the sample (or `<sample>@matched`)
 * @param run - what this run measured
 * @param known - the elements known to fail each property of this key
 * @param recorded - the recorded pass rates of this key
 * @param options - the rest
 * @param options.baseline - the baseline drawing's judgments, when the run judged one
 * @param options.section - where the key's recorded pass rates are kept (default: with the real programs)
 * @param options.gpu - the GPU path it was drawn on (`GRAPHTY_BROWSER_GPU`, "none" when unset)
 * @param options.gateFloors - fail an element-judged rate below its floor (the oracle scorecard)
 * @param options.accepted - this key's accepted drops below a floor, by property
 * @returns the verdict and the report
 */
export function judgeKey(
    key: string,
    run: Judgement,
    known: Readonly<Record<string, readonly string[]>> | undefined,
    recorded: Readonly<Record<string, number>> | undefined,
    options: {
        baseline?: Baseline;
        section?: FloorSection;
        gpu?: string;
        gateFloors?: boolean;
        accepted?: Readonly<Record<string, AcceptedDrop>>;
    } = {},
): KeyGate {
    const { baseline } = options;
    const newlyFailing = Object.entries(run.failures).flatMap(([p, ids]) => {
        const listed = new Set(known?.[p] ?? []);
        return (ids ?? [])
            .filter((x) => !listed.has(x))
            .map((id): NewFailure => ({ property: p, id, source: sourceOf(p, id, baseline) }));
    });
    const nowPassing: Record<string, string[]> = {};
    const notMeasurable: Record<string, string[]> = {};
    for (const [p, ids] of Object.entries(known ?? {})) {
        const failing = new Set(run.failures[p] ?? []);
        const judged = new Set(measured(run, p, ids));
        const passing = ids.filter((x) => judged.has(x) && !failing.has(x));
        const gone = ids.filter((x) => !judged.has(x) && !failing.has(x));
        if (passing.length > 0) {
            nowPassing[p] = passing;
        }
        if (gone.length > 0) {
            notMeasurable[p] = gone;
        }
    }
    const gone = goneFromBoth(run, notMeasurable);
    const changes: ScoreChange[] = [];
    for (const p of new Set([...Object.keys(recorded ?? {}), ...Object.keys(run.scores)])) {
        const was = recorded?.[p];
        const now = run.scores[p];
        const base =
            baseline === undefined
                ? undefined
                : { recorded: baseline.recorded.scores[p], rejudged: baseline.rejudged.scores[p] };
        const split =
            base === undefined
                ? {}
                : {
                      ...(base.recorded !== undefined && base.rejudged !== undefined
                          ? { comparator: base.rejudged - base.recorded }
                          : {}),
                      ...(now !== undefined && base.rejudged !== undefined ? { drawing: now - base.rejudged } : {}),
                  };
        const entry = { property: p, recorded: was, now, ...(base === undefined ? {} : { baseline: base }), ...split };
        if (now === undefined) {
            changes.push({ ...entry, kind: "not measurable" });
        } else if (was === undefined) {
            changes.push({ ...entry, kind: "new" });
        } else if (now < was - (p.startsWith("raster.") ? RASTER_REPORT_DROP : 0) - EPSILON) {
            changes.push({ ...entry, kind: "drop" });
        } else if (now > was + EPSILON) {
            changes.push({ ...entry, kind: "rise" });
        }
    }
    const belowFloor =
        options.gateFloors === true
            ? changes
                  .filter((c) => c.kind === "drop" && !c.property.startsWith("raster."))
                  .map((c) => ({ ...c, accepted: options.accepted?.[c.property] }))
                  .filter((c) => c.accepted === undefined || (c.now ?? 0) < c.accepted.to - EPSILON)
            : [];
    return {
        key,
        section: options.section ?? "floors",
        newlyFailing,
        belowFloor,
        nowPassing,
        notMeasurable,
        gone,
        changes,
        failures: run.failures,
        scores: recordableScores(run.scores, options.gpu ?? "none"),
    };
}

/**
 * The gate's messages for one key: one line per property with elements failing that the known failures do not list,
 * each element with where it comes from, and one per rate below its floor (and below its accepted drop).
 * @param gate - the key's verdict
 * @returns the lines; empty when the key passes
 */
export function gateMessages(gate: KeyGate): string[] {
    const byProperty = new Map<string, NewFailure[]>();
    for (const f of gate.newlyFailing) {
        byProperty.set(f.property, [...(byProperty.get(f.property) ?? []), f]);
    }
    const failing = [...byProperty].map(([p, list]) => {
        const shown = list.slice(0, 12).map((f) => `${f.id} (${f.source})`);
        return `${gate.key} ${p}: ${String(list.length)} newly failing: ${shown.join(", ")}${list.length > 12 ? ", ..." : ""}`;
    });
    const low = (gate.belowFloor ?? []).map(
        (c) =>
            `${gate.key} ${c.property}: ${num(c.now)} is below its recorded floor ${num(c.recorded)}${
                c.accepted === undefined ? "" : ` and its accepted drop to ${num(c.accepted.to)}`
            }`,
    );
    return [...failing, ...low];
}

/**
 * Whether a ratchet's `--add` covers a property: every one, unless it names some.
 * @param add - what is added
 * @param add.properties - only these properties (all when omitted)
 * @param property - the property
 * @returns whether it is added
 */
const named = (add: { properties?: readonly string[] } | undefined, property: string): boolean =>
    add?.properties === undefined || add.properties.includes(property);

/**
 * The issue numbers a reason cites: `#` and one to five digits standing alone. A color (`#505050`, `#5F809D`) or an
 * HTML entity (`&#123;`) is not an issue.
 * @param reason - the reason
 * @returns the numbers, in the order the reason names them
 */
export function citedIssues(reason: string): number[] {
    return [...reason.matchAll(/(?<![\w&#])#(\d{1,5})(?!\w)/g)].map((m) => Number(m[1]));
}

/**
 * Refuses a reason too short to say anything, or one that names no issue (`#1234`): a known failure or an accepted drop
 * stays on the list until its issue is fixed, so each one must say which issue that is (#7015).
 * @param reason - the reason given
 * @param what - what the reason is for, for the error
 */
export function checkReason(reason: string, what: string): void {
    if (reason.trim().length < 10) {
        throw new Error(`${what} needs a reason of 10 or more characters`);
    }
    if (citedIssues(reason).length === 0) {
        throw new Error(`${what} needs a reason that names the issue tracking it (#1234)`);
    }
}

/** A listed known failure that no open issue tracks. */
export interface UntrackedKnown {
    key: string;
    property: string;
    id: string;
    /** Every issue the reasons that added it cite (none when no reason records it, or its reasons cite none). */
    cited: number[];
}

/**
 * The listed known failures that no open issue tracks: each element whose reasons (every reason that added it) cite no
 * issue, or cite only issues that are closed. A known failure stays on the list until its issue is fixed, so one whose
 * issue is closed needs a new issue or a fix (#7015).
 * @param records - the known failures
 * @param open - the cited issues that are open
 * @returns the untracked known failures, in the list's order
 */
export function untrackedKnown(records: KnownRecords, open: ReadonlySet<number>): UntrackedKnown[] {
    const cites = new Map<string, Set<number>>();
    for (const r of records.reasons) {
        const issues = citedIssues(r.reason);
        for (const [key, props] of Object.entries(r.added)) {
            for (const [property, ids] of Object.entries(props)) {
                for (const id of ids) {
                    const at = `${key}\0${property}\0${id}`;
                    const set = cites.get(at) ?? new Set<number>();
                    issues.forEach((n) => set.add(n));
                    cites.set(at, set);
                }
            }
        }
    }
    const out: UntrackedKnown[] = [];
    for (const [key, props] of Object.entries(records.known)) {
        for (const [property, ids] of Object.entries(props)) {
            for (const id of ids) {
                const cited = [...(cites.get(`${key}\0${property}\0${id}`) ?? [])].sort((a, b) => a - b);
                if (!cited.some((n) => open.has(n))) {
                    out.push({ key, property, id, cited });
                }
            }
        }
    }
    return out;
}

/**
 * The accepted drops after a run: a drop whose rate is back at its floor is taken off, and, with a reason, every rate
 * below its floor and its accepted drop is accepted at this run's rate, with the reason. Never accepts without a reason,
 * and never lowers a floor.
 * @param drops - the accepted drops as committed
 * @param gates - the run's verdicts by key
 * @param add - the reason and date to accept the drops with; omitted to accept none
 * @param add.reason - why the rates are lower, naming the issue that tracks them (`#1234`)
 * @param add.date - `YYYY-MM-DD`
 * @param add.keys - only these keys (all when omitted)
 * @param add.properties - only these properties (all when omitted)
 * @returns the new accepted drops and what changed
 */
export function ratchetDrops(
    drops: AcceptedDrops,
    gates: readonly KeyGate[],
    add?: { reason: string; date: string; keys?: readonly string[]; properties?: readonly string[] },
): { drops: AcceptedDrops; removed: number; added: number; unaccepted: number } {
    if (add !== undefined) {
        checkReason(add.reason, "accepting a drop below a floor");
    }
    const out: AcceptedDrops = structuredClone(drops);
    let removed = 0;
    let added = 0;
    let unaccepted = 0;
    for (const gate of gates) {
        const dropped = new Set(gate.changes.filter((c) => c.kind === "drop").map((c) => c.property));
        // a drop whose rate is measured and no longer under its floor is over
        const kept = Object.entries(out[gate.key] ?? {}).filter(
            ([p]) => gate.scores[p] === undefined || dropped.has(p),
        );
        removed += Object.keys(out[gate.key] ?? {}).length - kept.length;
        const row: Record<string, AcceptedDrop> = Object.fromEntries(kept);
        const adding = add !== undefined && (add.keys === undefined || add.keys.includes(gate.key));
        for (const c of gate.belowFloor) {
            if (!adding || !named(add, c.property) || c.now === undefined || c.recorded === undefined) {
                unaccepted += 1;
                continue;
            }
            row[c.property] = { floor: c.recorded, to: c.now, reason: add.reason, date: add.date };
            added += 1;
        }
        out[gate.key] = row;
    }
    const left = Object.fromEntries(Object.entries(out).filter(([, row]) => Object.keys(row).length > 0));
    return { drops: sortedByKey(left), removed, added, unaccepted };
}

/**
 * The known failures after a run: every listed element that passes now is taken off (an element that is not measurable
 * any more stays), and, with a reason, every element failing that the list does not name is added and the reason
 * recorded with it. Never adds without a reason.
 * @param records - the known failures as committed
 * @param gates - the run's verdicts by key
 * @param add - the reason and date to add the unlisted failures with; omitted to add nothing
 * @param add.reason - why they are added, naming the issue that tracks them (`#1234`)
 * @param add.date - `YYYY-MM-DD`
 * @param add.keys - only these keys (all when omitted)
 * @param add.properties - only these properties (all when omitted)
 * @param prune - also take off the not-measurable ones whose element neither drawing has any more (`KeyGate.gone`):
 * `true` for every key, or a list of keys for only those
 * @returns the new known failures and what changed
 */
export function ratchetKnown(
    records: KnownRecords,
    gates: readonly KeyGate[],
    add?: { reason: string; date: string; keys?: readonly string[]; properties?: readonly string[] },
    prune: boolean | readonly string[] = false,
): { records: KnownRecords; removed: number; added: number; unlisted: number } {
    if (add !== undefined) {
        checkReason(add.reason, "adding to the known failures");
    }
    const known: KnownFailures = structuredClone(records.known);
    let removed = 0;
    let added = 0;
    let unlisted = 0;
    const record: KnownReason = { date: add?.date ?? "", reason: add?.reason ?? "", added: {}, sources: {} };
    for (const gate of gates) {
        const now = known[gate.key] ?? {};
        const pruning = prune === true || (prune !== false && prune.includes(gate.key));
        const takeOff = Object.entries(gate.nowPassing).concat(pruning ? Object.entries(gate.gone ?? {}) : []);
        for (const [p, ids] of takeOff) {
            const off = new Set(ids);
            const before = now[p] ?? [];
            now[p] = before.filter((x) => !off.has(x));
            removed += before.length - now[p].length;
        }
        const adding = add !== undefined && (add.keys === undefined || add.keys.includes(gate.key));
        for (const f of gate.newlyFailing) {
            if (!adding || !named(add, f.property)) {
                unlisted += 1;
                continue;
            }
            const list = (now[f.property] ??= []);
            if (!list.includes(f.id)) {
                list.push(f.id);
                list.sort();
                added += 1;
                const into = (record.added[gate.key] ??= {});
                (into[f.property] ??= []).push(f.id);
                record.sources[f.source] = (record.sources[f.source] ?? 0) + 1;
            }
        }
        if (Object.keys(now).length > 0) {
            known[gate.key] = now;
        }
    }
    const reasons = added > 0 ? [...records.reasons, record] : records.reasons;
    return { records: { about: records.about, known: sortedByKey(known), reasons }, removed, added, unlisted };
}

/**
 * Moves listed known failures to a new reason, so they cite the issue that tracks them now (an accepted difference, or a
 * defect split off into its own issue): each named element comes off every reason that listed it and onto one new
 * reason. A reason left listing nothing is dropped. The elements stay on the known failures. Needs no run; when none
 * of the named elements is listed, the records come back unchanged.
 * @param records - the known failures as committed
 * @param recite - what to move and why
 * @param recite.reason - the new reason, naming the issue tracking these elements (`#1234`)
 * @param recite.date - `YYYY-MM-DD`
 * @param recite.keys - the keys
 * @param recite.ids - the element ids
 * @param recite.properties - only these properties (all when omitted)
 * @returns the new records and how many elements moved
 */
export function reciteKnown(
    records: KnownRecords,
    recite: {
        reason: string;
        date: string;
        keys: readonly string[];
        ids: readonly string[];
        properties?: readonly string[];
    },
): { records: KnownRecords; moved: number } {
    checkReason(recite.reason, "re-citing known failures");
    const added: KnownReason["added"] = {};
    let moved = 0;
    for (const key of recite.keys) {
        for (const [property, ids] of Object.entries(records.known[key] ?? {})) {
            const hit = named(recite, property) ? ids.filter((id) => recite.ids.includes(id)) : [];
            if (hit.length > 0) {
                (added[key] ??= {})[property] = hit;
                moved += hit.length;
            }
        }
    }
    if (moved === 0) {
        return { records, moved };
    }
    const isMoved = (key: string, property: string, id: string): boolean => (added[key]?.[property] ?? []).includes(id);
    const reasons = records.reasons
        .map((r) => {
            const left: KnownReason["added"] = {};
            for (const [key, props] of Object.entries(r.added)) {
                for (const [property, ids] of Object.entries(props)) {
                    const kept = ids.filter((id) => !isMoved(key, property, id));
                    if (kept.length > 0) {
                        (left[key] ??= {})[property] = kept;
                    }
                }
            }
            return { ...r, added: left };
        })
        .filter((r) => Object.keys(r.added).length > 0);
    reasons.push({ date: recite.date, reason: recite.reason, added, sources: { unclassified: moved } });
    return { records: { ...records, reasons }, moved };
}

/**
 * Raises a key's recorded pass rates to this run's where it measured higher, and records a property never recorded;
 * never lowers one.
 * @param table - the floors, changed in place
 * @param key - the key
 * @param scores - this run's recordable scores
 * @returns how many floors rose or were added
 */
export function raiseFloors(table: Floors, key: string, scores: Readonly<Record<string, number>>): number {
    const row = (table[key] ??= {});
    let raised = 0;
    for (const [p, rate] of Object.entries(scores)) {
        if (row[p] === undefined || rate > row[p] + EPSILON) {
            row[p] = rate;
            raised += 1;
        }
    }
    return raised;
}

/** Orders two keys by UTF-16 code units, the same on every machine and locale. */
const byKey = (a: string, b: string): number => (a < b ? -1 : Number(a > b));

/**
 * A record's entries sorted by key. Every writer of the fidelity record files keeps their entries in this order, so
 * two branches that add different entries insert them in different places and git merges them without a conflict
 * (#8729).
 * @param o - the entries
 * @returns the same entries, sorted by key
 */
const sortedByKey = <T>(o: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(Object.entries(o).sort(([a], [b]) => byKey(a, b)));

/**
 * The reasons in the order the files keep them: by the reason's text (which names its issue first), then by date, so
 * two branches adding reasons for different issues insert them in different places rather than both at the end.
 * @param reasons - the reasons
 * @returns them sorted
 */
const sortedReasons = (reasons: readonly KnownReason[]): KnownReason[] =>
    [...reasons].sort(
        (a, b) => byKey(a.reason, b.reason) || byKey(a.date, b.date) || byKey(JSON.stringify(a), JSON.stringify(b)),
    );

/**
 * A floors file (oracle-floors.json, requested-floors.json, drawn-floors.json) as text, the entries of each of its
 * sections (`floors`, `lowered`, `drops`, `allowedDrops`, ...) sorted by key.
 * @param file - the file's contents
 * @returns the file's text
 */
export function floorsFileText(file: object): string {
    const sorted = Object.fromEntries(
        Object.entries(file).map(([k, v]: [string, unknown]) => [
            k,
            typeof v === "object" && v !== null && !Array.isArray(v) ? sortedByKey(v as Record<string, unknown>) : v,
        ]),
    );
    return `${JSON.stringify(sorted, null, 4)}\n`;
}

/**
 * The known failures as text: one line per key and property, and one per reason, so a diff shows which elements a fix
 * took off the list and why any were added. Prettier leaves the files alone (`.prettierignore`): it would spread the
 * lists over a line per element id. Keys, floors and reasons are written sorted (`sortedByKey`, by reason text), so
 * concurrent additions merge cleanly.
 * @param records - the known failures
 * @param floors - recorded pass rates to keep in the same file, before the known failures (the drawn-scene scorecard's)
 * @returns the file's text
 */
export function knownText(records: KnownRecords, floors?: Floors): string {
    const lines = Object.entries(sortedByKey(records.known)).map(
        ([key, props]) =>
            `        ${JSON.stringify(key)}: {\n${Object.entries(props)
                .map(([p, ids]) => `            ${JSON.stringify(p)}: ${JSON.stringify(ids)}`)
                .join(",\n")}\n        }`,
    );
    const reasons = sortedReasons(records.reasons).map((r) => `        ${JSON.stringify(r)}`);
    const floorsText =
        floors === undefined
            ? ""
            : `    "floors": ${JSON.stringify(sortedByKey(floors), null, 4).replaceAll("\n", "\n    ")},\n`;
    return `{\n    "about": ${JSON.stringify(records.about)},\n${floorsText}    "known": {${lines.length === 0 ? "" : `\n${lines.join(",\n")}\n    `}},\n    "reasons": [${reasons.length === 0 ? "" : `\n${reasons.join(",\n")}\n    `}]\n}\n`;
}

const num = (x: number | undefined): string => (x === undefined ? "-" : String(Math.round(x * 10000) / 10000));
const signed = (x: number): string => `${x >= 0 ? "+" : ""}${num(x)}`;

/**
 * One score change as a line: the recorded value and this run's, and with a baseline how much the comparator and the
 * drawing each moved it.
 * @param key - the key
 * @param c - the change
 * @returns the line
 */
function changeLine(key: string, c: ScoreChange): string {
    const split =
        c.baseline === undefined
            ? ""
            : `; baseline ${num(c.baseline.recorded)}, re-judged ${num(c.baseline.rejudged)}${
                  c.comparator === undefined ? "" : `, comparator ${signed(c.comparator)}`
              }${c.drawing === undefined ? "" : `, drawing ${signed(c.drawing)}`}`;
    return `  ${key} ${c.property}: recorded ${num(c.recorded)}, now ${num(c.now)}${split}`;
}

/**
 * A run's report as text: the gate's failures with where each comes from, the known failures that pass now or are not
 * measurable, and the pass rates that moved (drops, the raster regions only past `RASTER_REPORT_DROP`; rises; newly
 * judged; not measurable any more).
 * @param gates - every key's verdict
 * @param gpu - the GPU path of the run
 * @param baseline - the baseline directory judged again, or null
 * @returns the text
 */
export function gateReportText(gates: readonly KeyGate[], gpu: string, baseline: string | null): string {
    const failing = gates.filter((g) => g.newlyFailing.length > 0 || (g.belowFloor ?? []).length > 0);
    const count = (pick: (g: KeyGate) => Record<string, string[]>): number =>
        gates.reduce((n, g) => n + Object.values(pick(g)).reduce((m, ids) => m + ids.length, 0), 0);
    const sources = new Map<ChangeSource, number>();
    for (const f of gates.flatMap((g) => g.newlyFailing)) {
        sources.set(f.source, (sources.get(f.source) ?? 0) + 1);
    }
    const section = (title: string, lines: string[]): string[] =>
        lines.length === 0 ? [] : ["", `${title} (${String(lines.length)})`, ...lines];
    const listed = (pick: (g: KeyGate) => Record<string, string[]>): string[] =>
        gates.flatMap((g) => Object.entries(pick(g)).map(([p, ids]) => `  ${g.key} ${p}: ${ids.join(", ")}`));
    const changes = (kind: ScoreChange["kind"]): string[] =>
        gates.flatMap((g) => g.changes.filter((c) => c.kind === kind).map((c) => changeLine(g.key, c)));
    return [
        `Style fidelity gate: ${String(gates.length)} keys, GPU path ${gpu}, baseline ${baseline ?? "none"}.`,
        `A key fails when an element fails a property the known failures do not list, or (the oracle scorecard) an element-judged rate is below its recorded floor and any accepted drop; the raster regions are reported, never gated.`,
        `Failing keys: ${String(failing.length)}; elements newly failing: ${String(
            failing.reduce((n, g) => n + g.newlyFailing.length, 0),
        )} (${[...sources].map(([s, n]) => `${s} ${String(n)}`).join(", ") || "none"}).`,
        `Known failures passing now (the ratchet takes them off): ${String(count((g) => g.nowPassing))}; not measurable: ${String(count((g) => g.notMeasurable))}.`,
        ...section(
            "Newly failing, by key and property (source in brackets)",
            failing.flatMap((g) => gateMessages(g).map((m) => `  ${m}`)),
        ),
        ...section(
            "Known failures passing now",
            listed((g) => g.nowPassing),
        ),
        ...section(
            "Known failures not measurable now (kept on the list)",
            listed((g) => g.notMeasurable),
        ),
        ...section(
            "Of those, gone from both drawings, judged only on the whole drawing, or with nothing in the oracle to judge now (`npm run fidelity:ratchet -- --prune` takes them off)",
            listed((g) => g.gone ?? {}),
        ),
        ...section("Scores below their recorded value (raster regions past 0.02 only)", changes("drop")),
        ...section("Scores above their recorded value", changes("rise")),
        ...section("Scores judged with no recorded value", changes("new")),
        ...section("Scores not measurable any more", changes("not measurable")),
        "",
    ].join("\n");
}

/**
 * The samples one slice of the full oracle run judges, so CI's full run can spread the run over several jobs
 * (`GRAPHTY_ORACLE_SLICE=<n>/<count>`, `tools/ci-test-matrix.mjs`): every `count`-th sample from the `n`-th, which mixes
 * the formats (and so the slow samples) over the slices. The slices of one count are disjoint and cover every sample.
 * @param ids - every sample, in a fixed order
 * @param spec - `<n>/<count>` with 1 <= n <= count, or empty for every sample
 * @returns the slice's samples
 */
export function oracleSlice(ids: readonly string[], spec: string | undefined): readonly string[] {
    if (spec === undefined || spec === "") {
        return ids;
    }
    const m = /^(\d+)\/(\d+)$/.exec(spec);
    const n = Number(m?.[1]);
    const count = Number(m?.[2]);
    // a typo must not judge nothing and pass
    if (m === null || n < 1 || n > count) {
        throw new Error(`GRAPHTY_ORACLE_SLICE="${spec}" is not <n>/<count> with 1 <= n <= count`);
    }
    return ids.filter((_, i) => i % count === n - 1);
}
