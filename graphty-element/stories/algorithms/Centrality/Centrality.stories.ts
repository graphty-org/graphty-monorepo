import { algorithmMetaBase, createAlgorithmStory, type Story } from "../helpers";

const meta = {
    ...algorithmMetaBase,
    title: "Algorithms/Centrality",
};
export default meta;

/**
 * Degree centrality - colors nodes by connection count, purple (low) to yellow (high).
 *
 * A node metric suggests a color over the extent the run measured, in the default orange-to-brown
 * ramp unless the run names another. Each story below names the palette 1.x drew that algorithm
 * in, the way a consumer does: `algorithmsOnLoad = [{ algorithm: "graphty:degree", style: {
 * palette: "viridis" } }]`.
 */
export const Degree: Story = createAlgorithmStory("graphty:degree", { varies: "hex", atLeast: 3, palette: "viridis" });

/**
 * PageRank - sizes nodes by importance, 1 to 5 as 1.x drew it; the most important node is the
 * largest, and every node keeps its own color.
 *
 * A node metric suggests a color and no size, so the load-time list asks for the size and drops
 * the color: `algorithmsOnLoad = [{ algorithm: "graphty:pagerank", style: { size: [1, 5], color:
 * false } }]`.
 */
export const PageRank: Story = createAlgorithmStory("graphty:pagerank", { size: [1, 5], color: false });

/**
 * Betweenness centrality - colors bridge nodes; plasma ramp, yellow = high betweenness.
 */
export const Betweenness: Story = createAlgorithmStory("graphty:betweenness", {
    varies: "hex",
    atLeast: 3,
    palette: "plasma",
});

/**
 * Closeness centrality - colors by average distance to others; shades of green, darkest = high closeness.
 */
export const Closeness: Story = createAlgorithmStory("graphty:closeness", {
    varies: "hex",
    atLeast: 3,
    palette: "greens",
});

/**
 * Eigenvector centrality - colors by influence; shades of orange, darkest = high influence.
 */
export const Eigenvector: Story = createAlgorithmStory("graphty:eigenvector", {
    varies: "hex",
    atLeast: 3,
    palette: "oranges",
});

/**
 * HITS - hub and authority scores, colored and sized by the combined score, as 1.x drew it (size
 * 1 to 4, viridis); yellow and large = most important.
 *
 * The size and palette are asked for in the load-time list:
 * `algorithmsOnLoad = [{ algorithm: "graphty:hits", style: { size: [1, 4], palette: "viridis" } }]`.
 */
export const HITS: Story = createAlgorithmStory("graphty:hits", {
    varies: "hex",
    atLeast: 3,
    size: [1, 4],
    palette: "viridis",
});

/**
 * Katz centrality - colors by attenuated paths; shades of blue, darkest = high Katz centrality.
 */
export const Katz: Story = createAlgorithmStory("graphty:katz", { varies: "hex", atLeast: 3, palette: "blues" });
