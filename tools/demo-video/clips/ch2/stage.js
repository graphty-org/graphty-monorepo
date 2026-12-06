// Chapter 2's shared setup (a .js file, so record.mjs does not take it for a clip).

/**
 * Mode 2D, laid out and fitted.
 * @param h - the hand
 */
export async function stage(h) {
    const { page } = h;
    await h.app.mode("2D");
    await h.app.settled(); // the 2D drawing settles
    await h.app.camera("Fit");
    await h.app.settled();
    // one wheel notch out, so the lowest node clears the canvas toolbar
    await page.mouse.move(990, 520);
    await page.mouse.wheel(0, 100);
    await h.app.settled();
}

// nodeBox and analyze are round 2's (analyze here is runAnalysis: it does not wait for a settle)
export { nodeBox, runAnalysis as analyze } from "../r2-1-fraud-ring/bank.js";
