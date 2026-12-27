/**
 * W75 Provider Patient-Sharing Networks from Insurance Claims: providers and the patients they saw,
 * projected into provider-to-provider edges by shared patients. An analyst raises the tie rule to 3
 * shared patients, runs communities and reads density on the cut graph.
 *
 * Every runnable step needs the source-steps experiment, and so does the prepared state after the
 * base open: the plan's add-a-second-source (staging the visits table) and
 * project-shared-value-edges (its shared-patient join) are refused by graphty-element while the
 * experiment is off ("data needs the source-steps experiment"), and the app's Minimum shared
 * control lives in that experiment's join step. The runner turns an experiment on for a whole run
 * (--features), not for one test, and the other workflow tests run without it, so this test makes
 * only the base open and lists the steps as pending, as the shared steps add-a-second-source and
 * project-shared-value-edges do. The fixtures are ready: providers in two halves of 15 that share
 * 3 or more patients only within their half.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W75.
 */

const EXPERIMENT =
    "the app does this only with the source-steps experiment (?features=source-steps), which staging the visits table and projecting shared-patient edges need, and the runner turns an experiment on for a whole run (--features), not for one test";

export default {
    id: "W75",
    name: "Provider Patient-Sharing Networks from Insurance Claims",
    data: "fixtures/claims-providers.csv (30 providers) and fixtures/claims-visits.csv (patient_id, provider_id; 120 patients)",

    async prepare(p) {
        await p.openFile("claims-providers.csv");
    },

    pending: [
        { step: 1, action: "Raise the tie rule to 3 or more shared patients and record it", reason: EXPERIMENT },
        {
            step: 2,
            action: "Apply a relative backbone (each provider's strongest 20% of ties, mutual only)",
            reason: "backbone-extraction (no per-node strongest-k rule)",
        },
        {
            step: 3,
            action: "Run communities and read their sizes and specialty mix",
            reason: `depends on the shared-patient projection, which ${EXPERIMENT}`,
        },
        {
            step: 4,
            action: "Read density and clustering on the cut graph",
            reason: `depends on the shared-patient projection, which ${EXPERIMENT}`,
        },
        {
            step: 5,
            action: "Suppress any displayed or exported cell from 1 to 10",
            reason: "small-count-suppression (missing)",
        },
    ],
    knownBugs: [],
};
