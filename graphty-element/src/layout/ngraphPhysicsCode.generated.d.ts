/**
 * Types for ngraphPhysicsCode.generated.js, which scripts/generate-ngraph-physics.mjs writes.
 */
import type { Body, BoundingBox, QuadTree, Spring, Vector } from "ngraph.forcelayout";

/** A seeded generator, as ngraph.random makes one. */
interface PhysicsRandom {
    nextDouble(): number;
}

/** ngraph.forcelayout's physics code for one dimension count. */
export interface NGraphPhysicsCode {
    Body: new (pos: Vector) => Body;
    createQuadTree: (options: { gravity: number; theta: number }, random: PhysicsRandom) => QuadTree;
    createBounds: (
        bodies: Body[],
        settings: { springLength: number },
        random: PhysicsRandom,
    ) => { box: BoundingBox; update(): void; reset(): void; getBestNewPosition(neighbors: Body[]): Vector };
    createDragForce: (options: { dragCoefficient: number }) => { update(body: Body): void };
    createSpringForce: (
        options: { springLength: number; springCoefficient: number },
        random: PhysicsRandom,
    ) => { update(spring: Spring): void };
    integrate: (bodies: Body[], timeStep: number, adaptiveTimeStepWeight: number) => number;
}

/** The physics code for 2 and 3 dimensions. */
export declare const ngraphPhysicsCode: Record<2 | 3, NGraphPhysicsCode>;
