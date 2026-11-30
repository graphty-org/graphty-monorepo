import type { AlgorithmDescriptor, OptionDescriptor } from "@graphty/graphty-element/catalog";
import type { GraphSession } from "@graphty/graphty-element/session";
import React from "react";

import { OptionsForm } from "../options/OptionsForm";
import { optionWords } from "./words";

/**
 * An algorithm's options as the shared options form draws them, flat (its "..." holds the rest).
 * @param props - Component props
 * @param props.session - The graph session
 * @param props.descriptor - The algorithm
 * @param props.options - The options to draw
 * @param props.values - The values set so far
 * @param props.onValues - Takes the values with one changed
 * @returns The fields
 */
export function AlgorithmOptions({
    session,
    descriptor,
    options,
    values,
    onValues,
}: Readonly<{
    session: GraphSession;
    descriptor: AlgorithmDescriptor;
    options: readonly OptionDescriptor[];
    values: Record<string, unknown>;
    onValues: (values: Record<string, unknown>) => void;
}>): React.JSX.Element {
    return (
        <OptionsForm
            session={session}
            options={options}
            values={values}
            flat
            words={(option) => optionWords(descriptor.key, option)}
            weightReads={descriptor.weightMeaning ?? null}
            algorithm={descriptor.key}
            onChange={(name, value) => {
                onValues({ ...values, [name]: value });
            }}
        />
    );
}
