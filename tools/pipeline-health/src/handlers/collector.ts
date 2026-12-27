import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";

import rates from "../../config/rates.json" with { type: "json" };
import slas from "../../config/slas.json" with { type: "json" };
import sliceConfig from "../../config/slices.json" with { type: "json" };
import { codeBuildDeploy, costExplorerDaily, ssmGetParams } from "../collector/aws.js";
import { backfill, type BackfillReport, backfillRepos } from "../collector/backfill.js";
import { collect, type CycleReport } from "../collector/collect.js";
import { DISPATCH_APP_PARAMS, GitHub, installationToken, readAppConfig } from "../collector/github.js";
import type { Rates } from "../collector/parse.js";
import { quarantineReader, SLICE_STORE_PARAMS, sliceDeps } from "../collector/slices.js";
import { CLOUDFLARE_PARAMS, cloudflareUsage, cloudWatchUsage } from "../collector/usage.js";
import { dynamoStore, takeReadUnits } from "../dynamo.js";
import { PartitionCache } from "../model/partition-cache.js";
import { recompute } from "../model/rollup.js";
import { recomputeAll } from "../recompute.js";

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const getParams = ssmGetParams();
const awsCosts = costExplorerDaily();
const awsUsage = cloudWatchUsage(process.env.TABLE_NAME ?? "graphty-health", process.env.API_ID);
/** The time a scheduled cycle keeps after recompute for the evaluation, alerts and views (#11335). */
const VIEWS_RESERVE_MS = 60_000;
/** The time a scheduled cycle keeps after GitHub collection for recompute and VIEWS_RESERVE_MS (#11335). */
const COLLECT_RESERVE_MS = 120_000;
/** What the warm Lambda read of the rollup, benchmark and issue partitions, kept across cycles (#11436). */
const cache = new PartitionCache();
const deploy = process.env.DEPLOY_PROJECT ? codeBuildDeploy(process.env.DEPLOY_PROJECT) : undefined;

/**
 * Runs every 5 minutes (EventBridge Scheduler). Records that it ran (the /v1/health heartbeat), runs one collector
 * cycle (design sections 10.4 and 4), then recomputes the rollups and page items. Without the GitHub App's
 * parameters in SSM it collects nothing from GitHub, and the GitHub sources stay "not set up" on Data sources.
 * @param event - the scheduler's empty payload
 * @param context - the Lambda context
 * @param context.getRemainingTimeInMillis - the time left before the timeout, in ms
 * @returns the time of this run and what the cycle did
 */
export function handler(
    event?: Record<string, never>,
    context?: { getRemainingTimeInMillis(): number },
): Promise<{ lastRun: string } & CycleReport>;
export function handler(
    event: BackfillEvent,
    context?: { getRemainingTimeInMillis(): number },
): Promise<BackfillResult>;
/**
 * Runs a backfill slice when the event asks for one, else one scheduled collector cycle.
 * @param event - the invocation payload
 * @param context - the Lambda context
 * @param context.getRemainingTimeInMillis - the time left before the timeout, in ms
 * @returns the cycle's report, or the backfill slice's result
 */
export async function handler(
    event?: Partial<BackfillEvent>,
    context?: { getRemainingTimeInMillis(): number },
): Promise<({ lastRun: string } & CycleReport) | BackfillResult> {
    if (event?.mode === "backfill") {
        return runBackfill(event as BackfillEvent, context);
    }
    const now = Date.now();
    const end = now + (context?.getRemainingTimeInMillis() ?? 240_000);
    // Recompute starts no new day of dirty marks in the last minute: the evaluation, alerts and views still fit.
    const deadline = end - VIEWS_RESERVE_MS;
    const lastRun = new Date(now).toISOString();
    await doc.send(
        new PutCommand({
            TableName: process.env.TABLE_NAME,
            Item: { pk: "META", sk: "collector", lastRun },
        }),
    );
    const store = cache.over(dynamoStore(process.env.TABLE_NAME ?? "graphty-health"));
    takeReadUnits();
    await cache.sync(store, now);
    const app = await readAppConfig(getParams);
    const gh = app ? new GitHub(() => installationToken(app, fetch, Date.now())) : undefined;
    // Collection starts no GitHub request in the last two minutes; what it left out is in the report's skipped.
    if (gh) {
        gh.deadline = end - COLLECT_RESERVE_MS;
    }
    const storeParams = await getParams(Object.values(SLICE_STORE_PARAMS));
    const cf = await getParams(Object.values(CLOUDFLARE_PARAMS));
    const cfToken = cf[CLOUDFLARE_PARAMS.token];
    const cfAccount = cf[CLOUDFLARE_PARAMS.account];
    const report = await collect({
        store,
        now,
        gh,
        fetch,
        awsCosts,
        usage: {
            aws: awsUsage,
            ...(cfToken && cfAccount ? { cloudflare: cloudflareUsage(cfToken, cfAccount, fetch) } : {}),
        },
        rates: rates as unknown as Rates,
        limits: slas.runnerLimits,
        org: "graphty-org",
        repo: "graphty-org/graphty-monorepo",
        deploy,
        readQuarantine: quarantineReader(storeParams, fetch),
        slices: sliceDeps(
            sliceConfig,
            storeParams,
            await readAppConfig(getParams, DISPATCH_APP_PARAMS),
            fetch,
            "graphty-org/graphty-monorepo",
        ),
    });
    const collectReads = takeReadUnits();
    const rolled = await recomputeAll(store, Date.now(), { deadline });
    // `items` is the rollup items written; `collected` the changed raw items the cycle stored (#6813); `readUnits` the
    // read units collection and the recompute, evaluation and views spent (#11436).
    const readUnits = { collect: collectReads, recompute: takeReadUnits() };
    console.warn(JSON.stringify({ lastRun, ...report, ...rolled, collected: report.items, readUnits }));
    return { lastRun, ...report };
}

/** The invocation payload of the four-week backfill (design section 10.4). */
export interface BackfillEvent {
    mode: "backfill";
    days?: number;
    perHour?: number;
    /** Re-read only these days' runs of these workflows (BackfillOptions.repair). */
    repair?: { days: string[]; workflows: string[] };
    /** Drop the cursors and read the range again (BackfillOptions.restart); on the first call only. */
    restart?: boolean;
    /** Load every issue, whatever its update time, and nothing else (BackfillOptions.issues). */
    issues?: "all";
}

export type BackfillResult =
    | ({ mode: "backfill"; recomputed: number; dirtyLeft: boolean } & BackfillReport)
    | { mode: "backfill"; error: "github_app_not_set_up" };

/**
 * One slice of the backfill: loads from its cursor until 90 s before the timeout, then recomputes dirty buckets
 * until 30 s before it. Invoke again while `done` is false; the scheduled collector drains what is left dirty.
 * @param event - the backfill payload
 * @param context - the Lambda context
 * @param context.getRemainingTimeInMillis - the time left before the timeout, in ms
 * @returns what the slice loaded and recomputed, or why it could not run
 */
async function runBackfill(
    event: BackfillEvent,
    context?: { getRemainingTimeInMillis(): number },
): Promise<BackfillResult> {
    const start = Date.now();
    const end = start + (context?.getRemainingTimeInMillis() ?? 60_000);
    const app = await readAppConfig(getParams);
    if (!app) {
        return { mode: "backfill", error: "github_app_not_set_up" };
    }
    const gh = new GitHub(() => installationToken(app, fetch, Date.now()));
    const store = dynamoStore(process.env.TABLE_NAME ?? "graphty-health");
    const repo = "graphty-org/graphty-monorepo";
    const report = await backfill({
        store,
        gh,
        repos: await backfillRepos(gh, "graphty-org", repo, start),
        repo,
        days: Math.min(event.days ?? 28, 28),
        perHour: event.perHour ?? 2000,
        now: start,
        deadline: end - 90_000,
        ...(event.repair ? { repair: event.repair } : {}),
        ...(event.restart === true ? { restart: true } : {}),
        ...(event.issues === "all" ? { issues: "all" as const } : {}),
    });
    let recomputed = 0;
    let dirtyLeft = true;
    while (Date.now() < end - 30_000) {
        const r = await recompute(store, Date.now(), Math.max(end - Date.now(), 60_000), end - 30_000);
        recomputed += r.buckets;
        // The scheduled collector holds the lease: let it finish, then take the rest.
        if (r.busy) {
            await new Promise((done) => setTimeout(done, 5_000));
            continue;
        }
        if (r.buckets === 0) {
            dirtyLeft = false;
            break;
        }
    }
    const out: BackfillResult = { mode: "backfill", ...report, recomputed, dirtyLeft };
    console.warn(JSON.stringify(out));
    return out;
}
