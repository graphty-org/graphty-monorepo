/**
 * @file The GLSL body of the `liquid-metal` preset (design/rendering/shader-styles.md section
 * 7.1), a new look (the owner's suggestion), built on the studio reflection of the shader lab's
 * matcap chrome.
 *
 * Polished chrome reflecting a studio (a sky, a floor, soft boxes and a horizon band) whose
 * reflection flows slowly, as if the surface were liquid. `speed` is how fast it flows (0 holds it
 * still); `ripple` is how far the reflection is pushed around; `tint` is how much the node's color
 * tints the metal.
 */

import { STUDIO } from "../studio";

/** The body: `shade` and its helpers. */
export const BODY = `// Liquid metal: chrome whose reflection flows slowly over the surface.
${STUDIO}
// The studio around the camera, by a view-space direction, lit for metal: a second softbox
// behind the camera and a bright horizon band.
vec3 metalStudio(vec3 d) {
    d = normalize(d);
    vec3 c = studioRoom(d, 0.03) + studioKey(d);
    c += vec3(2.2, 2.6, 3.4) * studioBox(d, normalize(vec3(-0.7, 0.35, -0.6)), vec2(0.18, 0.5), 0.05);
    // A light room: a broad horizon and a lifted floor and sky, so the chrome is not near black
    // on a light canvas.
    c += vec3(0.6, 0.65, 0.75) * exp(-abs(d.y) * 2.5) + vec3(0.3);
    return c;
}
vec4 shade(NodeInput n) {
    float t = n.time * speed + n.seed * 7.0;
    vec3 p = n.normal * 1.6;
    vec3 flow = vec3(noise(p + vec3(t, 0.0, 0.0)), noise(p.yzx + vec3(0.0, t * 0.8, 3.1)), 0.0) - vec3(0.5, 0.5, 0.0);
    vec3 normal = normalize(n.normal + flow * ripple * 0.9);
    vec3 r = reflect(vec3(0.0, 0.0, 1.0), normal);
    vec3 metal = mix(vec3(1.0), n.color.rgb * 1.6, tint);
    vec3 c = 1.0 - exp(-metalStudio(r) * metal * 1.15);
    // A darker edge, where a liquid surface turns away and reflects the dark floor.
    float facing = clamp(-normal.z, 0.0, 1.0);
    c *= 0.75 + 0.25 * smoothstep(0.0, 0.35, facing);
    return vec4(c, 1.0);
}
`;
