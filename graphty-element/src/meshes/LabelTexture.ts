import type { AbstractEngine, ICanvas, ICanvasRenderingContext, ISize } from "@babylonjs/core";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture.js";
import type { Scene } from "@babylonjs/core/scene.js";

/** The fields of Babylon's DynamicTexture this subclass works with, which Babylon declares private. */
interface DynamicTextureFields {
    /** What `update` uploads. */
    _canvas: ICanvas | null;
    _generateMipMaps: boolean;
}

/** Each engine's one canvas that labels are shrunk onto; see {@link sharedCopy}. */
const sharedCopies = new WeakMap<AbstractEngine, ICanvas>();

/**
 * The canvas every label of an engine is shrunk onto just before its upload. Its pixels are needed only until the
 * upload, which reads them at once, so one canvas serves every label: each label made a canvas and a context of its
 * own for it, about 5 ms of the frame that builds the first labels at 10,000 nodes (issue #11462).
 * @param engine - The engine.
 * @returns The canvas.
 */
function sharedCopy(engine: AbstractEngine): ICanvas {
    let copy = sharedCopies.get(engine);
    if (copy === undefined) {
        copy = engine.createCanvas(1, 1);
        // On the CPU, as the drawing is (see RichTextLabel's _createTexture): a GPU canvas's smoothing can
        // differ by a level at scattered pixels from one page load to the next. A canvas has one context for
        // life, so `update` gets this one.
        copy.getContext("2d", { willReadFrequently: true });
        sharedCopies.set(engine, copy);
    }
    return copy;
}

/**
 * A label's texture: drawn on a canvas at the font's own pixels, and uploaded at the pixels the label covers on
 * screen (issue #3239).
 *
 * A label drawn many times smaller than its canvas was shrunk on the GPU through mipmaps, which average a whole
 * neighborhood of texels and blend two mip levels, so its letters were soft. Shrunk once on the CPU to the size
 * it is drawn at, with the browser's best image smoothing, the GPU then samples it about one to one.
 *
 * The canvas the label draws on is unchanged: `getContext()` and {@link getSize} are the drawing's, as on any
 * dynamic texture, so what reads a label's drawing (its ink, its colors) reads the same thing at any zoom. Only
 * what is uploaded changes, and only after {@link showAt}.
 *
 * Once the smaller copy is uploaded, a texture with a {@link painter} lets go of the drawing's pixels (issue
 * #10552): at the font's own pixels a drawing is about 128 KB, and 100,000 labels held 12 GB of them on the CPU
 * after the copies the GPU draws from were made, until the page's browser closed. The drawing is painted again,
 * the same pixels, whenever it is needed: a new copy size, an upload of the drawing itself, or `getContext()`.
 */
export class LabelTexture extends DynamicTexture {
    /** The canvas the label is drawn on. Babylon's own `_canvas` is what is uploaded: this, or a smaller copy. */
    private readonly drawing: ICanvas;
    /** The smaller copy uploaded instead of the drawing, once it is shown smaller (the engine's one, see sharedCopy); null until then. */
    private copy: ICanvas | null = null;
    /**
     * The copy's size. The canvas itself is emptied to no pixels once the label atlas holds what it drew (issue
     * #10552): 100,000 copies of about 100 KB each closed the browser. It is drawn again from the drawing whenever it
     * is uploaded, and a lost context rebuilds the texture through {@link update}, so nothing reads it in between.
     */
    private copyWidth = 0;
    private copyHeight = 0;
    /** Whether the copy changed size since it was last made the uploaded canvas. */
    private resized = false;
    /**
     * Takes an upload instead of the texture: given the canvas the texture would upload, it returns true when it drew
     * the label from that canvas itself (LabelAtlas), and the texture's own GPU copy is then left empty.
     */
    sink: ((canvas: ICanvas) => boolean) | null = null;
    /**
     * Paints the label on a canvas of this size; set, the drawing's pixels are let go once a smaller copy is
     * uploaded, and painted again when they are needed. Null keeps the drawing for the texture's life.
     */
    painter: ((ctx: CanvasRenderingContext2D, width: number, height: number) => void) | null = null;
    /** The drawing's size, kept while its pixels are let go. */
    private readonly size: ISize;
    /** Whether the drawing's pixels have been let go; see {@link painter}. */
    private released = false;

    /**
     * Make the texture over the canvas the label is drawn on, uploaded whole until {@link showAt}.
     * @param name - The texture's name.
     * @param drawing - The canvas the label is drawn on, at its full size.
     * @param scene - The scene.
     */
    constructor(name: string, drawing: ICanvas, scene: Scene) {
        super(name, drawing, scene, true);
        this.drawing = drawing;
        this.size = { width: drawing.width, height: drawing.height };
    }

    /**
     * The size of the canvas the label is drawn on.
     * @returns Its width and height.
     */
    override getSize(): ISize {
        // Babylon's constructor asks before `drawing` is set, when the drawing is all `_canvas` can be.
        if ((this.size as ISize | undefined) !== undefined) {
            return { ...this.size };
        }
        const drawing = this.fields()._canvas;
        return drawing ? { width: drawing.width, height: drawing.height } : super.getSize();
    }

    /**
     * The drawing's context, its pixels painted again first if they were let go.
     * @returns The context.
     */
    override getContext(): ICanvasRenderingContext {
        this.regrow(true);
        return super.getContext();
    }

    /**
     * The drawing's context for painting the whole label afresh: given back at its size, but not painted again.
     * @returns The context.
     */
    blankContext(): ICanvasRenderingContext {
        this.regrow(false);
        return super.getContext();
    }

    /**
     * Give the drawing its pixels back, if they were let go.
     * @param paint - Paint the label on them again.
     */
    private regrow(paint: boolean): void {
        if (!this.released) {
            return;
        }
        this.released = false;
        this.drawing.width = this.size.width;
        this.drawing.height = this.size.height;
        if (paint) {
            const context = this.drawing.getContext("2d") as unknown as CanvasRenderingContext2D;
            this.painter?.(context, this.size.width, this.size.height);
        }
    }

    /** Let go of the drawing's pixels, when the label can paint them again; see {@link painter}. */
    release(): void {
        if (this.painter === null || this.released) {
            return;
        }
        this.released = true;
        this.drawing.width = 0;
        this.drawing.height = 0;
    }

    /**
     * Upload the drawing at this many pixels, or at its own size; it is copied over on the next {@link update}.
     * @param size - The size, at most the drawing's; null uploads the drawing itself.
     * @returns Whether the uploaded size changed.
     */
    showAt(size: ISize | null): boolean {
        const fields = this.fields();
        const own = size === null || (size.width >= this.size.width && size.height >= this.size.height);
        if (own) {
            this.regrow(true);
        }
        const target = own ? this.drawing : this.copyAt(size);
        if (target === null || (target === fields._canvas && !this.resized)) {
            return false;
        }

        fields._canvas = target;
        this.resized = false;
        this.releaseInternalTexture();
        this._texture =
            this._getEngine()?.createDynamicTexture(
                own ? target.width : this.copyWidth,
                own ? target.height : this.copyHeight,
                fields._generateMipMaps,
                this.samplingMode,
            ) ?? null;
        return true;
    }

    /**
     * The smaller copy, sized to `size` (to the next power of two up on a device without non-power-of-two
     * mipmaps, WebGL 1); made on first use.
     * @param size - The size.
     * @returns The copy, or null when the engine can make no canvas.
     */
    private copyAt(size: ISize): ICanvas | null {
        let width = Math.max(1, Math.ceil(size.width));
        let height = Math.max(1, Math.ceil(size.height));
        const engine = this._getEngine();
        if (engine?.needPOTTextures === true) {
            width = 2 ** Math.ceil(Math.log2(width));
            height = 2 ** Math.ceil(Math.log2(height));
        }

        this.copy ??= engine ? sharedCopy(engine) : null;

        if (this.copy !== null && (this.copyWidth !== width || this.copyHeight !== height)) {
            this.copyWidth = width;
            this.copyHeight = height;
            this.resized = true;
        }

        return this.copy;
    }

    /**
     * Upload the drawing: first shrunk onto the smaller canvas, when it is shown smaller.
     * @param invertY - Flip it vertically.
     * @param premulAlpha - Multiply its colors by their alpha.
     * @param allowGPUOptimization - See Babylon's `DynamicTexture.update`.
     */
    override update(invertY?: boolean, premulAlpha = false, allowGPUOptimization = false): void {
        const shown = this.fields()._canvas;
        const copied = shown !== null && shown !== this.drawing;
        this.regrow(true);
        if (copied) {
            const context = shown.getContext("2d") as CanvasRenderingContext2D;
            if (shown.width !== this.copyWidth || shown.height !== this.copyHeight) {
                // Emptied after its last upload, or last sized for another label: a canvas given a size is cleared
                // and resets its context.
                shown.width = this.copyWidth;
                shown.height = this.copyHeight;
            } else {
                // The same size as the last label it held: its pixels are still there.
                context.clearRect(0, 0, shown.width, shown.height);
            }
            context.imageSmoothingEnabled = true;
            context.imageSmoothingQuality = "high";
            context.drawImage(this.drawing as unknown as CanvasImageSource, 0, 0, shown.width, shown.height);
            this.release();
        }

        if (shown !== null && this.sink?.(shown) === true) {
            // Drawn from elsewhere: the plane draws nothing, but whatever asks whether it is ready to is answered.
            const internal = this.getInternalTexture();
            if (internal) {
                internal.isReady = true;
            }
            if (shown === this.copy) {
                // The atlas holds the pixels now.
                shown.width = 0;
                shown.height = 0;
            }
            return;
        }

        super.update(invertY, premulAlpha, allowGPUOptimization);
    }

    /**
     * Whether it uploads a smaller copy of its drawing, sampled without blending mip levels (see RichTextLabel's
     * `uploadAt`), rather than the drawing itself.
     * @returns True while shown smaller.
     */
    get shrunk(): boolean {
        const shown = this.fields()._canvas;
        return shown !== null && shown !== this.drawing;
    }

    /** Dispose the texture, and empty the drawing. */
    override dispose(): void {
        super.dispose();
        this.release();
    }

    /**
     * Babylon's private fields of this texture.
     * @returns This, typed with them.
     */
    private fields(): DynamicTextureFields {
        return this as unknown as DynamicTextureFields;
    }
}
