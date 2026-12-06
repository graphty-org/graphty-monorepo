/**
 * @file The camera keys heard on a root around the canvas (`cameraKeysRoot`), so they keep
 * working after a click moves focus to a control beside it (issue #10377).
 */

/** Where the camera keys are also listened for: a document, an element, a shadow root, the window. */
export type CameraKeysRoot = Pick<EventTarget, "addEventListener" | "removeEventListener">;

/** Roles of controls that take letter or arrow keys for themselves. */
const KEY_ROLES: ReadonlySet<string> = new Set([
    "combobox",
    "grid",
    "listbox",
    "menu",
    "menubar",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "option",
    "radio",
    "radiogroup",
    "searchbox",
    "slider",
    "spinbutton",
    "tab",
    "tablist",
    "textbox",
    "tree",
    "treegrid",
    "treeitem",
]);

/** Input types that take no letter or arrow keys, so a camera key pressed on one moves the camera. */
const KEYLESS_INPUTS: ReadonlySet<string> = new Set(["button", "checkbox", "reset", "submit"]);

/**
 * Whether a node on a key press's path takes the camera keys for itself: a text field, a list, a
 * menu, a slider, a tab list, a tree, a grid, editable text, or anything inside a modal dialog.
 * @param node - One node of the press's composed path.
 * @returns True when it does.
 */
function takesKeys(node: EventTarget): boolean {
    const element = node as Partial<HTMLElement> & { type?: unknown };
    // The window, the document and a shadow root take no keys.
    if (typeof element.getAttribute !== "function") {
        return false;
    }
    const tag = element.tagName;
    if (element.isContentEditable === true || tag === "TEXTAREA" || tag === "SELECT") {
        return true;
    }
    if (tag === "INPUT" && !KEYLESS_INPUTS.has(String(element.type))) {
        return true;
    }
    const role = element.getAttribute("role");
    return (role !== null && KEY_ROLES.has(role)) || element.getAttribute("aria-modal") === "true";
}

/**
 * Listen for the camera keys on `root` as well as on the canvas. A press is left alone when it
 * was already handled (`defaultPrevented`), is made while an input method composes, reached the
 * canvas (the canvas answered it already), or was made in a control that takes the keys itself.
 * Every key release is passed on, so a key held never stays held.
 * @param root - Where to listen.
 * @param canvas - The canvas, which answers its own presses.
 * @param down - The controller's key press handler.
 * @param up - The controller's key release handler.
 * @param release - Lets go of every key held, when focus moves or leaves the window.
 * @returns A function that stops listening.
 */
function listenForCameraKeys(
    root: CameraKeysRoot,
    canvas: HTMLCanvasElement,
    down: (event: KeyboardEvent) => void,
    up: (event: KeyboardEvent) => void,
    release: () => void,
): () => void {
    const onDown = (pressed: Event): void => {
        const event = pressed as KeyboardEvent;
        const path = event.composedPath();
        if (
            event.defaultPrevented ||
            event.isComposing ||
            path.includes(canvas) ||
            path.some((node) => takesKeys(node))
        ) {
            return;
        }
        down(event);
    };
    const onUp = (released: Event): void => {
        up(released as KeyboardEvent);
    };
    root.addEventListener("keydown", onDown);
    root.addEventListener("keyup", onUp);
    // A key released after focus moved on, or left the window, never sends its keyup here.
    root.addEventListener("focusout", release);
    return () => {
        root.removeEventListener("keydown", onDown);
        root.removeEventListener("keyup", onUp);
        root.removeEventListener("focusout", release);
    };
}

/**
 * A camera controller's keys: heard on its canvas while it is enabled, and on a root around the canvas as well when
 * one is set (`cameraKeysRoot`). A key held is let go when the canvas loses focus or the page is hidden.
 */
export class CameraKeys {
    #root: CameraKeysRoot | null = null;
    #listening = false;
    /**
     * Stops listening on {@link CameraKeys.root}.
     * @returns Nothing.
     */
    #detachRoot = (): void => undefined;

    /**
     * The keys of a controller's canvas.
     * @param canvas - The controller's canvas.
     * @param down - The controller's key press handler.
     * @param up - The controller's key release handler.
     * @param release - Lets go of every key held.
     * @param wake - Asks the render loop for a frame, for a press heard off the canvas, which did not wake it.
     */
    constructor(
        private readonly canvas: HTMLCanvasElement,
        private readonly down: (event: KeyboardEvent) => void,
        private readonly up: (event: KeyboardEvent) => void,
        private readonly release: () => void,
        private readonly wake: () => void,
    ) {}

    /**
     * Where the camera keys are also heard besides the focused canvas, or null for the canvas only.
     * @returns The root.
     */
    get root(): CameraKeysRoot | null {
        return this.#root;
    }

    /**
     * Hear the camera keys on a root as well, or on the focused canvas only.
     * @param root - The root, or null.
     */
    set root(root: CameraKeysRoot | null) {
        this.#root = root;
        if (this.#listening) {
            this.#listenOnRoot();
        }
    }

    /** Start listening, on the canvas and the root. */
    attach(): void {
        const { canvas } = this;
        this.#listening = true;
        canvas.addEventListener("keydown", this.down);
        canvas.addEventListener("keyup", this.up);
        this.#listenOnRoot();
        canvas.addEventListener("blur", this.release);
        document.addEventListener("visibilitychange", this.release);
    }

    /** Stop listening, on the canvas and the root. */
    detach(): void {
        const { canvas } = this;
        this.#listening = false;
        canvas.removeEventListener("keydown", this.down);
        canvas.removeEventListener("keyup", this.up);
        this.#detachRoot();
        this.#detachRoot = () => undefined;
        canvas.removeEventListener("blur", this.release);
        document.removeEventListener("visibilitychange", this.release);
    }

    /** Listen on {@link CameraKeys.root} afresh, or stop listening when there is none. */
    #listenOnRoot(): void {
        this.#detachRoot();
        const root = this.#root;
        this.#detachRoot =
            root === null
                ? () => undefined
                : listenForCameraKeys(
                      root,
                      this.canvas,
                      (event) => {
                          this.down(event);
                          this.wake();
                      },
                      this.up,
                      this.release,
                  );
    }
}
