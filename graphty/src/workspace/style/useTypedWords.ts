import type React from "react";

import { useKeptEntry } from "../state/useKeptEntry";

/**
 * The words typed in a text field and not yet written, kept in the workspace store (`textDrafts`)
 * so a reload puts them back in the field, and the write that ends them.
 * @param keptAs - the key they are kept under.
 * @param words - the words the field writes to, which a commit of the same words leaves alone.
 * @param write - writes new words.
 * @returns the kept words (undefined: none), what keeps them as they are typed (from an input's change
 *     event, or from a field that hands its words), and what writes them (empty or unchanged words write
 *     nothing) and drops the kept ones.
 */
export function useTypedWords(
    keptAs: string,
    words: string,
    write: (words: string) => void,
): {
    readonly kept: string | undefined;
    readonly onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
    readonly onWords: (words: string | number) => void;
    readonly commit: (next: string) => void;
} {
    const [kept, keep] = useKeptEntry("textDrafts", keptAs);
    return {
        kept: kept?.words,
        onChange: (event) => {
            keep({ words: event.currentTarget.value });
        },
        onWords: (typed) => {
            keep({ words: String(typed) });
        },
        commit: (next) => {
            keep(undefined);
            if (next !== "" && next !== words) {
                write(next);
            }
        },
    };
}
