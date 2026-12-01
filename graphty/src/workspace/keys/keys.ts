/**
 * The workspace's keys: how a command's key string ("Shift+Mod+Z", "?", "G") is read, shown and
 * matched against a key press.
 *
 * Rules (tier1-design.md sections 2.3 and 2.12):
 * - graphty-element owns its camera keys on a focused canvas (`CANVAS_KEY_DESCRIPTORS`: W A S D
 *   Q E, the arrows, = + - _), so no app key uses them unmodified, and no app key uses an arrow without Mod or Alt (Shift+Arrow walks nodes).
 * - A character key with no Mod and no Alt is a single-key shortcut, which the reader can switch
 *   off (WCAG 2.1.4).
 * - While the reader types in a field, only Mod keys fire, and never the field's own editing keys
 *   (Mod+A, copy, cut, paste). Undo and Redo are the field's only while it holds an edit of its
 *   own; a field with none (focus just put there, or its edit committed) hands them to the app,
 *   as Figma does, so Undo right after a Clear undoes the Clear.
 */

import { CANVAS_KEY_DESCRIPTORS } from "@graphty/graphty-element/catalog";
import type React from "react";

/** A key string split into its parts. */
interface KeyCombo {
    readonly mod: boolean;
    readonly shift: boolean;
    readonly alt: boolean;
    /** The key itself, lowercase for a letter: "z", "?", "/", "enter", "f2". */
    readonly key: string;
}

/** Keys the element owns on a focused canvas when pressed with no modifier: its camera keys. */
const ELEMENT_KEYS = new Set(CANVAS_KEY_DESCRIPTORS.flatMap((entry) => entry.keys).filter((key) => key.length === 1));
const ARROWS = new Set(["arrowup", "arrowdown", "arrowleft", "arrowright"]);

/**
 * Splits a key string.
 * @param combo - such as "Shift+Mod+S", "?" or "Escape".
 * @returns its parts.
 */
export function parseKey(combo: string): KeyCombo {
    const parts = combo.split("+");
    const key = parts.pop()?.toLowerCase() ?? "";
    const mods = new Set(parts.map((part) => part.toLowerCase()));
    return { mod: mods.has("mod"), shift: mods.has("shift"), alt: mods.has("alt"), key };
}

/**
 * Whether a key string is a single-key shortcut: one character, no Mod, no Alt.
 * @param combo - the key string.
 * @returns true for "G", "?", "Shift+A"; false for "Escape", "F2", "Mod+S".
 */
export function isSingleKey(combo: string): boolean {
    const { mod, alt, key } = parseKey(combo);
    return !mod && !alt && key.length === 1;
}

/** A field's own editing keys, which stay the field's while the reader types. */
const FIELD_KEYS = new Set(["z", "y", "a", "c", "v", "x"]);

/** The editing keys a field gives up while it holds no edit of its own: Undo and Redo. */
const HISTORY_KEYS = new Set(["z", "y"]);

/**
 * Whether a key string may fire while the reader types in a field.
 * @param combo - the key string.
 * @param pendingEdit - whether the field holds an edit of its own (`hasPendingEdit`).
 * @returns true for "Mod+S", "F6", and for "Mod+Z" in a field with no edit; false for "G", "Escape",
 *   "Mod+A", and "Mod+Z" in a field being edited.
 */
export function firesWhileTyping(combo: string, pendingEdit = true): boolean {
    const { mod, key } = parseKey(combo);
    // F6 moves between panels from anywhere, a field included, as in a desktop application.
    if (key === "f6") {
        return true;
    }
    return mod && (!FIELD_KEYS.has(key) || (!pendingEdit && HISTORY_KEYS.has(key)));
}

/** The fields the reader has typed into since focusing them or dropping the typing (Escape). */
const edited = new WeakSet<EventTarget>();

/**
 * Starts telling which fields hold an edit of their own: typing marks a field; focusing it and
 * Escape in it (the field drops its typing) unmark it. Enter does not: the typing is still the
 * field's to undo after Enter ran it (a find, a value), so Control+Z there takes back the typing,
 * never an app step the reader did not see.
 * @returns the function that stops it.
 */
export function trackPendingEdits(): () => void {
    const mark = (event: Event): void => {
        if (event.target !== null) {
            edited.add(event.target);
        }
    };
    const unmark = (event: Event): void => {
        if (event.target !== null) {
            edited.delete(event.target);
        }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key === "Escape") {
            unmark(event);
        }
    };
    const listeners = [
        ["input", mark],
        ["focusin", unmark],
        ["keydown", onKeyDown],
    ] as const;
    for (const [type, listener] of listeners) {
        document.addEventListener(type, listener as EventListener, true);
    }
    return () => {
        for (const [type, listener] of listeners) {
            document.removeEventListener(type, listener as EventListener, true);
        }
    };
}

/**
 * Whether a field holds an edit of its own, which its own Undo should take back first.
 * @param target - the key press's target.
 * @returns true when the reader typed into it since focusing it or pressing Escape in it, and it
 *   does not mark itself as holding its committed value (`data-committed`, as compact-mantine's
 *   color box does after Enter rewrites its text, which leaves the box no undo of its own).
 */
export function hasPendingEdit(target: EventTarget | null): boolean {
    return target !== null && edited.has(target) && !(target instanceof HTMLElement && "committed" in target.dataset);
}

/**
 * Throws when a key belongs to graphty-element on a focused canvas.
 * @param combo - the key string.
 * @param commandId - the command that asked for it, for the message.
 */
export function assertAppKey(combo: string, commandId: string): void {
    const { mod, shift, alt, key } = parseKey(combo);
    const elementOwned = (!mod && !alt && !shift && ELEMENT_KEYS.has(key)) || (!mod && !alt && ARROWS.has(key));
    if (elementOwned) {
        throw new Error(`Key "${combo}" of "${commandId}" belongs to graphty-element on a focused canvas`);
    }
}

/**
 * Whether this platform's Mod is Cmd.
 * @returns true on a Mac, iPhone or iPad.
 */
export function isMac(): boolean {
    return /Mac|iPhone|iPad/.test(navigator.userAgent);
}

/**
 * The key string as the reader reads it: "Mod" becomes "Ctrl" or "Cmd".
 * @param combo - the key string.
 * @returns such as "Shift+Ctrl+Z".
 */
export function formatKey(combo: string): string {
    const mod = isMac() ? "Cmd" : "Ctrl";
    return combo
        .split("+")
        .map((part) => DRAWN_KEYS[part] ?? (part === "Mod" ? mod : part))
        .join("+");
}

/** Keys drawn shorter than their names, so a menu's "Delete" never reads "Delete Delete". */
const DRAWN_KEYS: Readonly<Record<string, string>> = { Delete: "Del", Escape: "Esc" };

/**
 * The key string in ARIA's spelling, for `aria-keyshortcuts`: "Mod" becomes "Meta" or "Control".
 * @param combo - the key string.
 * @returns such as "Shift+Control+Z".
 */
export function ariaKey(combo: string): string {
    const mod = isMac() ? "Meta" : "Control";
    return combo
        .split("+")
        .map((part) => (part === "Mod" ? mod : part))
        .join("+");
}

/** The parts of a key press `matchesKey` reads. */
type KeyPress = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">;

/**
 * Whether a key press is this key string. A punctuation key such as "?" matches whatever Shift
 * it took to type it; a letter's Shift must match. A punctuation key with no Mod and no Alt also
 * matches when it arrives with Ctrl and Alt together: AltGr, which some keyboards need to type
 * "[" or "]".
 * @param event - the key press.
 * @param combo - the key string.
 * @returns true when they match.
 */
export function matchesKey(event: KeyPress, combo: string): boolean {
    const want = parseKey(combo);
    const mac = isMac();
    const mod = mac ? event.metaKey : event.ctrlKey;
    const otherMod = mac ? event.ctrlKey : event.metaKey;
    // The space bar reports a space, and a key string names it Space.
    const key = event.key === " " ? "space" : event.key.toLowerCase();
    const letterOrNamed = /^[a-z0-9]$/.test(want.key) || want.key.length > 1;
    const altGr = !letterOrNamed && !want.mod && !want.alt && event.ctrlKey && event.altKey && !event.metaKey;
    if (key !== want.key || (!altGr && (mod !== want.mod || otherMod || event.altKey !== want.alt))) {
        return false;
    }
    return letterOrNamed ? event.shiftKey === want.shift : true;
}

/** Input types that take no typing: a key pressed on one is the app's, as on a button. */
const UNTYPED_INPUTS = new Set(["checkbox", "radio", "button", "submit", "reset", "color", "file", "image"]);

/**
 * Whether a key press lands in something the reader types into.
 * @param target - the event's target.
 * @returns true for a text input, textarea, select or editable element; false for a checkbox,
 * a radio or a button-like input, so Ctrl+Z on a ticked checkbox still undoes.
 */
export function isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) {
        return false;
    }
    if (target instanceof HTMLInputElement) {
        return !UNTYPED_INPUTS.has(target.type);
    }
    return target.isContentEditable || ["TEXTAREA", "SELECT"].includes(target.tagName);
}

/**
 * Whether an Escape is still the panel's to act on: not used up by an inner control (a list
 * field that closed its open list), and not pressed in a field whose list is still open. Escape
 * closes the innermost thing first, so a panel's own Escape (step back, close) waits for these.
 * @param event - the keydown that reached the panel.
 * @returns true for an Escape no inner control took.
 */
export function isPanelEscape(event: Pick<KeyboardEvent, "key" | "defaultPrevented" | "target">): boolean {
    if (event.key !== "Escape" || event.defaultPrevented) {
        return false;
    }
    // A combobox field marks its open list with data-expanded (Mantine's Select, Autocomplete).
    return !(event.target instanceof Element && "expanded" in (event.target as HTMLElement).dataset);
}

/**
 * Whether a key types a character (no Ctrl, Cmd or Alt; not Space, which presses the field).
 * @param event - the key.
 * @returns true when it types.
 */
export function printable(event: React.KeyboardEvent): boolean {
    return (
        event.key.length === 1 &&
        event.key !== " " &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.nativeEvent.isComposing
    );
}

/** How a canvas key is printed on its key cap, where its own name would not read. */
const CANVAS_KEY_CAPS: Readonly<Record<string, string>> = {
    arrowup: "Up",
    arrowdown: "Down",
    arrowleft: "Left",
    arrowright: "Right",
};

/**
 * A key graphty-element's canvas answers (`CANVAS_KEY_DESCRIPTORS`, `KeyboardEvent.key` in lower
 * case) as its key cap reads: "W", "+", "Left".
 * @param key - the key.
 * @returns the key cap.
 */
export function canvasKeyCap(key: string): string {
    return CANVAS_KEY_CAPS[key] ?? key.toUpperCase();
}
