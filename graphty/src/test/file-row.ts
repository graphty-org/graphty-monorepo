/**
 * Drops a file on an address row (a `FileSource` drawn as a row: an address field with an upload
 * button) the way a reader does, checking on the way that the row says it takes a drop (owner,
 * 2026-11-15: "our upload component doesn't make it clear that it could be a drop target too"): at
 * rest its placeholder names a drop, and while a file is held over it, it says what the drop does.
 */
import { assert } from "vitest";

import { dragFileOver, dropFileOn, moveFileOver } from "./real-pointer";
import { waitFor } from "./test-utils";

/**
 * Drags a file from outside the window over a row's address field, checks the row's words, then
 * lets go of it there.
 * @param field - the row's address field.
 * @param file - the file's path on disk.
 * @param whileHeld - more checks of what the page shows while the file is held over the row.
 * @returns the words the row showed while the file was held over it.
 */
export async function dropOnFileRow(field: HTMLInputElement, file: string, whileHeld?: () => void): Promise<string> {
    const row = field.closest(".cm-file-source");
    assert.isNotNull(row, "the field is in a file source");
    assert.strictEqual(row?.getAttribute("data-variant"), "row", "drawn as a row");
    assert.match(field.placeholder, /drop/i, "at rest, the placeholder says a file may be dropped");
    // A reader aims at the field where it is drawn. A row that just appeared can grow the popover
    // around it, which is placed again a frame or more later, so the box read before that is
    // somewhere else, and the one dragEnter sent there never reaches the row (#10954, on one core).
    await waitFor(() => {
        const box = field.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        assert.strictEqual(hit, field, "the field is what is drawn at its middle");
    });
    await dragFileOver(field, file);
    // The popover around a row that just appeared can still be placed again after that (it grew),
    // moving the field out from under the file (#11086: 18 px up, so the drag left the field for
    // the row below). A reader follows the field; so does the drag, to where it is drawn now.
    const cue = await waitFor(async () => {
        const found = row?.querySelector<HTMLElement>(".cm-file-drop-cue");
        if (found === null || found === undefined) {
            await moveFileOver(field, file);
        }
        assert.isNotNull(found, "a file held over the row shows what a drop does");
        return found;
    });
    const box = cue.getBoundingClientRect();
    assert.isAbove(box.width * box.height, 0, "the drop cue is drawn");
    const words = cue.textContent.trim();
    assert.match(words, /drop/i);
    whileHeld?.();
    await dropFileOn(field, file);
    return words;
}
