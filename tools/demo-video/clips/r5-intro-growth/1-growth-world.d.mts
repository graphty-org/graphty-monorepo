// Types for what TypeScript code reads from the growth intro's clip: its globe pull back.

interface Xyz {
    x: number;
    y: number;
    z: number;
}

/** A camera pose: where it is, what it looks at, its roll. */
interface Pose {
    p: Xyz;
    t: Xyz;
    r: number;
}

export declare const pullBack: (spot: Xyz, europe: Xyz) => { poses: Pose[]; hz: number };

declare const clip: { id: string };
export default clip;
