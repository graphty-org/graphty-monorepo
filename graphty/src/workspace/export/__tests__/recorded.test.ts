/**
 * The notice a finished recording closes its dialog with: the file named in the format the browser
 * recorded, and the frames dropped when there were any.
 */

import { assert, describe, it } from "vitest";

import { recorded } from "../outputHooks";

/**
 * The notice and file a finished recording reports.
 * @param format - the format the browser recorded in.
 * @param framesDropped - the frames it dropped.
 * @returns the notice's words and the file.
 */
function notice(format: string, framesDropped: number): { message: string; file?: string } {
    let said: { message: string; file?: string } = { message: "" };
    recorded("Tour 1.webm", { format, framesDropped }, (message, file) => {
        said = { message, file };
    });
    return said;
}

describe("a finished recording's notice", () => {
    it("names the file in the format recorded", () => {
        assert.deepEqual(notice("mp4", 0), { message: "Exported Tour 1.mp4", file: "Tour 1.mp4" });
    });

    it("says how many frames were dropped", () => {
        assert.deepEqual(notice("webm", 12), {
            message: "Exported Tour 1.webm, 12 frames dropped",
            file: "Tour 1.webm",
        });
    });
});
