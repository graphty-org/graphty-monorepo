/**
 * Drops a file on an address row (a `FileSource` drawn as a row: an address field with an upload
 * button) the way a reader does, checking on the way that the row says it takes a drop (owner,
 * 2026-11-15: "our upload component doesn't make it clear that it could be a drop target too"): at
 * rest its placeholder names a drop, and while a file is held over it, it says what the drop does.
 */
import { assert } from "vitest";

import { dragFileOver, dropFileOn } from "./real-pointer";
import { waitFor } from "./test-utils";

/**
 * Drags a file from outside the window over a row's address field, checks the row's words, then
 * lets go of it there.
 * @param field - the row's address field.
 * @param file - the file's path on disk.
 * @returns the words the row showed while the file was held over it.
 */
export async function dropOnFileRow(field: HTMLInputElement, file: string): Promise<string> {
    const row = field.closest(".cm-file-source");
    assert.isNotNull(row, "the field is in a file source");
    assert.strictEqual(row?.getAttribute("data-variant"), "row", "drawn as a row");
    assert.match(field.placeholder, /drop/i, "at rest, the placeholder says a file may be dropped");
    await dragFileOver(field, file);
    const cue = await waitFor(() => {
        const found = row?.querySelector<HTMLElement>(".cm-file-drop-cue");
        assert.isNotNull(found, "a file held over the row shows what a drop does");
        return found;
    });
    const box = cue.getBoundingClientRect();
    assert.isAbove(box.width * box.height, 0, "the drop cue is drawn");
    const words = cue.textContent.trim();
    assert.match(words, /drop/i);
    await dropFileOn(field, file);
    return words;
}
