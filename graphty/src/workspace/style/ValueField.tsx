import { ComboInput, CompactColorInput, PanelField } from "@graphty/compact-mantine";
import type { ChannelDescriptor } from "@graphty/graphty-element/catalog";
import type { Channel, ChannelValue } from "@graphty/graphty-element/schema";
import type { GraphSession } from "@graphty/graphty-element/session";
import { VisuallyHidden } from "@mantine/core";
import React, { useRef, useState } from "react";

import { modelName, useModelPicture } from "../canvas/models";
import { stylePanelV2On } from "../features";
import { GLYPHS } from "../glyphs";
import { useWorkspace } from "../state/WorkspaceContext";
import { FieldHint } from "./fieldHint";
import { ModelsPopover } from "./ModelsPopover";
import { ValueListbox, type ValueSection } from "./parts/ValueListbox";
import { ScrubSlots } from "./scrubSlots";
import { useTypedWords } from "./useTypedWords";
import { ValueButton } from "./v2/ValueButton";
import {
    channelWord,
    colorName,
    colorPalettes,
    enumWords,
    GLYPH_TABLES,
    hexOf,
    isPercent,
    scrubLetter,
    TWO_WORDS,
    valueFieldKind,
} from "./words";

/**
 * A select's choices, named as graphty-element's catalog names them. A value the layer holds that
 * the session no longer offers (one an experiment that is off adds) is listed too, so it still
 * reads as the value in force.
 * @param descriptor - the property.
 * @param held - the value the layer holds, if any.
 * @returns the options.
 */
function choiceOptions(descriptor: ChannelDescriptor, held?: unknown): { value: string; label: string }[] {
    const two = TWO_WORDS[descriptor.channel];
    if (two !== undefined) {
        return two.map(([value, word]) => ({ value: String(value), label: word }));
    }
    const glyphs = GLYPH_TABLES[descriptor.channel];
    const values = descriptor.values ?? [];
    const extra = typeof held === "string" && held !== "" && !values.includes(held) ? [held] : [];
    return [...values, ...extra].map((value) => {
        const glyph = glyphs?.find((g) => g.id === value);
        return {
            value,
            label: glyph?.plainName ?? enumWords(value),
        };
    });
}

/**
 * The picture graphty-element's catalog draws for a shape, a line pattern or an arrow: its own
 * static SVG, in currentColor; the app keeps no picture of its own.
 * @param props - Component props
 * @param props.channel - the property
 * @param props.value - the value it paints
 * @returns The picture, or nothing for a value the catalog draws none for
 */
export function CatalogGlyph({
    channel,
    value,
}: Readonly<{ channel: ChannelDescriptor["channel"]; value: unknown }>): React.JSX.Element | null {
    const glyph = GLYPH_TABLES[channel]?.find((g) => g.id === value);
    return glyph === undefined ? null : (
        <span aria-hidden dangerouslySetInnerHTML={{ __html: glyph.glyph }} style={{ display: "inline-flex" }} />
    );
}

/** Props for ValueField. */
interface ValueFieldProps {
    /** The property. */
    readonly descriptor: ChannelDescriptor;
    /** Its accessible name, such as "Group 3 shape". */
    readonly label: string;
    /** The value set here, or undefined when none is (the field then shows `shown`). */
    readonly value: unknown;
    /** What it paints now, shown while nothing is set here. */
    readonly shown: unknown;
    /** Whether the things the field stands for disagree: it reads "Mixed". */
    readonly mixed?: boolean;
    /**
     * A line just added, waiting for its first value: a color draws an empty swatch and an empty
     * box, named "not set", and its picker opens at `shown`; Enter or Tab on it writes nothing.
     */
    readonly waiting?: boolean;
    /** A chit alone (a color) or a narrow field, for a row of a list. */
    readonly compact?: boolean;
    /** The swatches a color's picker offers; left out, the picker's own set. */
    readonly swatches?: readonly string[];
    /** Choices a select lists after its own: the shaders that join its picker (Shape's sprites). */
    readonly extraChoices?: readonly {
        readonly value: string;
        readonly label: string;
        readonly picture?: string;
        /** A drawing in place of a picture (the Shape list's Model... entry). */
        readonly glyph?: React.ReactNode;
        readonly disabled?: boolean;
        /** Its section in a sectioned list. */
        readonly section?: string;
        /** A dedicated component it opens beside a sectioned list (Style panel v2's Model...). */
        readonly beside?: (closeSelf: () => void, closeList: () => void) => React.ReactNode;
    }[];
    /** Writes a value, once per gesture. */
    readonly onChange: (value: string | number | boolean) => void;
    /**
     * The model a Shape field holds in place of a built-in shape: the
     * field shows its picture (else the cube) and its name, and its list checks no shape.
     */
    readonly model?: { readonly name: string; readonly thumbnail?: string };
    /** Given, a choice property picks from {@link ValueListbox}, read from this session. */
    readonly listbox?: GraphSession;
    /** A long list's sections, for {@link ValueListbox}. */
    readonly sections?: readonly ValueSection[];
    /** Whether {@link ValueListbox}'s rows in use say how many things draw them (not in Style panel v2). */
    readonly counts?: boolean;
}

/**
 * A model's picture in a 16 px field slot: its thumbnail, else the cube.
 * @param props - Component props
 * @param props.thumbnail - the picture's URL
 * @returns The picture
 */
function ModelGlyph({ thumbnail }: Readonly<{ thumbnail?: string }>): React.JSX.Element {
    return thumbnail === undefined ? (
        <GLYPHS.model size={14} aria-hidden />
    ) : (
        <img src={thumbnail} alt="" width={16} height={16} aria-hidden />
    );
}

/**
 * One value of one property, in the control its kind needs (see {@link valueFieldKind}). It writes
 * once per gesture: a color when the picker closes, a number on commit, a choice on pick, words on
 * Enter or blur.
 * @param props - Component props
 * @param props.descriptor - the property
 * @param props.label - its accessible name
 * @param props.value - the value set here
 * @param props.shown - what it paints now
 * @param props.mixed - whether the things it stands for disagree
 * @param props.waiting - a just-added line, waiting for its first value
 * @param props.compact - a chit or a narrow field, for a list row
 * @param props.swatches - the swatches a color's picker offers
 * @param props.extraChoices - choices a select lists after its own
 * @param props.onChange - writes a value
 * @param props.model - the model a Shape field holds
 * @param props.listbox - given, a choice property picks from a searchable list read from this session
 * @param props.sections - a long list's sections, shown one at a time
 * @param props.counts - whether the list's rows in use say how many things draw them
 * @returns The field, or a dash for a property no field draws
 */
export function ValueField({
    descriptor,
    label,
    value,
    shown,
    mixed = false,
    waiting = false,
    compact = false,
    swatches,
    extraChoices = [],
    onChange,
    model,
    listbox,
    sections,
    counts,
}: Readonly<ValueFieldProps>): React.JSX.Element {
    const kind = valueFieldKind(descriptor);
    const props = {
        descriptor,
        label,
        value,
        shown,
        mixed,
        waiting,
        compact,
        swatches,
        extraChoices,
        onChange,
        model,
        listbox,
        sections,
        counts,
    };
    if (kind === "color") {
        return <ColorValueField {...props} />;
    }
    if (kind === "number") {
        return <NumberValueField {...props} />;
    }
    if (kind === "choice") {
        return <ChoiceValueField {...props} />;
    }
    if (kind === "text" && descriptor.channel === "node.model") {
        // A group's model in a by-data list, or a missing value's: picked from the Models gallery, so a value of the
        // data draws the model it is mapped to, never an address read from the data.
        return <ModelPickField label={label} value={value} onChange={onChange} />;
    }
    if (kind === "text") {
        return <TextValueField {...props} />;
    }
    return (
        // No visible stand-in in the sidebar (#8739): a screen reader still hears why there is no field.
        <VisuallyHidden>{`${label}: ${channelWord(descriptor.channel)} has no field`}</VisuallyHidden>
    );
}

/** ValueField's props, with its defaults filled in. */
type KindFieldProps = Readonly<ValueFieldProps & { mixed: boolean; waiting: boolean; compact: boolean }>;

/**
 * A color: a chit for a row of a list, else a field.
 * @param props - ValueField's props
 * @returns The field
 */
function ColorValueField(props: KindFieldProps): React.JSX.Element {
    const { label, value, shown, mixed, waiting, compact, swatches, onChange } = props;
    const hex = hexOf(value) ?? undefined;
    // A waiting line names no color: nothing it would draw is chosen yet.
    const inForce = hex ?? (waiting ? null : hexOf(shown));
    const { session } = useWorkspace();
    return (
        <CompactColorInput
            palettes={colorPalettes(session)}
            variant={compact ? "chip" : "field"}
            aria-label={label}
            // A row's chip is named by the color it paints, in words, never "not set, #009E73";
            // a field's box says the word beside its hex.
            valueText={!mixed && inForce !== null ? colorName(inForce) : undefined}
            width={compact ? undefined : "100%"}
            color={mixed ? undefined : hex}
            defaultColor={hexOf(shown) ?? "#999999"}
            mixed={mixed}
            // Waiting: an empty swatch and an empty box, never a color nobody chose (Enter on it
            // would write it). `shown` is only where the picker opens.
            emptySwatch={waiting && !mixed}
            emptyText={waiting && !mixed ? "" : undefined}
            // Rule 8: a color's line never carries its opacity; the opacity is a line of its own.
            showOpacity={false}
            showReset={false}
            swatches={swatches}
            onChangeEnd={(next) => {
                if (next !== undefined) {
                    onChange(next.toUpperCase());
                }
            }}
        />
    );
}

/**
 * A number, Figma's number input: inside {@link ScrubSlots}, its slot at the left scrubs (its name's initial);
 * the arrow keys step; an opacity reads and types as a percent, as the property row does.
 * @param props - ValueField's props
 * @returns The field
 */
function NumberValueField(props: KindFieldProps): React.JSX.Element {
    const { descriptor, label, value, shown, mixed, compact, onChange } = props;
    const scale = isPercent(descriptor) ? 100 : 1;
    const toShown = (n: unknown): number | undefined =>
        typeof n === "number" ? Math.round(n * scale * 100) / 100 : undefined;
    const { min, max } = descriptor;
    const scrub = React.useContext(ScrubSlots);
    return (
        <ComboInput
            label={label}
            width={compact ? 64 : "100%"}
            numeric
            options={[]}
            glyph={scrub ? scrubLetter(label) : undefined}
            value={mixed ? "" : (toShown(value) ?? toShown(shown) ?? "")}
            mixed={mixed}
            suffix={scale === 100 ? "%" : undefined}
            min={min === undefined ? undefined : min * scale}
            max={max === undefined ? undefined : max * scale}
            step={scale === 1 && max !== undefined && max <= 1 ? 0.1 : 1}
            onChange={(next) => {
                if (typeof next === "number") {
                    onChange(next / scale);
                }
            }}
        />
    );
}

/**
 * A value as a choice's id.
 * @param v - the value.
 * @returns its id, or undefined when it is no choice.
 */
function choiceText(v: unknown): string | undefined {
    return typeof v === "string" || typeof v === "boolean" ? String(v) : undefined;
}

/**
 * A choice's accessible name. The value is in the name whether set or not, as the field shows it:
 * "Node shape, Cube"; an unset one is the default the field draws in italics: "Node shape, default
 * Icosphere".
 * @param label - the field's name.
 * @param mixed - whether the things it stands for disagree.
 * @param unsetDefault - the default in force, in words, when nothing is set here.
 * @param chosen - the choice set here, in words.
 * @returns the name.
 */
function choiceName(
    label: string,
    mixed: boolean,
    unsetDefault: string | undefined,
    chosen: string | undefined,
): string {
    if (mixed) {
        return `${label}, mixed`;
    }
    if (unsetDefault !== undefined) {
        return `${label}, default ${unsetDefault}`;
    }
    return chosen === undefined ? label : `${label}, ${chosen}`;
}

/**
 * A choice, with the catalog's picture for each choice in the open list and for the one drawn now.
 * @param props - ValueField's props
 * @returns The field
 */
function ChoiceValueField(props: KindFieldProps): React.JSX.Element {
    const {
        descriptor,
        label,
        value,
        shown,
        mixed,
        extraChoices = [],
        onChange,
        model,
        listbox,
        sections,
        counts,
    } = props;
    const hint = React.useContext(FieldHint);
    if (listbox !== undefined && descriptor.accepts === "enum" && model === undefined) {
        return (
            <ValueListbox
                session={listbox}
                descriptor={descriptor}
                label={label}
                value={mixed ? undefined : value}
                shown={shown}
                mixed={mixed}
                extraChoices={extraChoices}
                sections={sections}
                counts={counts}
                onPick={onChange}
            />
        );
    }
    const boolean = descriptor.accepts === "boolean";
    const options = choiceOptions(descriptor, value);
    // Nothing set here: the value shown is the one in force by default, and is read as that.
    const inForce = options.find((option) => option.value === choiceText(shown))?.label;
    const unset = value === undefined && !mixed && inForce !== undefined;
    const chosen = options.find((option) => option.value === choiceText(value))?.label;
    const glyphs =
        GLYPH_TABLES[descriptor.channel] === undefined
            ? undefined
            : Object.fromEntries([
                  ...options.map((o): [string, React.ReactNode] => [
                      o.value,
                      <CatalogGlyph key={o.value} channel={descriptor.channel} value={o.value} />,
                  ]),
                  ...extraChoices.map((o): [string, React.ReactNode] => [
                      o.value,
                      o.picture === undefined ? (
                          (o.glyph ?? null)
                      ) : (
                          <img src={o.picture} alt="" aria-hidden width={14} height={14} style={{ borderRadius: 3 }} />
                      ),
                  ]),
              ]);
    const pictured = glyphs === undefined || mixed ? undefined : (choiceText(value) ?? choiceText(shown));
    let glyph: React.ReactNode =
        pictured === undefined ? undefined : <CatalogGlyph channel={descriptor.channel} value={pictured} />;
    let placeholder = unset ? inForce : undefined;
    let name = choiceName(label, mixed, unset ? inForce : undefined, chosen);
    if (model !== undefined) {
        // A model is no built-in shape: the list checks none, and the field shows the model's name
        // where a value would be (compact-mantine's select shows only its own choices, so it is the
        // placeholder until it can show another value, issue #6233).
        glyph = <ModelGlyph thumbnail={model.thumbnail} />;
        placeholder = model.name;
        name = `${label}, ${model.name}`;
    }
    return (
        <PanelField
            // A name cut short in half a line (rule 8, "Icos...") reads whole in its tooltip.
            title={hint ?? (mixed ? undefined : (model?.name ?? chosen ?? inForce))}
            label={name}
            kind="select"
            width="fill"
            data={[
                ...options.map((o) => ({ value: o.value, label: o.label })),
                ...extraChoices.map((o) => ({ value: o.value, label: o.label, disabled: o.disabled })),
            ]}
            // Unset, the field holds nothing and shows the default in force as its placeholder,
            // so the open list checks no choice as if it were set.
            value={mixed || model !== undefined ? null : (choiceText(value) ?? null)}
            placeholder={placeholder}
            mixed={mixed}
            optionGlyphs={glyphs}
            glyph={glyph}
            onChange={(next) => {
                onChange(boolean ? next === "true" : String(next));
            }}
        />
    );
}

/** What an unset text field with no default reads in Style panel v2. */
const NONE = "None";

/**
 * Typed words, written on Enter or blur. The words typed and not yet written are kept in the
 * workspace store, by property and field name, so a reload puts them back in the field.
 * @param props - ValueField's props
 * @returns The field
 */
function TextValueField(props: KindFieldProps): React.JSX.Element {
    const { descriptor, label, value, shown, mixed, onChange } = props;
    const { session } = useWorkspace();
    const words = typeof value === "string" ? value : "";
    let placeholder = typeof shown === "string" ? shown : "";
    if (mixed) {
        placeholder = "Mixed";
    }
    // Style panel v2 (owner's input rules: every input has a value): unset, the field holds the words drawn there
    // ("+"), or "None" where none are, as its value; left so, nothing is written.
    const unsetWords =
        session !== null && stylePanelV2On(session) && !mixed && words === "" ? placeholder || NONE : undefined;
    const typed = useTypedWords(`field:${descriptor.channel}:${label}`, words, (next) => {
        if (next !== unsetWords) {
            onChange(next);
        }
    });
    const start = typed.kept ?? unsetWords ?? (mixed ? "" : words);
    return (
        <PanelField
            // Keyed by the value, so Undo or another edit shows the new words.
            key={mixed ? "mixed-field" : words}
            kind="text"
            width="fill"
            title={React.useContext(FieldHint)}
            label={label}
            // on reload: fresh: derived: the kept words typed, else the written value
            defaultValue={start}
            placeholder={unsetWords === undefined ? placeholder : undefined}
            onChange={typed.onWords}
            onFocus={(event) => {
                // Typing replaces the words an unset field shows.
                if (unsetWords !== undefined) {
                    event.currentTarget.select();
                }
            }}
            onBlur={(event) => {
                typed.commit(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
                if (event.key === "Enter") {
                    event.currentTarget.blur();
                }
            }}
        />
    );
}

/**
 * The Model line (`node.model`): the model's name, never its asset id; the Shape field picks it.
 * @param props - Component props
 * @param props.label - its accessible name
 * @param props.value - what the line names
 * @returns The field
 */
export function ModelNameField({ label, value }: Readonly<{ label: string; value: unknown }>): React.JSX.Element {
    const { session } = useWorkspace();
    const ref = typeof value === "string" ? value : "";
    const name = session === null || ref === "" ? ref : modelName(session, ref);
    return <PanelField kind="text" width="fill" label={label} value={name} title={ref} readOnly />;
}

/**
 * A model picked from the Models gallery (a group's model in a by-data list): a button naming the model, or "None",
 * opening the gallery beside it.
 * @param props - Component props
 * @param props.label - its accessible name
 * @param props.value - what it names
 * @param props.onChange - writes the picked model
 * @returns The field
 */
function ModelPickField({
    label,
    value,
    onChange,
}: Readonly<{ label: string; value: unknown; onChange: (value: string) => void }>): React.JSX.Element {
    const { session } = useWorkspace();
    // on reload: fresh: pointer: a pop-over held open by its control
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLButtonElement>(null);
    const ref = typeof value === "string" ? value : undefined;
    let name = ref ?? "None";
    if (ref !== undefined && session !== null) {
        name = modelName(session, ref);
    }
    return (
        <>
            <ValueButton
                ref={box}
                label={label}
                words={name}
                opens="dialog"
                expanded={open}
                onClick={() => {
                    setOpen(true);
                }}
            />
            {open ? (
                <ModelsPopover
                    opened
                    anchor={box}
                    current={ref}
                    onPick={(picked) => {
                        setOpen(false);
                        onChange(picked);
                    }}
                    onClose={() => {
                        setOpen(false);
                    }}
                />
            ) : null}
        </>
    );
}

/**
 * The Shape field holding a model: its name, and its picture drawn by graphty-element.
 * @param props - Component props
 * @param props.descriptor - the Shape property
 * @param props.label - the field's name
 * @param props.model - what the layer's `node.model` names
 * @param props.style - the layer's color and model settings, so the picture is drawn as its nodes are
 * @param props.name - the model's name
 * @param props.extraChoices - the list's Model... entry
 * @param props.onChange - a choice from the list
 * @returns The field
 */
export function ModelValueField({
    descriptor,
    label,
    model,
    style,
    name,
    extraChoices,
    onChange,
}: Readonly<{
    descriptor: ChannelDescriptor;
    label: string;
    model: string;
    style?: Readonly<Partial<Record<Channel, ChannelValue>>>;
    name: string;
    extraChoices: React.ComponentProps<typeof ValueField>["extraChoices"];
    onChange: (value: ChannelValue) => void;
}>): React.JSX.Element {
    const thumbnail = useModelPicture(model, 16, style);
    return (
        <ValueField
            descriptor={descriptor}
            label={label}
            value={undefined}
            shown={undefined}
            model={{ name, ...(thumbnail === undefined ? {} : { thumbnail }) }}
            extraChoices={extraChoices}
            onChange={onChange}
        />
    );
}
