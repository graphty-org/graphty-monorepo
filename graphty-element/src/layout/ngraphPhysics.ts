/**
 * @file ngraph.forcelayout's physics simulator, built without `new Function`.
 *
 * ngraph.forcelayout compiles its physics code from source text at run time, which a page under a
 * Content-Security-Policy without 'unsafe-eval' refuses, so the default force layout could not
 * open a graph there (issue #11468). This is its `createPhysicsSimulator` (3.3.1) over the same
 * code written out ahead of time by scripts/generate-ngraph-physics.mjs, so every step computes
 * exactly what ngraph's own simulator computes. It is handed to ngraph as `createSimulator`.
 */
import type {
    Body,
    BoundingBox,
    ForceFunction,
    PhysicsSettings,
    PhysicsSimulator,
    Spring,
    Vector,
} from "ngraph.forcelayout";
import random from "ngraph.random";

import { ngraphPhysicsCode } from "./ngraphPhysicsCode.generated";

/** ngraph.forcelayout's defaults, filled into any setting the caller left out. */
const DEFAULTS: PhysicsSettings = {
    springLength: 10,
    springCoefficient: 0.8,
    gravity: -12,
    theta: 0.8,
    dragCoefficient: 0.9,
    timeStep: 0.5,
    adaptiveTimeStepWeight: 0,
    dimensions: 2,
    debug: false,
};

/**
 * Creates a physics simulator for ngraph.forcelayout that compiles no code at run time.
 * @param given - the settings ngraph.forcelayout passes; filled in place with its defaults, as
 * ngraph's own simulator does
 * @returns the simulator
 */
export function createPhysicsSimulator(given?: Partial<PhysicsSettings>): PhysicsSimulator {
    const settings = (given ?? {}) as Record<string, unknown>;
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (!Object.hasOwn(settings, key) || typeof settings[key] !== typeof value) {
            settings[key] = value;
        }
    }
    const s = settings as unknown as PhysicsSettings;
    const code = ngraphPhysicsCode[s.dimensions as 2 | 3] as (typeof ngraphPhysicsCode)[2] | undefined;
    if (code === undefined) {
        throw new Error(`ngraph physics: ${String(s.dimensions)} dimensions are not supported`);
    }

    const rng = random(42);
    const bodies: Body[] = [];
    const springs: Spring[] = [];
    const quadTree = code.createQuadTree(s, rng);
    const bounds = code.createBounds(bodies, s, rng);
    const springForce = code.createSpringForce(s, rng);
    const dragForce = code.createDragForce(s);
    const forces: ForceFunction[] = [];
    const forceMap = new Map<string, ForceFunction>();
    let iterationNumber = 0;

    const addForce = (name: string, force: ForceFunction): void => {
        if (forceMap.has(name)) {
            throw new Error(`Force ${name} is already added`);
        }
        forceMap.set(name, force);
        forces.push(force);
    };
    const getBoundingBox = (): BoundingBox => {
        bounds.update();
        return bounds.box;
    };

    addForce("nbody", () => {
        if (bodies.length === 0) {
            return;
        }
        quadTree.insertBodies(bodies);
        let i = bodies.length;
        while (i--) {
            const body = bodies[i];
            if (!body.isPinned) {
                body.reset();
                quadTree.updateBodyForce(body);
                dragForce.update(body);
            }
        }
    });
    addForce("spring", () => {
        let i = springs.length;
        while (i--) {
            springForce.update(springs[i]);
        }
    });

    const simulator: PhysicsSimulator = {
        bodies,
        quadTree,
        springs,
        settings: s,
        addForce,
        removeForce(name) {
            const index = forces.indexOf(forceMap.get(name) as ForceFunction);
            if (index < 0) {
                return;
            }
            forces.splice(index, 1);
            forceMap.delete(name);
        },
        getForces: () => forceMap,
        step() {
            for (const force of forces) {
                force(iterationNumber);
            }
            const movement = code.integrate(bodies, s.timeStep, s.adaptiveTimeStepWeight);
            iterationNumber += 1;
            // ngraph's own step returns the movement too, though its type says boolean.
            return movement as unknown as boolean;
        },
        addBody(body) {
            bodies.push(body);
            return body;
        },
        addBodyAt(pos: Vector) {
            const body = new code.Body(pos);
            bodies.push(body);
            return body;
        },
        removeBody(body) {
            const index = bodies.indexOf(body);
            if (index < 0) {
                return false;
            }
            bodies.splice(index, 1);
            if (bodies.length === 0) {
                bounds.reset();
            }
            return true;
        },
        addSpring(from, to, springLength, springCoefficient) {
            const spring: Spring = {
                from,
                to,
                length: typeof springLength === "number" ? springLength : -1,
                coefficient: springCoefficient >= 0 ? springCoefficient : -1,
            };
            springs.push(spring);
            return spring;
        },
        // ngraph's own simulator never updates this either.
        getTotalMovement: () => 0,
        removeSpring(spring) {
            const index = springs.indexOf(spring);
            if (index < 0) {
                return false;
            }
            springs.splice(index, 1);
            return true;
        },
        getBestNewBodyPosition: (neighbors) => bounds.getBestNewPosition(neighbors),
        getBBox: getBoundingBox,
        getBoundingBox,
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- ngraph's PhysicsSimulator type still requires it
        invalidateBBox: () => undefined,
        gravity(value) {
            s.gravity = value;
            quadTree.options({ gravity: value, theta: s.theta });
            return value;
        },
        theta(value) {
            s.theta = value;
            quadTree.options({ gravity: s.gravity, theta: value });
            return value;
        },
        random: rng,
    };
    return simulator;
}
