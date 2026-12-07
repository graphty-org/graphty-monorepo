import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { Scene } from "@babylonjs/core/scene.js";

import { animatesEveryFrame } from "../managers/everyFrameAnimations";
import { FrameRoster } from "./FrameRoster";
import type { LabelPlane } from "./LabelPlane";

/** The animated labels of each scene, behind one before-render observer; see {@link FrameRoster}. */
export const labelAnimationFrames = new FrameRoster();

export type AnimationType = "none" | "pulse" | "bounce" | "shake" | "glow" | "fill";

export interface AnimationOptions {
    animation: AnimationType;
    animationSpeed: number;
}

/**
 * Handles animations for rich text labels (pulse, bounce, shake, glow, fill)
 */
export class RichTextAnimator {
    private animationTime = 0;
    private originalPosition: Vector3 | null = null;
    private originalScale: Vector3 | null = null;
    /** Ends this animation's per-frame work; see {@link labelAnimationFrames}. */
    private stopFrames: (() => void) | null = null;
    /** Ends this animation's claim on every frame of a graph drawn on demand. */
    private releaseFrames: (() => void) | null = null;
    private lastFillUpdate = 0;
    private baseScale = 1;

    /**
     * Creates a new rich text animator
     * @param scene - Babylon.js scene
     * @param options - Animation configuration options
     */
    constructor(
        private readonly scene: Scene,
        private readonly options: AnimationOptions,
    ) {}

    /**
     * Sets up animation for a mesh
     * @param mesh - The mesh to animate
     * @param material - The mesh material (for glow animation)
     * @param progressCallback - Optional callback for progress-based animations
     */
    setupAnimation(
        mesh: TransformNode | LabelPlane,
        material: StandardMaterial | null,
        progressCallback?: (value: number) => void,
    ): void {
        if (this.options.animation === "none") {
            return;
        }

        this.originalPosition = mesh.position.clone();
        this.originalScale = mesh.scaling.clone();

        this.stopFrames = labelAnimationFrames.join(this.scene, () => {
            this.animationTime += 0.016 * this.options.animationSpeed;
            this.updateAnimation(mesh, material, progressCallback);
        });
        this.releaseFrames = animatesEveryFrame(this.scene);
    }

    private updateAnimation(
        mesh: TransformNode | LabelPlane,
        material: StandardMaterial | null,
        progressCallback?: (value: number) => void,
    ): void {
        switch (this.options.animation) {
            case "pulse":
                this.animatePulse(mesh);
                break;
            case "bounce":
                this.animateBounce(mesh);
                break;
            case "shake":
                this.animateShake(mesh);
                break;
            case "glow":
                this.animateGlow(material);
                break;
            case "fill":
                this.animateFill(progressCallback);
                break;
            default:
                break;
        }
    }

    private animatePulse(mesh: TransformNode | LabelPlane): void {
        const scale = this.baseScale * (1 + Math.sin(this.animationTime * 3) * 0.1);
        mesh.scaling.x = scale;
        mesh.scaling.y = scale;
    }

    /**
     * The scale a pulse swells and shrinks around: 1, or what a label sized on screen is scaled
     * to this frame.
     * @param scale - The plane's scale at rest.
     */
    setBaseScale(scale: number): void {
        this.baseScale = scale;
    }

    private animateBounce(mesh: TransformNode | LabelPlane): void {
        if (this.originalPosition) {
            const bounce = Math.abs(Math.sin(this.animationTime * 2)) * 0.3;
            mesh.position.y = this.originalPosition.y + bounce;
        }
    }

    private animateShake(mesh: TransformNode | LabelPlane): void {
        if (this.originalPosition) {
            const shakeX = Math.sin(this.animationTime * 20) * 0.02;
            const shakeY = Math.cos(this.animationTime * 25) * 0.02;
            mesh.position.x = this.originalPosition.x + shakeX;
            mesh.position.y = this.originalPosition.y + shakeY;
        }
    }

    private animateGlow(material: StandardMaterial | null): void {
        if (material) {
            // Ensure minimum speed of 1.5 for glow animation
            const effectiveSpeed = Math.max(1.5, this.options.animationSpeed);
            const glowTime = this.animationTime * (effectiveSpeed / this.options.animationSpeed);
            // Animate between 0.3 and 1.0 for more visible effect
            const glow = 0.65 + Math.sin(glowTime * 2) * 0.35;
            material.emissiveColor = new Color3(glow, glow, glow);
        }
    }

    private animateFill(progressCallback?: (value: number) => void): void {
        if (progressCallback) {
            // Throttle updates to 30 FPS (every ~33ms)
            const currentTime = performance.now();
            if (currentTime - this.lastFillUpdate < 33) {
                return;
            }

            this.lastFillUpdate = currentTime;

            // Use a slower sawtooth wave for better performance
            const progressValue = (this.animationTime % 4) / 4;
            progressCallback(progressValue);
        }
    }

    /**
     * Updates the original position reference for animations
     * @param position - New original position
     */
    updateOriginalPosition(position: Vector3): void {
        this.originalPosition = position.clone();
    }

    /**
     * Disposes the animator and cleans up scene callbacks
     */
    dispose(): void {
        this.stopFrames?.();
        this.stopFrames = null;

        this.releaseFrames?.();
        this.releaseFrames = null;
    }
}
