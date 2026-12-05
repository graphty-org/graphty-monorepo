/**
 * The Format pop-over (tmp/entries-first/spec.md 2.1): how one entry's value is written -- number, percent, money or
 * date, its decimals and notation, its sign, text before and after -- and, last, what a missing value does. The sample
 * in the format is the Entry pop-over's Format line, beside it. graphty-element formats (`formatValue`, the facts' text); the panel writes the entry's format.
 */

import { PanelField } from "@graphty/compact-mantine";
import type { DataChannel, DataEntry, DataFormat } from "@graphty/graphty-element/catalog";
import React from "react";

import { TabStrip } from "../IconButtons";
import { pruned } from "./dataEntries";
import { CommitText, PopLine, PopPair, Segments } from "./dataLines";

/** A format's parts the lines change, each optional so a line can take one off. */
type Format = { -readonly [K in keyof DataFormat]: DataFormat[K] };

/** Where a Format pop-over sits: a data thing's entry, or a value in a formatted string ("template"). */
type FormatHost = DataChannel | "template";

/** What a missing value can do, per thing, with its words. */
const MISSING: Readonly<Record<FormatHost, readonly (readonly [string, string])[]>> = {
    "node.pieData": [
        ["skip", "Leave out"],
        ["gray", "Gray"],
        ["zero", "Zero"],
    ],
    "node.stripeData": [
        ["skip", "Leave out"],
        ["gray", "Gray"],
        ["zero", "Zero"],
    ],
    "node.chartData": [
        ["gap", "Gap"],
        ["zero", "Zero"],
        ["gray", "Gray"],
    ],
    "node.recordData": [
        ["drop", "Drop row"],
        ["text", "Text"],
    ],
    // A formatted string's value: leave its line out, leave out the value alone, or write words for it.
    template: [
        ["drop", "Hide line"],
        ["skip", "Skip"],
        ["text", "Text"],
    ],
};

/** Each thing's missing choice when the entry sets none. */
const MISSING_DEFAULT: Readonly<Record<FormatHost, string>> = {
    "node.pieData": "skip",
    "node.stripeData": "skip",
    "node.chartData": "gap",
    "node.recordData": "drop",
    template: "drop",
};

/**
 * The currencies the Money tab offers: every ISO 4217 code the browser formats, and the one set if it is not among them.
 * @param set - the currency the format sets, if any.
 * @returns the drop-down's choices.
 */
function currencies(set: string | undefined): { value: string; label: string }[] {
    const codes = Intl.supportedValuesOf("currency");
    const names = new Intl.DisplayNames(undefined, { type: "currency" });
    const all = set === undefined || codes.includes(set) ? codes : [set, ...codes];
    return all.map((code) => ({ value: code, label: `${code} ${names.of(code) ?? ""}`.trim() }));
}

/**
 * The tab a format is.
 * @param format - the format.
 * @returns "number", "percent", "money" or "date".
 */
function tabOf(format: DataFormat | undefined): string {
    if (format?.date !== undefined) {
        return "date";
    }
    if (format?.style === "percent") {
        return "percent";
    }
    return format?.style === "currency" ? "money" : "number";
}

/**
 * What a missing value does, and its words when a record writes text for it: every choice graphty-element takes for
 * the thing (`DataEntry.missing`). A data entry's pop-over holds it on a line of its own (it is not number formatting);
 * a formatted string's value keeps it last in its Format pop-over.
 * @param props - Component props
 * @param props.channel - the data channel
 * @param props.entry - the entry
 * @param props.put - writes the entry
 * @returns The line
 */
export function MissingLine({
    channel,
    entry,
    put,
}: Readonly<{ channel: FormatHost; entry: DataEntry; put: (next: DataEntry) => void }>): React.JSX.Element {
    const { missing } = entry;
    const missingNow = typeof missing === "object" ? "text" : (missing ?? MISSING_DEFAULT[channel]);
    return (
        <>
            <PopLine line="format.missing" name="If missing">
                <Segments
                    label="If missing"
                    value={missingNow}
                    options={MISSING[channel]}
                    onPick={(next) => {
                        if (next === "text") {
                            put({ ...entry, missing: { text: "-" } });
                            return;
                        }
                        put({ ...entry, missing: next === MISSING_DEFAULT[channel] ? undefined : (next as "skip") });
                    }}
                />
            </PopLine>
            {typeof missing === "object" ? (
                <PopLine line="format.missingText" name="Missing text">
                    <CommitText
                        label="Missing text"
                        value={missing.text}
                        unset="-"
                        onCommit={(words) => {
                            put({ ...entry, missing: { text: words === "" ? "-" : words } });
                        }}
                    />
                </PopLine>
            ) : null}
        </>
    );
}

/**
 * The Format pop-over's lines: see the file header.
 * @param props - Component props
 * @param props.channel - the data channel, or "template" for a formatted string's value
 * @param props.entry - the entry
 * @param props.numeric - whether its value is a number (a text value shows no strip and no number lines)
 * @param props.put - writes the entry
 * @param props.missing - whether its last line is If missing (a data entry draws it in its own pop-over instead)
 * @returns The lines
 */
export function FormatLines({
    channel,
    entry,
    numeric,
    put,
    missing = true,
}: Readonly<{
    channel: FormatHost;
    entry: DataEntry;
    numeric: boolean;
    put: (next: DataEntry) => void;
    missing?: boolean;
}>): React.JSX.Element {
    const { format } = entry;
    const tab = tabOf(format);
    const setFormat = (patch: Partial<Format>): void => {
        const next = pruned({ ...format, ...patch });
        put({ ...entry, format: Object.keys(next).length === 0 ? undefined : next });
    };
    const decimals = (
        <PanelField
            width="fill"
            label="Decimals"
            kind="select"
            value={format?.maximumFractionDigits === undefined ? "auto" : String(format.maximumFractionDigits)}
            data={[
                { value: "auto", label: "Auto" },
                ...[0, 1, 2, 3, 4].map((n) => ({ value: String(n), label: String(n) })),
            ]}
            onChange={(next) => {
                const n = next === "auto" ? undefined : Number(next);
                setFormat({ maximumFractionDigits: n, minimumFractionDigits: n });
            }}
        />
    );
    return (
        <>
            {numeric ? (
                <TabStrip>
                    <PopLine line="format.kind" name={null}>
                        <Segments
                            label="Format kind"
                            value={tab}
                            options={[
                                ["number", "Number"],
                                ["percent", "Percent"],
                                ["money", "Money"],
                                ["date", "Date"],
                            ]}
                            onPick={(next) => {
                                const { prefix, suffix } = format ?? {};
                                const kept: Format = { prefix, suffix };
                                const by: Readonly<Record<string, Format>> = {
                                    number: kept,
                                    percent: { ...kept, style: "percent" },
                                    money: { ...kept, style: "currency", currency: "USD" },
                                    date: { ...kept, date: { style: "absolute" } },
                                };
                                setFormat({
                                    ...Object.fromEntries(Object.keys(format ?? {}).map((key) => [key, undefined])),
                                    ...by[next],
                                });
                            }}
                        />
                    </PopLine>
                </TabStrip>
            ) : null}
            {numeric && (tab === "number" || tab === "percent") ? (
                <PopPair>
                    <PopLine line="format.digits" name="Decimals">
                        {decimals}
                    </PopLine>
                    <PopLine line="format.notation" name="Notation">
                        <Segments
                            label="Notation"
                            value={format?.notation ?? "standard"}
                            options={[
                                ["standard", "Plain"],
                                ["compact", "Compact"],
                                ["scientific", "Scientific"],
                            ]}
                            onPick={(next) => {
                                setFormat({
                                    notation: next === "standard" ? undefined : (next as "compact" | "scientific"),
                                });
                            }}
                        />
                    </PopLine>
                </PopPair>
            ) : null}
            {numeric && tab === "money" ? (
                <PopPair>
                    <PopLine line="format.currency" name="Currency">
                        <PanelField
                            width="fill"
                            label="Currency"
                            kind="select"
                            value={format?.currency ?? "USD"}
                            data={currencies(format?.currency)}
                            onChange={(next) => {
                                setFormat({ currency: String(next) });
                            }}
                        />
                    </PopLine>
                    <PopLine line="format.digits" name="Decimals">
                        {decimals}
                    </PopLine>
                </PopPair>
            ) : null}
            {numeric && tab === "date" ? (
                <PopLine line="format.digits" name="Show">
                    <Segments
                        label="Show"
                        value={format?.date?.style ?? "absolute"}
                        options={[
                            ["absolute", "Date"],
                            ["relative", "Relative"],
                        ]}
                        onPick={(next) => {
                            setFormat({ date: next === "relative" ? { style: "relative" } : { style: "absolute" } });
                        }}
                    />
                </PopLine>
            ) : null}
            {numeric && format?.date?.style === "absolute" ? (
                <PopLine line="format.dateStyle" name="Date style">
                    <Segments
                        label="Date style"
                        value={format.date.dateStyle ?? "medium"}
                        options={[
                            ["short", "Short"],
                            ["medium", "Medium"],
                            ["long", "Long"],
                        ]}
                        onPick={(next) => {
                            setFormat({ date: { style: "absolute", dateStyle: next as "short" | "medium" | "long" } });
                        }}
                    />
                </PopLine>
            ) : null}
            {numeric && tab !== "date" ? (
                <PopLine line="format.sign" name="Sign">
                    <Segments
                        label="Sign"
                        value={format?.signDisplay === "exceptZero" ? "always" : (format?.signDisplay ?? "auto")}
                        options={[
                            ["auto", "Auto"],
                            ["always", "Always"],
                            ["never", "Never"],
                        ]}
                        onPick={(next) => {
                            const signs: Readonly<Record<string, Format["signDisplay"]>> = {
                                always: "exceptZero",
                                never: "never",
                            };
                            setFormat({ signDisplay: signs[next] });
                        }}
                    />
                </PopLine>
            ) : null}
            <PopPair>
                <PopLine line="format.before" name="Before">
                    <CommitText
                        label="Before"
                        value={format?.prefix}
                        unset="None"
                        onCommit={(words) => {
                            setFormat({ prefix: words === "" ? undefined : words });
                        }}
                    />
                </PopLine>
                <PopLine line="format.after" name="After">
                    <CommitText
                        label="After"
                        value={format?.suffix}
                        unset="None"
                        onCommit={(words) => {
                            setFormat({ suffix: words === "" ? undefined : words });
                        }}
                    />
                </PopLine>
            </PopPair>
            {missing ? <MissingLine channel={channel} entry={entry} put={put} /> : null}
        </>
    );
}
