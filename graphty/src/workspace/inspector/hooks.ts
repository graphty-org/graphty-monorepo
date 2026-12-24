import { useEffect, useRef, useState } from "react";

/**
 * The value of an element read that answers with a promise (`selection.statistics()`,
 * `scope.count()`), read again whenever `key` changes; undefined until it first settles for
 * `subject`, and after a refusal.
 *
 * A read again for the same subject keeps showing the last value until the new one settles, so a
 * list does not vanish and come back (its rows unmounted under the reader's pointer) on every
 * change the element reports. A new subject shows nothing until its own read settles.
 * @param read - the read, or a function returning null when there is nothing to read.
 * @param key - what the read depends on, as one value.
 * @param subject - what the value is about (a group, a layer); defaults to `key`.
 * @returns the value, or undefined.
 */
export function useAsyncValue<T>(
    read: () => Promise<T> | null,
    key: string | number,
    subject: string | number = key,
): T | undefined {
    // on reload: fresh: read: read again from graphty-element
    const [settled, setSettled] = useState<{ readonly subject: string | number; readonly value: T | undefined }>();
    const latest = useRef(read);
    latest.current = read;
    const about = useRef(subject);
    about.current = subject;
    useEffect(() => {
        let live = true;
        const asked = about.current;
        const pending = latest.current();
        if (pending === null) {
            setSettled({ subject: asked, value: undefined });
        }
        pending?.then(
            (next) => {
                if (live) {
                    setSettled({ subject: asked, value: next });
                }
            },
            () => {
                if (live) {
                    setSettled({ subject: asked, value: undefined });
                }
            },
        );
        return () => {
            live = false;
        };
    }, [key]);
    return settled?.subject === subject ? settled.value : undefined;
}
