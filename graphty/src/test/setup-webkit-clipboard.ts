/**
 * The reader who tapped Safari's Paste, for the WebKit bad-input project (vitest.config.ts,
 * badInputWebkitProject): Playwright's WebKit refuses every `navigator.clipboard.readText()`
 * whatever permission the page has, so here a read answers with the text the page last wrote,
 * as Safari does once the reader taps Paste. Writes still go to the real clipboard.
 */

let written = "";
const { clipboard } = navigator;
const writeText = clipboard.writeText.bind(clipboard);

clipboard.writeText = async (text: string): Promise<void> => {
    await writeText(text);
    written = text;
};
clipboard.readText = (): Promise<string> => Promise.resolve(written);
