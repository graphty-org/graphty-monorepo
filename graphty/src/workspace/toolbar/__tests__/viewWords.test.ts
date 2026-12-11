/**
 * The words for why a camera view, a saved view or a tour cannot be used now, from the coded
 * problems graphty-element's `viewProblem` and `planTour` return, and the drawing-mode lists in them.
 */
import type { CodedFact } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";

import { lengthWords, modeListWords, stopProblemWords, tourProblemWords, viewProblemWords } from "../viewWords";

/**
 * A coded problem.
 * @param code - its code.
 * @param params - its facts.
 * @returns the problem.
 */
const problem = (code: string, params: Record<string, unknown> = {}): CodedFact => ({ code, params }) as CodedFact;

describe("a view's problem in words", () => {
    it("says which mode a view needs, as a saved camera or as a camera view", () => {
        assert.strictEqual(viewProblemWords(problem("E_UNSUPPORTED", { reason: "xr", mode: "vr" })), "Not in VR");
        assert.strictEqual(viewProblemWords(problem("E_UNSUPPORTED", { reason: "xr" })), "Not in VR or AR");
        const mode = problem("E_UNSUPPORTED", { reason: "mode", modes: ["2d", "3d"] });
        assert.strictEqual(viewProblemWords(mode), "2D or 3D only");
        assert.strictEqual(viewProblemWords(mode, true), "Saved in 2D or 3D");
        assert.strictEqual(viewProblemWords(problem("E_UNSUPPORTED", { reason: "mode", modes: "3d" })), " only");
        assert.strictEqual(viewProblemWords(problem("E_UNSUPPORTED", { reason: "mode", modes: ["4d"] })), "4d only");
    });

    it("words each refusal, and a code it has no words for by its code", () => {
        assert.isNull(viewProblemWords(null));
        assert.strictEqual(viewProblemWords(problem("E_UNKNOWN_CAMERA")), "Camera not found");
        assert.strictEqual(viewProblemWords(problem("E_PROTECTED")), "Reserved name");
        assert.strictEqual(viewProblemWords(problem("E_BAD_COMMAND", { reason: "no-stops" })), "No stops");
        assert.strictEqual(viewProblemWords(problem("E_BAD_COMMAND", { reason: "name-taken" })), "Name in use");
        assert.strictEqual(viewProblemWords(problem("E_BAD_COMMAND")), "No name");
        assert.strictEqual(viewProblemWords(problem("E_BAD_COMMAND", { missing: "t1" })), "Tour not found");
        assert.strictEqual(viewProblemWords(problem("E_OPTION_RANGE")), "A time is not valid");
        assert.strictEqual(
            viewProblemWords(problem("E_UNSUPPORTED", { reason: "other" })),
            "Not available (E_UNSUPPORTED)",
        );
    });

    it("lists modes with the joining word", () => {
        assert.strictEqual(modeListWords([]), "");
        assert.strictEqual(modeListWords(["ar"]), "AR");
        assert.strictEqual(modeListWords(["2d", "3d", "vr"]), "2D, 3D and VR");
    });
});

describe("a tour's problem in words", () => {
    it("says the tour's own problem first, else its first broken stop, else nothing", () => {
        const none = { problem: null, stops: [{ problem: null }] };
        assert.isNull(tourProblemWords(none, null));
        assert.strictEqual(
            tourProblemWords({ problem: problem("E_BAD_COMMAND", { reason: "no-stops" }), stops: [] }, null),
            "No stops",
        );
        const broken = {
            problem: null,
            stops: [
                { problem: null },
                { problem: problem("E_UNSUPPORTED", { reason: "mode", modes: ["3d"], name: "Overview" }) },
            ],
        };
        assert.strictEqual(tourProblemWords(broken, null), "Stop 2: 3D only");
        assert.strictEqual(stopProblemWords(problem("E_UNKNOWN_CAMERA", { name: 7 }), null), "Camera not found");
        assert.strictEqual(lengthWords(65_400), "1:05");
    });
});
