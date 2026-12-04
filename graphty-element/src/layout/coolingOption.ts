/**
 * @file The `coolingIterations` option of the ngraph force model, one declaration for both of its drivers
 * (`ngraph` on the processor, `spring-electrical` on an accelerator).
 */

import { z } from "zod";

/**
 * Cools the time step as cosmos.gl's alpha does: it falls from `timeStep` to a thousandth of it over this many
 * iterations, so a large `timeStep` spreads a big graph quickly and still comes to rest. Null, the default, keeps
 * the step at `timeStep` (ngraph's own behavior).
 */
export const coolingIterationsOption = {
    schema: z.number().int().positive().nullable().default(null),
    meta: {
        label: "Cooling Iterations",
        description:
            "Shorten the time step to a thousandth of Time Step over this many iterations, so a large Time " +
            "Step still settles. Unset (null), the step never shortens",
        step: 100,
        advanced: true,
    },
};

/** What the step is cooled to at the end of {@link coolingIterationsOption}: a share of `timeStep`. */
export const COOLING_FLOOR = 0.001;
